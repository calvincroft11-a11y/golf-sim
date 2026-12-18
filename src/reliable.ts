/**
 * Pieces that keep shots from getting lost or mismatched on a flaky network.
 * Pure (no sockets, no timers) so they can be unit-tested.
 */

/** Milliseconds since the epoch on this device's clock, with sub-ms resolution. */
export const nowMs = () => performance.timeOrigin + performance.now();

/**
 * Estimates (server clock − this device's clock) from ping/pong round trips,
 * NTP-style: the sample with the shortest round trip has the least room for
 * error, so it wins. The phone and the laptop each convert their impact times
 * to server time, which puts both cameras on one clock.
 */
export class ClockSync {
  private samples: { rtt: number; offset: number }[] = [];
  constructor(private keep = 12) {}

  /** sent / received on this device's clock, server = the server's clock at the pong. */
  add(sent: number, received: number, server: number) {
    const rtt = received - sent;
    if (!(rtt >= 0) || !Number.isFinite(server)) return;
    this.samples.push({ rtt, offset: server - (sent + received) / 2 });
    if (this.samples.length > this.keep) this.samples.shift();
  }

  /** server − local, ms; null until the first round trip. */
  get offset(): number | null {
    if (!this.samples.length) return null;
    return this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
  }

  /** Worst-case error of the offset, ms (half the best round trip). */
  get uncertainty(): number | null {
    if (!this.samples.length) return null;
    return Math.min(...this.samples.map((s) => s.rtt)) / 2;
  }

  reset() {
    this.samples = [];
  }
}

export interface Envelope {
  rid: string; // reliable-message id
  [k: string]: unknown;
}

/**
 * Messages that must arrive (shot measurements). Each is resent until the
 * other side acknowledges it or it's too old to matter: a WebSocket can look
 * open while the phone's Wi-Fi is actually gone, so "sent" isn't "received".
 */
export class Outbox<T extends Envelope = Envelope> {
  private items = new Map<string, { msg: T; added: number; lastSent: number }>();
  constructor(private resendMs = 2000, private ttlMs = 20_000) {}

  add(msg: T, now: number) {
    this.items.set(msg.rid, { msg, added: now, lastSent: -Infinity });
  }

  ack(rid: string) {
    this.items.delete(rid);
  }

  /** Messages to (re)send now; marks them sent. `force` resends everything, e.g. right after reconnecting. */
  due(now: number, force = false): T[] {
    const out: T[] = [];
    for (const [rid, it] of this.items) {
      if (now - it.added > this.ttlMs) {
        this.items.delete(rid);
        continue;
      }
      if (force || now - it.lastSent >= this.resendMs) {
        it.lastSent = now;
        out.push(it.msg);
      }
    }
    return out;
  }

  get size() {
    return this.items.size;
  }
}

/** Remembers recently seen ids so a resent message is acted on only once. */
export class Dedupe {
  private seen = new Map<string, number>();
  constructor(private ttlMs = 60_000) {}

  /** True the first time an id is seen (within the ttl). */
  first(id: string, now: number): boolean {
    for (const [k, t] of this.seen) if (now - t > this.ttlMs) this.seen.delete(k);
    if (this.seen.has(id)) return false;
    this.seen.set(id, now);
    return true;
  }
}

/** Reconnect delay: doubles from 1 s up to 15 s, with ±25% jitter so devices don't retry in lockstep. */
export function backoffMs(attempt: number, random = Math.random): number {
  const base = Math.min(15_000, 1000 * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.75 + 0.5 * random()));
}

export const newId = () => {
  const a = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_");
};
