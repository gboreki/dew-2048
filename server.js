import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import {
  VALID_DIRECTIONS,
  applyMove,
  getEmptyCells,
  getMaxTile,
  hasAvailableMoves,
} from './shared/engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const configPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

if (!getApps().length) {
  initializeApp({ projectId: firebaseConfig.projectId });
}

const adminAuth = getAdminAuth();
const db = getAdminFirestore(firebaseConfig.firestoreDatabaseId);

const GAMES_COL = 'games';
const LEADERBOARD_COL = 'leaderboard';

const app = express();
app.use(express.json({ limit: '16kb' }));

function hashSecret(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest('hex');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function spawnServerTile(tiles, nextTileId) {
  const empty = getEmptyCells(tiles);
  if (empty.length === 0) return { spawned: null, nextTileId };
  const cell = empty[crypto.randomInt(0, empty.length)];
  // 90% chance of 2, 10% chance of 4 using CSPRNG
  const value = crypto.randomInt(0, 10) === 0 ? 4 : 2;
  const tile = {
    id: nextTileId,
    row: cell.row,
    col: cell.col,
    value,
  };
  return { spawned: tile, nextTileId: nextTileId + 1 };
}

function sanitizeDisplayName(rawName, email) {
  const fallback = email ? email.split('@')[0] : 'Player';
  const candidate = (rawName || fallback || 'Player')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const clean = candidate.slice(0, 32);
  return clean.length >= 1 ? clean : 'Player';
}

function sanitizePhotoURL(url) {
  if (typeof url !== 'string') return '';
  if (url.length > 500) return '';
  if (!url.startsWith('https://')) return '';
  return url;
}

/**
 * Optionally verify Firebase ID token from Authorization header.
 * Returns decoded token or null if no header is present.
 * Throws if an Authorization header is present but invalid.
 */
async function verifyOptionalAuth(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return null;
  if (!authHeader.startsWith('Bearer ')) {
    const err = new Error('Invalid Authorization header format');
    err.status = 401;
    throw err;
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    const err = new Error('Empty bearer token');
    err.status = 401;
    throw err;
  }
  try {
    return await adminAuth.verifyIdToken(idToken);
  } catch {
    const err = new Error('Invalid or expired Firebase ID token');
    err.status = 401;
    throw err;
  }
}

/**
 * Verify caller is authorized to interact with a game session.
 * - If game has ownerId: caller must provide valid Firebase ID token matching ownerId.
 * - If game is unclaimed (ownerId === null): caller must provide matching X-Game-Secret.
 */
function assertGameAccess(game, decodedUser, gameSecret) {
  if (game.ownerId) {
    if (decodedUser && decodedUser.uid === game.ownerId) {
      return true;
    }
    const err = new Error('Forbidden: game belongs to another player');
    err.status = 403;
    throw err;
  }
  if (gameSecret && timingSafeEqualHex(hashSecret(gameSecret), game.secretHash)) {
    return true;
  }
  const err = new Error('Forbidden: invalid game session secret');
  err.status = 403;
  throw err;
}

/**
 * Update the player's verified global leaderboard entry inside or after a game update.
 * Only writes when the player is authenticated and score > 0.
 */
async function syncLeaderboardForPlayer(decodedUser, gameId, gameData, incrementGamesPlayed = false) {
  if (!decodedUser || !decodedUser.uid) {
    return { personalBestUpdated: false, bestScore: 0 };
  }

  const uid = decodedUser.uid;
  const displayName = sanitizeDisplayName(decodedUser.name, decodedUser.email);
  const photoURL = sanitizePhotoURL(decodedUser.picture);
  const ref = db.collection(LEADERBOARD_COL).doc(uid);
  const now = new Date().toISOString();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap.exists ? snap.data() : null;

    const prevScore = prev?.score ?? 0;
    const prevMaxTile = prev?.maxTile ?? 0;
    const prevGamesPlayed = prev?.gamesPlayed ?? 0;
    const nextGamesPlayed = incrementGamesPlayed ? prevGamesPlayed + 1 : Math.max(prevGamesPlayed, 1);

    const isNewBest =
      !prev ||
      gameData.score > prevScore ||
      (gameData.score === prevScore && gameData.maxTile > prevMaxTile);

    if (isNewBest && gameData.score > 0) {
      tx.set(ref, {
        uid,
        displayName,
        photoURL,
        score: gameData.score,
        maxTile: gameData.maxTile,
        moves: gameData.moves,
        won: Boolean(gameData.wonReached),
        gamesPlayed: nextGamesPlayed,
        gameId,
        achievedAt: now,
        updatedAt: now,
      });
      return { personalBestUpdated: true, bestScore: gameData.score };
    }

    if (prev && (incrementGamesPlayed || prev.displayName !== displayName || prev.photoURL !== photoURL)) {
      tx.update(ref, {
        displayName,
        photoURL,
        gamesPlayed: nextGamesPlayed,
        updatedAt: now,
      });
    }

    return { personalBestUpdated: false, bestScore: prevScore };
  });
}

