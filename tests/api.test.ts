/**
 * Shot API: a session's history is only readable, writable and deletable with
 * the token of the hub that claimed it. Runs the Worker against an in-memory
 * SQLite stand-in for D1 so the real SQL is exercised.
 */
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));
const { default: worker } = await import("../worker/index");

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    run: async () => {
      const r = db.prepare(sql).run(...(args as never[]));
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    },
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
    first: async () => db.prepare(sql).get(...(args as never[])) ?? null,
  });
  return { prepare: (sql: string) => stmt(sql), batch: async (list: { run(): Promise<unknown> }[]) => Promise.all(list.map((s) => s.run())) };
}

let env: { DB: unknown; ASSETS: unknown };
beforeEach(() => {
  env = { DB: fakeD1(), ASSETS: { fetch: async () => new Response("asset") } };
});

const A = "ABCDEF", B = "GHJKLM";
const TOKEN_A = "a".repeat(32), TOKEN_B = "b".repeat(32);
const call = (path: string, init: RequestInit & { token?: string } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  return (worker as any).fetch(new Request(`https://x${path}`, { ...init, headers }), env, {}) as Promise<Response>;
};
const body = async (r: Promise<Response>): Promise<any> => (await r).json();
const post = (session: string, token?: string) => call("/api/shots", { method: "POST", token, body: JSON.stringify({ session, shot: { club: "7i", carry: { value: 150 } } }) });

describe("shot API", () => {
  it("saves and lists a session's shots for its owner", async () => {
    const { id } = await body(post(A, TOKEN_A));
    const list = await body(call(`/api/shots?session=${A}`, { token: TOKEN_A }));
    expect(list.map((s: any) => s.id)).toEqual([id]);
  });

  it("won't list without a session", async () => {
    await post(A, TOKEN_A);
    expect((await call("/api/shots", { token: TOKEN_A })).status).toBe(400);
  });

  it("won't read, write or delete without the owner's token", async () => {
    const { id } = await body(post(A, TOKEN_A));
    expect((await call(`/api/shots?session=${A}`)).status).toBe(401);
    expect((await call(`/api/shots?session=${A}`, { token: TOKEN_B })).status).toBe(403);
    expect((await post(A, TOKEN_B)).status).toBe(403);
    expect((await call(`/api/shots/${id}?session=${A}`, { method: "DELETE", token: TOKEN_B })).status).toBe(403);
    const list = await body(call(`/api/shots?session=${A}`, { token: TOKEN_A }));
    expect(list).toHaveLength(1);
  });

  it("can't delete another session's shot by naming your own session", async () => {
    const { id } = await body(post(A, TOKEN_A));
    await post(B, TOKEN_B);
    expect((await call(`/api/shots/${id}?session=${B}`, { method: "DELETE", token: TOKEN_B })).status).toBe(200);
    const list = await body(call(`/api/shots?session=${A}`, { token: TOKEN_A }));
    expect(list).toHaveLength(1);
  });

  it("a retried save returns the first row instead of storing it twice", async () => {
    const save = () => call("/api/shots", { method: "POST", token: TOKEN_A, body: JSON.stringify({ session: A, shot: { club: "7i", uid: "shot-uid-123" } }) });
    const first = await body(save());
    const again = await body(save());
    expect(again.id).toBe(first.id);
    expect(await body(call(`/api/shots?session=${A}`, { token: TOKEN_A }))).toHaveLength(1);
    // and once deleted, the same uid can be saved again
    await call(`/api/shots/${first.id}?session=${A}`, { method: "DELETE", token: TOKEN_A });
    expect((await body(save())).id).not.toBe(first.id);
  });

  it("lets the owner delete their shot", async () => {
    const { id } = await body(post(A, TOKEN_A));
    expect((await call(`/api/shots/${id}?session=${A}`, { method: "DELETE", token: TOKEN_A })).status).toBe(200);
    expect(await body(call(`/api/shots?session=${A}`, { token: TOKEN_A }))).toEqual([]);
  });
});
