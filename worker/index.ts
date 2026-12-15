import { Session } from "./session";
export { Session };

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
}

const CODE = /^[A-HJ-NP-Z2-9]{6}$/; // pairing codes skip look-alikes (I, O, 0, 1)

const SCHEMA = `CREATE TABLE IF NOT EXISTS shots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  club TEXT NOT NULL,
  ball_speed_mph REAL, club_speed_mph REAL, launch_deg REAL, direction_deg REAL,
  path_deg REAL, face_deg REAL, spin_rpm REAL, carry_yd REAL, total_yd REAL, offline_yd REAL,
  data TEXT NOT NULL
)`;
const INDEX = "CREATE INDEX IF NOT EXISTS shots_session_idx ON shots (session, id DESC)";

let schemaReady: Promise<unknown> | null = null;
function ensureSchema(db: D1Database) {
  schemaReady ??= db.batch([db.prepare(SCHEMA), db.prepare(INDEX)]).catch((e) => {
    schemaReady = null;
    throw e;
  });
  return schemaReady;
}

const json = (data: unknown, status = 200) => Response.json(data, { status });

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    const ws = url.pathname.match(/^\/ws\/([^/]+)$/);
    if (ws) {
      const code = ws[1].toUpperCase();
      if (!CODE.test(code)) return new Response("bad code", { status: 400 });
      const sessions = (ctx.exports as unknown as { Session: DurableObjectNamespace<Session> }).Session;
      return sessions.getByName(code).fetch(req);
    }

    if (url.pathname === "/api/shots") {
      await ensureSchema(env.DB);
      if (req.method === "GET") {
        const session = url.searchParams.get("session");
        const limit = Math.min(200, Number(url.searchParams.get("limit")) || 50);
        const q = session
          ? env.DB.prepare("SELECT id, session, created_at, data FROM shots WHERE session = ? ORDER BY id DESC LIMIT ?").bind(session, limit)
          : env.DB.prepare("SELECT id, session, created_at, data FROM shots ORDER BY id DESC LIMIT ?").bind(limit);
        const { results } = await q.all<{ id: number; session: string; created_at: string; data: string }>();
        return json(results.map((r) => ({ ...JSON.parse(r.data), id: r.id, session: r.session, at: r.created_at })));
      }
      if (req.method === "POST") {
        const body = (await req.json().catch(() => null)) as { session?: string; shot?: Record<string, any> } | null;
        const s = body?.shot;
        if (!body?.session || !CODE.test(body.session) || !s || typeof s.club !== "string") return json({ error: "bad shot" }, 400);
        const data = JSON.stringify(s);
        if (data.length > 200_000) return json({ error: "too large" }, 413);
        const v = (k: string, f = 1) => (typeof s[k]?.value === "number" ? s[k].value * f : null);
        const res = await env.DB.prepare(
          `INSERT INTO shots (session, club, ball_speed_mph, club_speed_mph, launch_deg, direction_deg, path_deg, face_deg, spin_rpm, carry_yd, total_yd, offline_yd, data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(body.session, s.club, v("ballSpeed", 2.23694), v("clubSpeed", 2.23694), v("launchDeg"), v("directionDeg"), v("pathDeg"), v("faceDeg"), v("spinRpm"), v("carry", 1.09361), v("total", 1.09361), v("offline", 1.09361), data)
          .run();
        return json({ id: res.meta.last_row_id });
      }
      return new Response("method not allowed", { status: 405 });
    }

    const del = url.pathname.match(/^\/api\/shots\/(\d+)$/);
    if (del && req.method === "DELETE") {
      await ensureSchema(env.DB);
      await env.DB.prepare("DELETE FROM shots WHERE id = ?").bind(Number(del[1])).run();
      return json({ ok: true });
    }

    if (url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404);
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