function serializeGameResponse(gameId, gameData, extra = {}) {
  return {
    gameId,
    tiles: gameData.tiles,
    nextTileId: gameData.nextTileId,
    score: gameData.score,
    maxTile: gameData.maxTile,
    moves: gameData.moves,
    status: gameData.status,
    wonReached: gameData.wonReached,
    claimed: Boolean(gameData.ownerId),
    ...extra,
  };
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Start a new server-authoritative game session
app.post('/api/games', async (req, res) => {
  try {
    const decodedUser = await verifyOptionalAuth(req);
    const gameId = crypto.randomBytes(12).toString('hex');
    const gameSecret = crypto.randomBytes(24).toString('hex');
    const secretHash = hashSecret(gameSecret);

    let tiles = [];
    let nextTileId = 1;

    const first = spawnServerTile(tiles, nextTileId);
    if (first.spawned) tiles.push(first.spawned);
    nextTileId = first.nextTileId;

    const second = spawnServerTile(tiles, nextTileId);
    if (second.spawned) tiles.push(second.spawned);
    nextTileId = second.nextTileId;

    const now = new Date().toISOString();
    const gameData = {
      ownerId: decodedUser ? decodedUser.uid : null,
      secretHash,
      tiles,
      nextTileId,
      score: 0,
      maxTile: getMaxTile(tiles),
      moves: 0,
      status: 'active',
      wonReached: false,
      createdAt: now,
      updatedAt: now,
    };

    await db.collection(GAMES_COL).doc(gameId).set(gameData);

    let personalBest = 0;
    if (decodedUser) {
      const sync = await syncLeaderboardForPlayer(decodedUser, gameId, gameData, true);
      personalBest = sync.bestScore;
    }

    res.status(201).json(
      serializeGameResponse(gameId, gameData, {
        gameSecret: decodedUser ? undefined : gameSecret,
        personalBest,
      })
    );
  } catch (err) {
    console.error('POST /api/games failed:', err);
    res.status(err.status || 500).json({ error: err.message || 'Failed to create game' });
  }
});

// Fetch current authoritative game state (used for resume/reconcile)
app.get('/api/games/:gameId', async (req, res) => {
  try {
    const { gameId } = req.params;
    if (!/^[a-f0-9]{24}$/.test(gameId)) {
      return res.status(400).json({ error: 'Invalid gameId' });
    }
    const decodedUser = await verifyOptionalAuth(req);
    const gameSecret = req.headers['x-game-secret'];

    const snap = await db.collection(GAMES_COL).doc(gameId).get();
    if (!snap.exists) {
      return res.status(404).json({ error: 'Game session not found' });
    }
    const gameData = snap.data();
    assertGameAccess(gameData, decodedUser, typeof gameSecret === 'string' ? gameSecret : '');

    res.json(serializeGameResponse(gameId, gameData));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Failed to load game' });
  }
});

// Execute an authoritative move on the server
app.post('/api/games/:gameId/move', async (req, res) => {
  try {
    const { gameId } = req.params;
    if (!/^[a-f0-9]{24}$/.test(gameId)) {
      return res.status(400).json({ error: 'Invalid gameId' });
    }

    const { direction, expectedMoves } = req.body || {};
    if (!VALID_DIRECTIONS.has(direction)) {
      return res.status(400).json({ error: 'direction must be up, down, left, or right' });
    }

    const decodedUser = await verifyOptionalAuth(req);
    const gameSecret = typeof req.headers['x-game-secret'] === 'string' ? req.headers['x-game-secret'] : '';
    const ref = db.collection(GAMES_COL).doc(gameId);

    const txResult = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        const err = new Error('Game session not found');
        err.status = 404;
        throw err;
      }

      const game = snap.data();
      assertGameAccess(game, decodedUser, gameSecret);

      if (typeof expectedMoves === 'number' && expectedMoves !== game.moves) {
        return {
          desynced: true,
          changed: false,
          gameData: game,
          movements: [],
          merges: [],
          spawned: null,
          scoreDelta: 0,
          justWon: false,
        };
      }

      if (game.status === 'over') {
        return {
          desynced: false,
          changed: false,
          gameData: game,
          movements: [],
          merges: [],
          spawned: null,
          scoreDelta: 0,
          justWon: false,
        };
      }

      const moveResult = applyMove(game.tiles, direction, game.nextTileId);
      if (!moveResult.changed) {
        return {
          desynced: false,
          changed: false,
          gameData: game,
          movements: [],
          merges: [],
          spawned: null,
          scoreDelta: 0,
          justWon: false,
        };
      }

      const { spawned, nextTileId } = spawnServerTile(moveResult.tiles, moveResult.nextTileId);
      const finalTiles = spawned ? [...moveResult.tiles, spawned] : moveResult.tiles;
      const newScore = game.score + moveResult.scoreDelta;
      const newMaxTile = getMaxTile(finalTiles);
      const justWon = !game.wonReached && newMaxTile >= 2048;
      const wonReached = Boolean(game.wonReached || newMaxTile >= 2048);
      const status = hasAvailableMoves(finalTiles) ? 'active' : 'over';
      const now = new Date().toISOString();

      const updatedGame = {
        ...game,
        tiles: finalTiles,
        nextTileId,
        score: newScore,
        maxTile: newMaxTile,
        moves: game.moves + 1,
        status,
        wonReached,
        updatedAt: now,
      };

      tx.update(ref, {
        tiles: updatedGame.tiles,
        nextTileId: updatedGame.nextTileId,
        score: updatedGame.score,
        maxTile: updatedGame.maxTile,
        moves: updatedGame.moves,
        status: updatedGame.status,
        wonReached: updatedGame.wonReached,
        updatedAt: updatedGame.updatedAt,
      });

      return {
        desynced: false,
        changed: true,
        gameData: updatedGame,
        movements: moveResult.movements,
        merges: moveResult.merges,
        spawned,
        scoreDelta: moveResult.scoreDelta,
        justWon,
      };
    });

    let personalBestUpdated = false;
    let personalBest = 0;

    if (decodedUser && txResult.changed && txResult.gameData.score > 0) {
      const sync = await syncLeaderboardForPlayer(decodedUser, gameId, txResult.gameData, false);
      personalBestUpdated = sync.personalBestUpdated;
      personalBest = sync.bestScore;
    }

    res.json(
      serializeGameResponse(gameId, txResult.gameData, {
        changed: txResult.changed,
        desynced: txResult.desynced,
        movements: txResult.movements,
        merges: txResult.merges,
        spawned: txResult.spawned,
        scoreDelta: txResult.scoreDelta,
        justWon: txResult.justWon,
        personalBestUpdated,
        personalBest,
      })
    );
  } catch (err) {
    console.error('POST /api/games/:gameId/move failed:', err);
    res.status(err.status || 500).json({ error: err.message || 'Move failed' });
  }
});

