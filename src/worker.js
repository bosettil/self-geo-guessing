// Local test server: `npm run dev` serves public/ and the API with a local SQLite (D1) database.
import { handleApi } from "../supabase/functions/_shared/core.js";

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith("/api/")) return handleApi(req, env, pathname.slice(4));
    return env.ASSETS.fetch(req);
  },
};
