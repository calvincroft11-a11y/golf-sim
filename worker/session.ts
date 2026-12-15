import { DurableObject } from "cloudflare:workers";

type Role = "hub" | "phone";

/**
 * One pairing room per 6-character code. Relays messages between the laptop
 * ("hub") and the phone: WebRTC offers/answers/ICE for the live preview, the
 * phone's calibration status, and its shot measurements. Also answers pings so
 * each side can see its latency. Uses WebSocket hibernation, so an idle room
 * costs nothing.
 */
export class Session extends DurableObject {
  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const role = new URL(req.url).searchParams.get("role");
    if (role !== "hub" && role !== "phone") return new Response("role must be hub or phone", { status: 400 });
    // One connection per role: a reconnecting device replaces its old socket.
    for (const old of this.ctx.getWebSockets(role)) old.close(4000, "replaced");
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [role]);
    const others = this.peersOf(role);
    pair[1].send(JSON.stringify({ type: "welcome", peers: others.length ? [other(role)] : [] }));
    this.broadcast(role, { type: "peer-joined", role });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > 64_000) return;
    let msg: { type?: string; c?: number };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", c: msg.c, s: Date.now() }));
      return;
    }
    const role = this.ctx.getTags(ws)[0] as Role;
    for (const peer of this.peersOf(role)) peer.send(raw);
  }

  async webSocketClose(ws: WebSocket) {
    const role = this.ctx.getTags(ws)[0] as Role;
    // Only announce if no newer socket for this role took over.
    if (this.ctx.getWebSockets(role).every((s) => s === ws)) this.broadcast(role, { type: "peer-left", role });
  }

  private peersOf(role: Role) {
    return this.ctx.getWebSockets(other(role));
  }

  private broadcast(from: Role, msg: unknown) {
    const s = JSON.stringify(msg);
    for (const peer of this.peersOf(from)) {
      try {
        peer.send(s);
      } catch {
        /* closing */
      }
    }
  }
}

const other = (r: Role): Role => (r === "hub" ? "phone" : "hub");
