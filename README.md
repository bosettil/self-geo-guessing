# Self Geo Guessing

A street view guessing game for friends. Each challenge is 5 random 360° street photos from anywhere in the world (from Mapillary). Everyone in a session plays when it suits them, 60 seconds per place; once every player has finished, the board and maps open and the next 5 places start. One phone can be in many sessions (friends, family, …).

Free to run, no card: the page is on **GitHub Pages**, the game server and database on **Supabase**'s free plan. No accounts for players: a phone remembers you, and your personal link gets you back in.

## Parts

- `public/` – the phone page (plain HTML, CSS, JS; Leaflet and MapillaryJS are copied into `public/vendor/`). `public/config.js` holds the address of the game server.
- `supabase/functions/api/` – the game server, a Supabase Edge Function.
- `supabase/functions/_shared/core.js` – the game rules: sessions and invite links, the place picker, the 60-second clock, scoring, the reveal rule.
- `supabase/functions/_shared/places.js` – about 200 seed towns the picker searches around for 360° photos (5 different countries per challenge).
- `supabase/migrations/` – the database tables. Row level security is on with no policies, so only the game server can read them.
- `.github/workflows/pages.yml` – publishes `public/` to GitHub Pages on every push to `main`.

## Set up the server (once)

You need Node.js, a free Supabase account (sign in with GitHub) and a free Mapillary client token (mapillary.com/dashboard/developers → Register application → Client Token).

```
npm install
npx supabase login
npx supabase projects create self-geo-guessing --org-id <your org id from: npx supabase orgs list> --db-password <a long random password> --region eu-central-1
npx supabase link --project-ref <project ref printed above>
npx supabase db push
npx supabase secrets set MAPILLARY_TOKEN=<your MLY|... token>
npx supabase functions deploy api --no-verify-jwt --use-api
```

Then put `https://<project ref>.supabase.co/functions/v1/api` in `public/config.js` and push to GitHub. In the repository's Settings → Pages, set Source to "GitHub Actions". The game is at `https://<your user>.github.io/self-geo-guessing/`.

Note: Supabase pauses free projects after a week with no use. Daily play keeps it awake; if it does pause, resume it from the Supabase dashboard.

## Try it on your computer

```
npm install
npm run dev
```

Open http://localhost:8787. Without a Mapillary token the rounds use placeholder pictures that say where the answer is. To use real photos locally, put `MAPILLARY_TOKEN=MLY|...` in a file named `.dev.vars`.

## Rules in the code

Points = 1000 × e^(−km / 2000), full 1,000 within 20 km; equal points go to the faster player. The creator sets how many players a session is for (2 to 8) and can change it later, but not below the number who joined. A challenge reveals once that many players have joined and all of them have finished it; then the next challenge opens. A round's answer is only sent after your guess is saved, other players' pins only after the reveal.

Street photos © Mapillary contributors, CC BY-SA 4.0. Map © OpenStreetMap contributors.
