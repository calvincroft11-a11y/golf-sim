/** WebSocket link to the pairing room (Durable Object), with auto-reconnect and latency pings. */
export type Msg = { type: string; [k: string]: any };

export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newCode(): string {
  const a = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(a, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

export class Signaling {
  rtt = 0;
  connected = false;
  private ws: WebSocket | null = null;
  private handlers = new Map<string, ((m: Msg) => void)[]>();
  private pingTimer = 0;
  private closed = false;

  constructor(readonly code: string, readonly role: "hub" | "phone") {
    this.connect();
  }

  on(type: string, fn: (m: Msg) => void) {
    const list = this.handlers.get(type) ?? [];
    list.push(fn);
    this.handlers.set(type, list);
  }

  send(msg: Msg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  close() {
    this.closed = true;
    clearInterval(this.pingTimer);
    this.ws?.close();
  }

  private emit(m: Msg) {
    for (const fn of this.handlers.get(m.type) ?? []) fn(m);
    for (const fn of this.handlers.get("*") ?? []) fn(m);
  }

  private connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/${this.code}?role=${this.role}`);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.emit({ type: "connection", up: true });
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.send({ type: "ping", c: performance.now() }), 2000);
    };
    ws.onmessage = (e) => {
      let m: Msg;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === "pong") {
        this.rtt = performance.now() - m.c;
        return;
      }
      this.emit(m);
    };
    ws.onclose = (e) => {
      this.connected = false;
      clearInterval(this.pingTimer);
      this.emit({ type: "connection", up: false });
      if (!this.closed && e.code !== 4000) setTimeout(() => this.connect(), 1500);
    };
  }
}
