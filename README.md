# Dew 2048 — Botanical Watercolor Edition

A server-authoritative 2048 game with organic watercolor/metaball liquid merge physics and a verified global leaderboard.

## Highlights

- **Organic Liquid Merging**: Tiles render as living watercolor dew droplets through an SVG metaball filter (`feGaussianBlur` + alpha-threshold `feColorMatrix`) paired with spring squash-and-stretch physics, radial pigment blooms, a high-DPI watercolor paper bleed canvas, and procedural Web Audio water-drop chimes.
- **Server-Authoritative P1 Engine**: Every move is validated on the Node.js/Express backend (`shared/engine.js` + `server.js`), which owns the board state, computes scores, and spawns random tiles with `crypto.randomInt`. The frontend uses deterministic optimistic prediction + a serialized move queue for zero-lag animations while keeping scores tamper-resistant.
- **Verified Global Leaderboard**: Real-time Firestore leaderboard with public read access (PII-free) and server-only writes via Firebase Admin SDK after Firebase Auth (Google Sign-In) ID token verification. Play immediately without a login wall, and sign in anytime to claim your run.
- **Engine Bug Fixes vs. Original Client-Side 2048**:
  - Fixed vertical merge scoring bug (`board[i][k]` → accurate merged value in all 4 directions).
  - Enforced strict single-merge-per-tile-per-turn rules.
  - Added 2-tile initial spawn, 2048 win/continue state, and keyboard + touch swipe controls.

## Development

```bash
npm install
npm run build
npm start
```

The server listens on `PORT` (default `8080`).

## Architecture

- `shared/engine.js` — Pure deterministic 2048 ruleset with stable tile IDs and merge-pair transitions.
- `server.js` — Express API (`/api/games`, `/api/games/:gameId/move`, `/api/games/:gameId/claim`) backed by Firestore via `firebase-admin`.
- `src/components/DewBoard.tsx` — 60fps hybrid watercolor bleed canvas + SVG gooey metaball renderer.
- `src/components/LeaderboardPanel.tsx` — Real-time global leaderboard & deferred Google Sign-In UI.
- `firestore.rules` — Audited least-privilege rules (`leaderboard` public read / server-only write; `games` server-only).
