/** WebSocket link to the pairing room (Durable Object), with auto-reconnect, latency pings, clock sync and reliable messages. */
import { backoffMs, ClockSync, Dedupe, newId, nowMs, Outbox } from "./reliable";

export type Msg = { type: string; [k: string]: any };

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

export class Signaling {
  rtt = 0;
  connected = false;
  /** server − local clock, ms, once a ping has come back. */
  readonly clock = new ClockSync();
  private ws: WebSocket | null = null;
  private handlers = new Map<string, ((m: Msg) => void)[]>();
  private pingTimer = 0;
  private closed = false;
  private attempt = 0;
  private lastPong = 0;
  private outbox = new Outbox();
  private dedupe = new Dedupe();

  constructor(readonly code: string, readonly role: "hub" | "phone") {
    this.connect();
  }

  on(type: string, fn: (m: Msg) => void) {
    const list = this.handlers.get(type) ?? [];
    list.push(fn);
    this.handlers.set(type, list);
  }

  /** Best effort: dropped if the link is down. */
  send(msg: Msg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /**
   * Resent until the other side acknowledges it (up to ~20 s), across
   * reconnects. The receiver acts on it once however many copies arrive.
   */
  sendReliable(msg: Msg) {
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

  private emit(m: Msg) {
    for (const fn of this.handlers.get(m.type) ?? []) fn(m);
    for (const fn of this.handlers.get("*") ?? []) fn(m);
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
        this.send({ type: "ping", c: nowMs() });
        this.flush();
      }, 2000);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      let m: Msg;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === "pong") {
        const now = nowMs();
        this.lastPong = now;
        this.rtt = now - m.c;
        this.clock.add(m.c, now, m.s);
        return;
      }
      if (m.type === "ack") {
        this.outbox.ack(String(m.rid));
        return;
      }
      if (typeof m.rid === "string") {
        this.send({ type: "ack", rid: m.rid });
        if (!this.dedupe.first(m.rid, nowMs())) return;
      }
      this.emit(m);
    };
    ws.onclose = (e) => lost(e.code);
  }
}