// Claim an anonymous server-authoritative game after signing in with Google
app.post('/api/games/:gameId/claim', async (req, res) => {
  try {
    const { gameId } = req.params;
    if (!/^[a-f0-9]{24}$/.test(gameId)) {
      return res.status(400).json({ error: 'Invalid gameId' });
    }

    const decodedUser = await verifyOptionalAuth(req);
    if (!decodedUser) {
      return res.status(401).json({ error: 'Sign in with Google to claim and save your verified score' });
    }

    const gameSecret = typeof req.headers['x-game-secret'] === 'string' ? req.headers['x-game-secret'] : '';
    const ref = db.collection(GAMES_COL).doc(gameId);

    const { gameData, newlyClaimed } = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        const err = new Error('Game session not found');
        err.status = 404;
        throw err;
      }

      const game = snap.data();
      if (game.ownerId) {
        if (game.ownerId !== decodedUser.uid) {
          const err = new Error('This game session already belongs to another player');
          err.status = 403;
          throw err;
        }
        return { gameData: game, newlyClaimed: false };
      }

      if (!gameSecret || !timingSafeEqualHex(hashSecret(gameSecret), game.secretHash)) {
        const err = new Error('Invalid game session secret');
        err.status = 403;
        throw err;
      }

      const updatedAt = new Date().toISOString();
      const updated = {
        ...game,
        ownerId: decodedUser.uid,
        updatedAt,
      };
      tx.update(ref, { ownerId: decodedUser.uid, updatedAt });
      return { gameData: updated, newlyClaimed: true };
    });

    const sync = await syncLeaderboardForPlayer(decodedUser, gameId, gameData, newlyClaimed);

    res.json(
      serializeGameResponse(gameId, gameData, {
        personalBestUpdated: sync.personalBestUpdated,
        personalBest: sync.bestScore,
      })
    );
  } catch (err) {
    console.error('POST /api/games/:gameId/claim failed:', err);
    res.status(err.status || 500).json({ error: err.message || 'Claim failed' });
  }
});

// Serve built React app in production
const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  const indexHtml = path.join(distDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    res.sendFile(indexHtml);
  } else {
    res.status(503).send('Frontend build not found. Run npm run build.');
  }
});

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`Dew 2048 listening at http://localhost:${port}`);
});
