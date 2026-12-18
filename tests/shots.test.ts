import { describe, expect, it } from "vitest";
import { ShotStore, shotTime } from "../src/hub/shots";
import type { ShotResult } from "../src/types";

/** In-memory shot API with an off switch, deduplicating by uid like the Worker. */
function fakeServer() {
  const rows = new Map<number, ShotResult>();
  let next = 1;
  const srv = {
    down: false,
    /** the save lands but the reply is lost */
    loseReplies: false,
    rows,
    posts: 0,
    api: async (path: string, init: RequestInit = {}): Promise<Response> => {
      if (srv.down) throw new TypeError("offline");
      const del = path.match(/^\/api\/shots\/(\d+)/);
      if (del && init.method === "DELETE") {
        rows.delete(Number(del[1]));
        return Response.json({ ok: true });
      }
      if (init.method === "POST") {
        srv.posts++;
        const { shot } = JSON.parse(String(init.body));
        let id = [...rows].find(([, s]) => s.uid === shot.uid)?.[0];
        if (!id) rows.set((id = next++), shot);
        if (srv.loseReplies) throw new TypeError("connection reset");
        return Response.json({ id });
      }
      return Response.json([...rows].map(([id, s]) => ({ ...s, id })).reverse());
    },
  };
  return srv;
}

const memory = () => {
  const m = new Map<string, string>();
  return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v) };
};
const shot = (at: string) => ({ at, club: "7i" }) as ShotResult;

describe("ShotStore", () => {
  it("saves a shot and gives it the server's id", async () => {
    const srv = fakeServer();
    const st = new ShotStore({ session: "ABCDEF", api: srv.api, storage: memory(), onChange: () => {} });
    const s = shot("2026-12-18T10:00:00Z");
    st.add(s);
    await st.flush();
    expect(s.id).toBe(1);
    expect(st.pending).toBe(0);
  });

  it("keeps shots through an outage and a reload, then saves each once", async () => {
    const srv = fakeServer();
    const storage = memory();
    srv.down = true;
    const a = new ShotStore({ session: "ABCDEF", api: srv.api, storage, onChange: () => {} });
    a.add(shot("2026-12-18T10:00:00Z"));
    a.add(shot("2026-12-18T10:01:00Z"));
    await a.flush();
    expect(a.pending).toBe(2);

    srv.down = false;
    const b = new ShotStore({ session: "ABCDEF", api: srv.api, storage, onChange: () => {} }); // page reloaded
    await b.load();
    await b.flush();
    expect(b.pending).toBe(0);
    expect(srv.rows.size).toBe(2);
    await b.load();
    expect(b.shots).toHaveLength(2);
  });

  it("a retry after a lost reply doesn't store the shot twice", async () => {
    const srv = fakeServer();
    const st = new ShotStore({ session: "ABCDEF", api: srv.api, storage: memory(), onChange: () => {} });
    srv.loseReplies = true;
    st.add(shot("2026-12-18T10:00:00Z"));
    await st.flush();
    srv.loseReplies = false;
    await st.flush();
    expect(srv.posts).toBe(2);
    expect(srv.rows.size).toBe(1);
  });

  it("deleting an unsaved shot means it's never saved", async () => {
    const srv = fakeServer();
    srv.down = true;
    const st = new ShotStore({ session: "ABCDEF", api: srv.api, storage: memory(), onChange: () => {} });
    const s = shot("2026-12-18T10:00:00Z");
    st.add(s);
    await st.flush();
    await st.remove(s);
    srv.down = false;
    await st.flush();
    expect(srv.rows.size).toBe(0);
  });

  it("orders server and local times together", () => {
    expect(shotTime("2026-12-18 10:00:30")).toBe(Date.parse("2026-12-18T10:00:30Z"));
    expect(shotTime("2026-12-18 10:00:30")).toBeGreaterThan(shotTime("2026-12-18T10:00:00.000Z"));
  });
});
