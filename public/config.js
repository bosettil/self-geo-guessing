// Where the game server lives. Set by setup to your Supabase project's function address.
window.SGG_CONFIG = {
  api: "https://uxvyxreddwxdczlkyafr.supabase.co/functions/v1/api",
};
// Local testing (npm run dev) uses the local server instead.
if (["localhost", "127.0.0.1"].includes(location.hostname)) window.SGG_CONFIG.api = location.port === "8788" ? "/functions/v1/api" : "/api";
