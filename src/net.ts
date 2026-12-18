/** WebSocket link to the pairing room (Durable Object), with auto-reconnect, latency pings, clock sync and reliable messages. */
import { parseRoomMsg, type RoomMsg } from "./protocol";
import { backoffMs, ClockSync, Dedupe, newId, nowMs, Outbox } from "./reliable";

type Typed = { type: string };

export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newCode(): string {
  const a = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(a, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/** Random secret for the shot API, base64url. */
export function newToken(): string {
  const a = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * `Out`: what this device sends; `In`: what the other device sends, which
 * `parse` checks before any handler sees it (malformed messages are dropped).
 */
export class Signaling<Out extends Typed, In extends Typed> {
  rtt = 0;
  connected = false;
  /** server − local clock, ms, once a ping has come back. */
  readonly clock = new ClockSync();
  private ws: WebSocket | null = null;
  private handlers = new Map<string, ((m: never) => void)[]>();
  private pingTimer = 0;
  private closed = false;
  private attempt = 0;
  private lastPong = 0;
  private outbox = new Outbox();
  private dedupe = new Dedupe();

  constructor(readonly code: string, readonly role: "hub" | "phone", private parse: (x: unknown) => In | null) {
    this.connect();
  }

  on<K extends (In | RoomMsg)["type"]>(type: K, fn: (m: Extract<In | RoomMsg, { type: K }>) => void) {
    const list = this.handlers.get(type) ?? [];
    list.push(fn as (m: never) => void);
    this.handlers.set(type, list);
  }

  /** Best effort: dropped if the link is down. */
  send(msg: Out) {
    this.raw(msg);
  }

  private raw(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /**
   * Resent until the other side acknowledges it (up to ~20 s), across
   * reconnects. The receiver acts on it once however many copies arrive.
   */
  sendReliable(msg: Out) {
    this.outbox.add({ ...msg, rid: newId() }, nowMs());
    this.flush();
  }

  /** Converts a time on this device's clock to the server's, or null before the first ping. */
  toServerTime(localMs: number): number | null {
    const o = this.clock.offset;
    return o === null ? null : localMs + o;
  }

  close() {
    this.closed = true;
    clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  private flush(force = false) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    for (const m of this.outbox.due(nowMs(), force)) this.ws.send(JSON.stringify(m));
  }

  private emit(m: In | RoomMsg) {
    for (const fn of this.handlers.get(m.type) ?? []) (fn as (m: In | RoomMsg) => void)(m);
  }

  private connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/${this.code}?role=${this.role}`);
    this.ws = ws;
    const lost = (code?: number) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      clearInterval(this.pingTimer);
      this.emit({ type: "connection", up: false });
      if (!this.closed && code !== 4000) setTimeout(() => this.connect(), backoffMs(this.attempt++));
    };
    ws.onopen = () => {
      this.connected = true;
      this.attempt = 0;
      this.lastPong = nowMs();
      this.emit({ type: "connection", up: true });
      this.flush(true);
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        // No pong for a while: the socket is dead even if it says it's open
        // (Wi-Fi dropped, laptop slept). Close it so we reconnect.
        if (nowMs() - this.lastPong > 7000) {
          ws.close(); // its close event may not come for a long time
          lost();
          return;
        }
        this.raw({ type: "ping", c: nowMs() });
        this.flush();
      }, 2000);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      let m: { type?: unknown; rid?: unknown; c?: unknown; s?: unknown };
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (typeof m !== "object" || m === null) return;
      if (m.type === "pong") {
        const now = nowMs();
        this.lastPong = now;
        if (typeof m.c === "number" && typeof m.s === "number") {
          this.rtt = now - m.c;
          this.clock.add(m.c, now, m.s);
        }
        return;
      }
      if (m.type === "ack") {
        this.outbox.ack(String(m.rid));
        return;
      }
      if (typeof m.rid === "string" && m.rid.length <= 40) {
        this.raw({ type: "ack", rid: m.rid });
        if (!this.dedupe.first(m.rid, nowMs())) return;
      }
      const msg = parseRoomMsg(m) ?? this.parse(m);
      if (msg) this.emit(msg);
      else console.warn("Ignored a malformed message", m.type);
    };
    ws.onclose = (e) => lost(e.code);
  }
}
