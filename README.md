# Self Geo Guessing

A street view guessing game for friends. Each challenge is 5 random Google Street View places from anywhere in the world. Everyone in a session plays when it suits them, 60 seconds per place; once every player has finished, the board and maps open and the next 5 places start. One phone can be in many sessions (friends, family, …).

Free to run: the page is on **GitHub Pages**, the game server and database on **Supabase**'s free plan, and Street View and maps come from Google within its free monthly allowance. Google needs a billing account with a card, but the game pauses itself before anything would be charged (see below). No accounts for players: a phone remembers you, and your personal link gets you back in.

## Parts

- `public/` – the phone page (plain HTML, CSS, JS; Google Maps is loaded from Google). `public/config.js` holds the address of the game server.
- `supabase/functions/api/` – the game server, a Supabase Edge Function.
- `supabase/functions/_shared/core.js` – the game rules: sessions and invite links, the place picker, the 60-second clock, scoring, the reveal rule.
- `supabase/functions/_shared/places.js` – about 200 seed towns the picker searches around for Street View (5 different countries per challenge).
- `supabase/migrations/` – the database tables. Row level security is on with no policies, so only the game server can read them.
- `.github/workflows/pages.yml` – publishes `public/` to GitHub Pages on every push to `main`.

## Set up the server (once)

You need Node.js, a free Supabase account (sign in with GitHub) and two Google Maps keys (next section).

```
npm install
npx supabase login
npx supabase projects create self-geo-guessing --org-id <your org id from: npx supabase orgs list> --db-password <a long random password> --region eu-central-1
npx supabase link --project-ref <project ref printed above>
npx supabase db push
npx supabase secrets set GOOGLE_MAPS_BROWSER_KEY=<browser key> GOOGLE_MAPS_SERVER_KEY=<server key>
npx supabase functions deploy api --no-verify-jwt --use-api
```

Then put `https://<project ref>.supabase.co/functions/v1/api` in `public/config.js` and push to GitHub. In the repository's Settings → Pages, set Source to "GitHub Actions". The game is at `https://<your user>.github.io/self-geo-guessing/`.

Note: Supabase pauses free projects after a week with no use. Daily play keeps it awake; if it does pause, resume it from the Supabase dashboard.

## Google Maps keys (once)

In the [Google Cloud console](https://console.cloud.google.com/google/maps-apis), in a project with a billing account, enable **Maps JavaScript API** and **Street View Static API**. Then create two keys:

- **Browser key**, sent to the players' phones. Application restriction: Websites, `https://<your user>.github.io/*`. API restriction: Maps JavaScript API only.
- **Server key**, kept secret on Supabase. API restriction: Street View Static API only. It is only used to look up whether a photo exists, which is free and unlimited.

## Staying free

Google's free allowance per month is 5,000 Street View viewers and 10,000 maps ([price list](https://developers.google.com/maps/billing-and-pricing/pricing), checked December 2026). One visit uses one viewer, however many places are played, and at most a handful of maps.

1. **In the game:** the server counts every viewer and map before the page may create it. At 90% of either allowance the game pauses until the 1st of the next month. The numbers are at the top of `core.js`; the counts are in the `google_loads` table.
2. **At Google, as a backstop:** on the [Quotas page](https://console.cloud.google.com/google/maps-apis/quotas), lower the Maps JavaScript API's daily limits to 322 map loads and 161 Street View panoramas (the monthly allowance divided by 31). This also holds if someone misuses the browser key. A Google budget alert only sends an email; it doesn't stop anything.

## Try it on your computer

```
npm install
npm run dev
```

Open http://localhost:8787. Without Google keys the rounds use placeholder pictures that say where the answer is, and the map says "For development purposes only". To use real photos locally, put `GOOGLE_MAPS_BROWSER_KEY=...` and `GOOGLE_MAPS_SERVER_KEY=...` in a file named `.dev.vars` (the browser key must then also allow `http://localhost:8787/*`).

## Rules in the code

Points = 1000 × e^(−km / 2000), full 1,000 within 20 km; equal points go to the faster player. The creator sets how many players a session is for (2 to 8) and can change it later, but not below the number who joined. A challenge reveals once that many players have joined and all of them have finished it; then the next challenge opens. A round's answer is only sent after your guess is saved, other players' pins only after the reveal.

The answer to a round is a random point at most 100 m from the photo. Street View and maps by Google.
