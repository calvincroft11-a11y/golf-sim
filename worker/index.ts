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
// Who owns a session's shot history: a hash of the secret token the hub keeps
// in its own storage. The pairing code is shown on screen and in the phone
// link, so it can't be the only thing guarding the history.
const OWNERS = `CREATE TABLE IF NOT EXISTS owners (
  session TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`;

// One row per shot the hub has saved, by the hub's own id for it: a retried
// save whose first attempt actually landed gets the existing row back instead
// of a duplicate.
const UIDS = `CREATE TABLE IF NOT EXISTS shot_uids (
  session TEXT NOT NULL,
  uid TEXT NOT NULL,
  shot_id INTEGER NOT NULL,
  PRIMARY KEY (session, uid)
)`;
const UID = /^[A-Za-z0-9_-]{8,40}$/;

const schemaReady = new WeakMap<D1Database, Promise<unknown>>();
function ensureSchema(db: D1Database) {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = db.batch([db.prepare(SCHEMA), db.prepare(INDEX), db.prepare(OWNERS), db.prepare(UIDS)]).catch((e) => {
      schemaReady.delete(db);
      throw e;
    });
    schemaReady.set(db, ready);
  }
  return ready;
}

const json = (data: unknown, status = 200) => Response.json(data, { status });

const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Check the request may touch this session's history. The first hub to show a
 * token for a session claims it; after that only the same token is accepted.
 * Returns an error response, or null when allowed.
 */
async function authorize(db: D1Database, session: string | null | undefined, req: Request): Promise<Response | null> {
  if (!session || !CODE.test(session)) return json({ error: "bad session" }, 400);
  const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!token || !TOKEN.test(token)) return json({ error: "missing token" }, 401);
  const hash = await sha256(token);
  await db.prepare("INSERT OR IGNORE INTO owners (session, token_hash) VALUES (?, ?)").bind(session, hash).run();
  const row = await db.prepare("SELECT token_hash FROM owners WHERE session = ?").bind(session).first<{ token_hash: string }>();
  return row?.token_hash === hash ? null : json({ error: "forbidden" }, 403);
}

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
        const denied = await authorize(env.DB, session, req);
        if (denied) return denied;
        const limit = Math.min(200, Number(url.searchParams.get("limit")) || 50);
        const { results } = await env.DB.prepare("SELECT id, session, created_at, data FROM shots WHERE session = ? ORDER BY id DESC LIMIT ?")
          .bind(session, limit)
          .all<{ id: number; session: string; created_at: string; data: string }>();
        return json(results.map((r) => ({ ...JSON.parse(r.data), id: r.id, session: r.session, at: r.created_at })));
      }
      if (req.method === "POST") {
        const body = (await req.json().catch(() => null)) as { session?: string; shot?: Record<string, any> } | null;
        const s = body?.shot;
        if (!body?.session || !CODE.test(body.session) || !s || typeof s.club !== "string") return json({ error: "bad shot" }, 400);
        const denied = await authorize(env.DB, body.session, req);
        if (denied) return denied;
        const data = JSON.stringify(s);
        if (data.length > 200_000) return json({ error: "too large" }, 413);
        const uid = typeof s.uid === "string" && UID.test(s.uid) ? s.uid : null;
        const existing = () =>
          uid ? env.DB.prepare("SELECT shot_id FROM shot_uids WHERE session = ? AND uid = ?").bind(body.session, uid).first<{ shot_id: number }>() : null;
        const already = await existing();
        if (already) return json({ id: already.shot_id });
        const v = (k: string, f = 1) => (typeof s[k]?.value === "number" ? s[k].value * f : null);
        const insert = env.DB.prepare(
          `INSERT INTO shots (session, club, ball_speed_mph, club_speed_mph, launch_deg, direction_deg, path_deg, face_deg, spin_rpm, carry_yd, total_yd, offline_yd, data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(body.session, s.club, v("ballSpeed", 2.23694), v("clubSpeed", 2.23694), v("launchDeg"), v("directionDeg"), v("pathDeg"), v("faceDeg"), v("spinRpm"), v("carry", 1.09361), v("total", 1.09361), v("offline", 1.09361), data);
        if (!uid) return json({ id: (await insert.run()).meta.last_row_id });
        // One transaction: if a concurrent retry got there first, the uid's
        // primary key fails, the shot insert rolls back, and we return theirs.
        try {
          const [res] = await env.DB.batch([
            insert,
            env.DB.prepare("INSERT INTO shot_uids (session, uid, shot_id) VALUES (?, ?, last_insert_rowid())").bind(body.session, uid),
          ]);
          return json({ id: res.meta.last_row_id });
        } catch (e) {
          const won = await existing();
          if (won) return json({ id: won.shot_id });
          throw e;
        }
      }
      return new Response("method not allowed", { status: 405 });
    }

    const del = url.pathname.match(/^\/api\/shots\/(\d+)$/);
    if (del && req.method === "DELETE") {
      await ensureSchema(env.DB);
      const session = url.searchParams.get("session");
      const denied = await authorize(env.DB, session, req);
      if (denied) return denied;
      await env.DB.batch([
        env.DB.prepare("DELETE FROM shots WHERE id = ? AND session = ?").bind(Number(del[1]), session),
        env.DB.prepare("DELETE FROM shot_uids WHERE shot_id = ? AND session = ?").bind(Number(del[1]), session),
      ]);
      return json({ ok: true });
    }

    if (url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404);
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
