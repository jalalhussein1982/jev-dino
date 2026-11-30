# Jev Dino

Watch TypeSafe’s Jev choose **JUMP** or **WAIT** in a seeded, fixed-step desert runner. The page opens idle. **Play yourself** starts a free run with Space or a tap on the playfield. Opening the game, unlocking it and manual play make zero TypeSafe calls.

[Play Jev Dino](https://jev-dino-five.vercel.app)

## Start a live run

1. In the dedicated Supabase project **jev-dino**, set `TYPESAFE_API_KEY` under **Edge Functions → Secrets**. The server defaults to the versioned model `jev-1.14.0`. To change it, set the server-side `JEV_MODEL` to a supported versioned ID.
2. In the project's SQL Editor, run `select jev_private.issue_operator_pass();`. Copy the resulting 24-hour pass directly into **Operator access** in the game. The browser holds it in memory until reload or lock. The database stores its SHA-256 digest and expiry.
3. Select a starting level and **Watch Jev play**. You can also unlock from that button. Under **Decisions per run**, choose **4, 16, 48, 64 or 128**. The default is **48**. Use **4** for a smoke test. Stop ends new requests. **Run again on the same course** keeps the seed, starting level and mode, with a fresh run ID and counters. Pick a previous run in Decision history to inspect late answers or export its CSV.

## Run locally

Use Node 22.12+ or 24 and npm. Run `npm ci`, copy `.env.example` to `.env.local`, then run `npm run dev`. Manual play also works without the environment file. `npm run build` type-checks and builds to `dist/`.

`npm test` exercises deterministic physics, reaction timing, Edge responses and the migration on embedded Postgres. `npm run test:browser` exercises desktop and mobile with a delayed test adapter on port 3100. Install Chromium with `npx playwright install chromium` if needed, or set `CHROMIUM_PATH`. Test adapters live only under `tests/`.

## Course and timing

- Physics advances at **120 Hz** in a **768 px** world on every screen. The seed determines cactus dimensions and spacing. Every three clears advance one level, from 210 to 490 px/s. Taller cacti at higher levels narrow the safe takeoff window. A run ends on collision, Stop, page hide, provider failure, its decision limit, 15 clears or 120 seconds.
- While grounded with a visible target, Jev receives at most one snapshot every **300 ms**, with one request in flight. World motion continues. Both WAIT and JUMP are consumed on a physics tick. A stopped run or passed target discards the action. The last pending request can finish and update the original run's history.
- For front gap `d`, speed `s`, and widths `wD` and `wC`, horizontal overlap spans `d/s` through `(d+wD+wC)/s`. The briefing shifts that timeline once by the expected reply delay. The browser measures each consumed decision from its snapshot tick to the tick that acted on it, so the delay includes round trip, capture offset and tick rounding, and sends the median of the last five. Before the first sample the briefing assumes 0.3 s. Actual response time can differ.
- Jev sees two candidate takeoffs: **JUMP** on this reply, and the jump that **WAIT** leaves for the next reply, `max(0.3 s, delay)` later. For each it sees foot height where the cactus front reaches the nose and where its back clears the tail, from the same arc as the Space key, `max(0, v*t − g*t²/2)`, and the spare height above the cactus at both edges. Jev chooses JUMP only when this reply’s lower spare height is greater. Lower spare height peaks when the cactus passes under the apex, the middle of the safe takeoff window, so the comparison takes the reply nearest that middle rather than the first reply that clears. The game computes safe takeoff bounds separately for scoring.
- Replies act about 300 ms apart or one round trip apart, whichever is longer. Safe windows run about 540–590 ms at Warm-up, 320–350 ms at Rush and 200–260 ms at Overdrive. Where the window is wider than that spacing, some reply always lands inside it. At Overdrive the window can fall between two replies, so even a perfect JUMP/WAIT choice clears only about 70% of cacti at a steady 250 ms.
- During frame catch-up, the browser advances overdue physics ticks before sampling and can apply an input only at a tick boundary reached after the input became available.
- **Jev API** is Edge monotonic time from starting the TypeSafe fetch through parsing and validating its answer. **Browser round trip** is browser monotonic time from capture through response validation. On errors it records elapsed time to failure. **Acted in** ends on the consuming tick. Discarded and failed actions have no acted time.
- **Jump margin** is (latest safe takeoff tick − actual takeoff tick) × 8.33 ms. The first and last ticks of horizontal collision overlap must both fit inside the discrete jump arc above the cactus. Early jumps additionally report distance in time to the first safe tick. WAIT has no takeoff margin. These physics estimates have one-tick precision. After a collision, the run summary shows the actual takeoff gap and the safe range for that cactus in pixels from the dinosaur’s nose. The CSV also records speed, the gap at each consumed action, both safe gap bounds and the last takeoff tick for each cactus.
- The end table groups by **snapshot level**, with attempted decisions, valid latency sample counts, median and nearest-rank P95 API latency (including valid discarded replies), mean safe-window duration and actual cacti cleared / visible cacti attempted. Compare these columns together across levels. The export includes returned model, IDs, timing, physics bounds, disposition, end reason and obstacle outcome. History stays in the tab until reload.

## Production deployment

Source is [jalalhussein1982/jev-dino](https://github.com/jalalhussein1982/jev-dino). The Supabase project ref is `xgkmeshdddrzqvenaglt` in Frankfurt. Apply the versioned migrations in `supabase/migrations` in order, then deploy the `jev-decision` directory as one Edge Function. Its own operator authorization requires `verify_jwt = false`. This project uses Supabase management deployment for migrations and functions, and Vercel’s Git integration for frontend releases from `main`.

In the dedicated Vercel project **jev-dino**, link this repository, select Vite, build with `npm run build` and publish `dist`. Set only `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the selected Supabase project in the production build. Set TypeSafe secrets directly in Supabase. The cross-origin endpoint uses explicit operator authorization with no cookies.

The database admits calls atomically before contacting TypeSafe. Caps are 128 per run, 4 per rolling second per run, 8 per rolling second project-wide, 400 per UTC day and 2,000 total. Admissions include failed upstream calls. The game invokes the Edge Function in the Frankfurt database region. Concurrent instances share one short transaction lock. After TypeSafe returns, the function releases the reservation in the background so the browser can consume the answer immediately. A 30-second lease bounds abandoned in-flight reservations. The provider deadline is 4.5 seconds and the browser deadline is 10 seconds. The private quota tables and service-only RPCs deny client access.

[TypeSafe System One](https://docs.typesafe.ai/api/system-one) · [Choice](https://docs.typesafe.ai/primitives/choice) · [Versioned models](https://docs.typesafe.ai/models) · [Supabase Edge secrets](https://supabase.com/docs/guides/functions/secrets) · [Vercel Git deployments](https://vercel.com/docs/git)
