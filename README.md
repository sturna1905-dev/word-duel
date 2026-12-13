# Word Duel — Online (real-time 2-player)

A server-authoritative, real-time multiplayer version of Word Duel built with
**Node.js + Express + Socket.IO**. Two people on different computers play over
the internet: one creates a room, shares the code/link, the other joins.

- **Server owns the truth** — the board, whose turn it is, the timer, and the
  dictionary all live on the server, so moves are validated and nobody can cheat.
- **Rooms** — 4-character codes (e.g. `WXYZ`). Create → share → join.
- **Seats** — Team A, Team B, or Spectator. Only the current team's player can act.
- **Live sync** — swaps, locks, scores, turn changes, and the countdown stream to
  every client via WebSockets. Reconnect-safe.

---

## Run it locally

Requires **Node.js 18+**.

```bash
cd word-duel-online
npm install
npm start
```

Open **http://localhost:3000** in your browser.

- Click **Create room**, note the 4-letter code.
- Open a second browser (or another device **on the same network**, using your
  machine's LAN IP, e.g. `http://192.168.1.20:3000`) and **Join** with the code.

### Play with someone over the internet (quick, no deploy)

Use a tunnel to expose your local server to a public URL:

```bash
npx localtunnel --port 3000
# or: ngrok http 3000
```

Share the public URL + room code with your friend. (Tunnels are great for a quick
game; for something permanent, deploy below.)

---

## Deploy to a free cloud host (permanent public URL)

The project is deploy-ready. Easiest path is **Render** (free tier):

1. Push this folder to a GitHub repo.
2. On <https://render.com> → **New +** → **Blueprint** → pick the repo.
   `render.yaml` is already included, so it configures itself
   (build: `npm install`, start: `npm start`, health check: `/healthz`).
3. Render gives you a public URL like `https://word-duel-online.onrender.com`.
   Share it — anyone can create/join rooms.

### Lock down CORS after deploy (recommended)

The server reads an optional `CLIENT_ORIGIN` env var. When set, only that origin
may connect (WebSocket + HTTP); when unset it allows any origin (`*`) for easy
local development.

1. First deploy with it unset — note the public URL Render gives you.
2. In Render → your service → **Environment** → add
   `CLIENT_ORIGIN = https://word-duel-online.onrender.com` (your exact URL).
   Comma-separate if you have more than one origin.
3. Save → Render redeploys. CORS is now restricted to your app.

Locally you don't need to set it (`npm start` just works).

Other hosts work too (they all respect the `PORT` env var and `npm start`):

- **Railway** — New Project → Deploy from repo → it auto-detects Node.
- **Fly.io** — `fly launch` then `fly deploy`.

> Note: free tiers may "sleep" when idle; the first request after a nap takes a
> few seconds to wake. WebSockets are supported on all three.

---

## Project structure

```
word-duel-online/
├── server.js        # Socket.IO server: rooms, seats, timer, move relay
├── game.js          # Pure, authoritative game engine (validation, scoring, turns)
├── words.json       # Embedded dictionary (~4,000 words)
├── package.json
├── render.yaml      # One-click Render blueprint
├── .gitignore
└── public/          # Static client served by Express
    ├── index.html
    ├── styles.css
    └── app.js        # Renders server snapshots, sends move intents
```

## How the protocol works

Client → server (intents, all validated server-side):
- `create {names, rounds, seconds}` → `{code, seat}`
- `join {code, seat}` → `{seat, snapshot}`
- `takeSeat {seat}` / `rename {team, name}` / `config {rounds, seconds}` / `newgame`
- `action {type:'swap', team, i, j}` | `{type:'lock', a, b}` | `{type:'end'}`

Server → clients:
- `state {…snapshot, room, timeLeft}` — full authoritative state to render from
- `tick {timeLeft}` — per-second countdown
- `move {…event}` / `log {html}` — feed/animation hooks
- `gameover {winner, snapshot}`

## Game rules

- 26 letter tiles per team in a 5-column grid.
- Each turn: up to **1 swap** (your board = build, opponent's = sabotage) **and
  1 lock**, in any order.
- Lock = a valid 3+ letter word along a straight line in **any of 8 directions**.
- Locked tiles freeze; tiles are reusable so words can overlap.
- **Score = 1 + word length.** Highest score after all rounds wins (ties possible).
- Timer per turn; running out passes the turn with no penalty.

To expand the dictionary, replace `words.json` with a larger list of lowercase words.
