// Supabase Edge Function "api": the game server.
// Deploy: npx supabase functions deploy api --no-verify-jwt
import postgres from "npm:postgres@3.4.5";
import { handleApi } from "../_shared/core.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });

// A tiny D1-style wrapper so the same game code runs here and in local tests.
class Stmt {
  constructor(private q: string, private args: unknown[] = []) {}
  bind(...args: unknown[]) { return new Stmt(this.q, args); }
  private exec() {
    let i = 0;
    return sql.unsafe(this.q.replace(/\?/g, () => "$" + ++i), this.args as any[]);
  }
  async all() { return { results: (await this.exec()).map((r: any) => ({ ...r })) }; }
  async first() { return (await this.all()).results[0] ?? null; }
  async run() { const r = await this.exec(); return { meta: { changes: r.count } }; }
}
const DB = {
  prepare: (q: string) => new Stmt(q),
  async batch(stmts: Stmt[]) { const out = []; for (const s of stmts) out.push(await s.all()); return out; },
};

Deno.serve((req) => {
  const { pathname } = new URL(req.url);
  const at = pathname.indexOf("/api");
  const path = at >= 0 ? pathname.slice(at + 4) : pathname;
  return handleApi(req, {
    DB,
    GOOGLE_MAPS_SERVER_KEY: Deno.env.get("GOOGLE_MAPS_SERVER_KEY"),
    GOOGLE_MAPS_BROWSER_KEY: Deno.env.get("GOOGLE_MAPS_BROWSER_KEY"),
  }, path);
});
