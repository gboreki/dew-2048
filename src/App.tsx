import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  CheckCircle2,
  Droplets,
  ExternalLink,
  LogIn,
  RotateCcw,
  Send,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { applyMove } from '../shared/engine.js';
import {
  auth,
  getStandaloneSignInUrl,
  signInWithGoogle,
  signOutUser,
} from './firebase';
import {
  DewBoard,
  type MoveAnimationPacket,
  type SpawnAnimationPacket,
  type TileData,
} from './components/DewBoard';
import { LeaderboardPanel } from './components/LeaderboardPanel';
import { getPigment, PIGMENT_SCALE } from './palette';
import { dewSound } from './sound';

type Direction = 'up' | 'down' | 'left' | 'right';

interface GameState {
  gameId: string;
  gameSecret?: string;
  tiles: TileData[];
  nextTileId: number;
  score: number;
  maxTile: number;
  moves: number;
  status: 'active' | 'over';
  wonReached: boolean;
  claimed: boolean;
  guestDisplayName: string | null;
  guestEntryId: string | null;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [needsStandaloneLink, setNeedsStandaloneLink] = useState(false);

  const [guestNameDraft, setGuestNameDraft] = useState('');
  const [submittingGuest, setSubmittingGuest] = useState(false);
  const [guestError, setGuestError] = useState<string | null>(null);

  const [game, setGame] = useState<GameState | null>(null);
  const [bestScore, setBestScore] = useState<number>(0);
  const [personalBestFlash, setPersonalBestFlash] = useState(false);
  const [showWinModal, setShowWinModal] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [syncState, setSyncState] = useState<'starting' | 'synced' | 'syncing' | 'error'>('starting');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [movePacket, setMovePacket] = useState<MoveAnimationPacket | null>(null);
  const [spawnPacket, setSpawnPacket] = useState<SpawnAnimationPacket | null>(null);
  const [nudgeDirection, setNudgeDirection] = useState<Direction | null>(null);

  const gameRef = useRef<GameState | null>(null);
  gameRef.current = game;
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  // Serialized async move queue so rapid keystrokes never race the server
  const moveQueueRef = useRef<Direction[]>([]);
  const processingQueueRef = useRef(false);
  const animSeqRef = useRef(1);
  const spawnSeqRef = useRef(1);
  const nudgeTimerRef = useRef<number | null>(null);

  const getAuthHeaders = useCallback(async (secret?: string): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const currentUser = userRef.current;
    if (currentUser) {
      const token = await currentUser.getIdToken();
      headers.Authorization = `Bearer ${token}`;
    }
    if (secret) {
      headers['X-Game-Secret'] = secret;
    }
    return headers;
  }, []);

  const claimCurrentGameIfNeeded = useCallback(
    async (targetUser: User, currentGame: GameState | null) => {
      if (!currentGame || currentGame.claimed || !currentGame.gameSecret) return;
      try {
        const token = await targetUser.getIdToken();
        const resp = await fetch(`/api/games/${currentGame.gameId}/claim`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'X-Game-Secret': currentGame.gameSecret,
          },
        });
        if (!resp.ok) return;
        const data = await resp.json();
        setGame((prev) =>
          prev && prev.gameId === data.gameId
            ? {
                ...prev,
                claimed: true,
                gameSecret: undefined,
                guestDisplayName: null,
                guestEntryId: null,
              }
            : prev
        );
        if (typeof data.personalBest === 'number' && data.personalBest > 0) {
          setBestScore((prev) => Math.max(prev, data.personalBest));
        }
        if (data.personalBestUpdated) {
          setPersonalBestFlash(true);
          window.setTimeout(() => setPersonalBestFlash(false), 2200);
        }
      } catch {
        // Silently ignore claim race if game already rotated
      }
    },
    []
  );

  const startNewGame = useCallback(async () => {
    moveQueueRef.current = [];
    setShowWinModal(false);
    setErrorBanner(null);
    setGuestError(null);
    setSyncState('starting');

    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/games', {
        method: 'POST',
        headers,
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body.error || 'Could not start a new game');
      }
      const data = await resp.json();
      const nextGame: GameState = {
        gameId: data.gameId,
        gameSecret: data.gameSecret,
        tiles: data.tiles,
        nextTileId: data.nextTileId,
        score: data.score,
        maxTile: data.maxTile,
        moves: data.moves,
        status: data.status,
        wonReached: Boolean(data.wonReached),
        claimed: Boolean(data.claimed),
        guestDisplayName: data.guestDisplayName || null,
        guestEntryId: data.guestEntryId || null,
      };
      setGame(nextGame);
      if (typeof data.personalBest === 'number' && data.personalBest > 0) {
        setBestScore((prev) => Math.max(prev, data.personalBest));
      }
      // Gently animate initial tiles landing
      if (nextGame.tiles.length > 0) {
        setSpawnPacket({
          seq: spawnSeqRef.current++,
          tile: nextGame.tiles[nextGame.tiles.length - 1],
        });
      }
      setSyncState('synced');
    } catch (err) {
      setSyncState('error');
      setErrorBanner(err instanceof Error ? err.message : 'Unable to reach game server.');
    }
  }, [getAuthHeaders]);

  // Listen for Firebase Auth state; initialize game once initial auth state resolves
  const initializedRef = useRef(false);
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      userRef.current = nextUser;
      setAuthLoading(false);

      if (!initializedRef.current) {
        initializedRef.current = true;
        startNewGame();
      } else if (nextUser && gameRef.current && !gameRef.current.claimed) {
        await claimCurrentGameIfNeeded(nextUser, gameRef.current);
      }
    });
    return () => unsub();
  }, [startNewGame, claimCurrentGameIfNeeded]);

  const triggerNudge = useCallback((dir: Direction) => {
    setNudgeDirection(dir);
    if (nudgeTimerRef.current) window.clearTimeout(nudgeTimerRef.current);
    nudgeTimerRef.current = window.setTimeout(() => setNudgeDirection(null), 160);
  }, []);

  const drainMoveQueue = useCallback(async () => {
    if (processingQueueRef.current) return;
    processingQueueRef.current = true;

    try {
      while (moveQueueRef.current.length > 0) {
        const dir = moveQueueRef.current.shift()!;
        const current = gameRef.current;
        if (!current || current.status === 'over') {
          moveQueueRef.current = [];
          break;
        }

        // 1. Optimistic local prediction using shared deterministic engine for 0ms organic animation
        const preview = applyMove(current.tiles, dir, current.nextTileId);
        if (!preview.changed) {
          triggerNudge(dir);
          continue;
        }

        // Immediately trigger organic metaball fusion + watercolor bleed + sound!
        setMovePacket({
          seq: animSeqRef.current++,
          direction: dir,
          movements: preview.movements,
          merges: preview.merges,
        });

        if (preview.merges.length > 0) {
          preview.merges.forEach((m, idx) => dewSound.playMerge(m.toValue, idx));
        } else {
          dewSound.playSlide();
        }

        const optimisticState: GameState = {
          ...current,
          tiles: preview.tiles,
          nextTileId: preview.nextTileId,
          score: current.score + preview.scoreDelta,
          maxTile: Math.max(current.maxTile, preview.maxTile),
        };
        setGame(optimisticState);
        gameRef.current = optimisticState;
        setSyncState('syncing');

        // 2. Authoritative server move validation + CSPRNG tile spawn + verified leaderboard update
        try {
          const headers = await getAuthHeaders(current.gameSecret);
          const resp = await fetch(`/api/games/${current.gameId}/move`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              direction: dir,
              expectedMoves: current.moves,
            }),
          });

          if (!resp.ok) {
            const body = await resp.json().catch(() => ({}));
            throw new Error(body.error || 'Move could not be verified');
          }

          const data = await resp.json();
          const reconciled: GameState = {
            gameId: data.gameId,
            gameSecret: current.gameSecret,
            tiles: data.tiles,
            nextTileId: data.nextTileId,
            score: data.score,
            maxTile: data.maxTile,
            moves: data.moves,
            status: data.status,
            wonReached: Boolean(data.wonReached),
            claimed: Boolean(data.claimed),
            guestDisplayName: data.guestDisplayName || null,
            guestEntryId: data.guestEntryId || null,
          };

          setGame(reconciled);
          gameRef.current = reconciled;
          setErrorBanner(null);
          setSyncState('synced');

          if (data.spawned) {
            setSpawnPacket({
              seq: spawnSeqRef.current++,
              tile: data.spawned,
            });
          }

          if (data.justWon) {
            dewSound.playWin();
            setShowWinModal(true);
          }

          if (typeof data.personalBest === 'number' && data.personalBest > 0) {
            setBestScore((prev) => Math.max(prev, data.personalBest));
          } else {
            setBestScore((prev) => Math.max(prev, data.score));
          }

          if (data.personalBestUpdated) {
            setPersonalBestFlash(true);
            window.setTimeout(() => setPersonalBestFlash(false), 2000);
          }
        } catch (err) {
          // Reconcile back to server truth on network hiccup
          setSyncState('error');
          setErrorBanner(err instanceof Error ? err.message : 'Connection hiccup — syncing board.');
          moveQueueRef.current = [];
          try {
            const headers = await getAuthHeaders(current.gameSecret);
            const resync = await fetch(`/api/games/${current.gameId}`, { headers });
            if (resync.ok) {
              const truth = await resync.json();
              const recovered: GameState = {
                ...current,
                tiles: truth.tiles,
                nextTileId: truth.nextTileId,
                score: truth.score,
                maxTile: truth.maxTile,
                moves: truth.moves,
                status: truth.status,
                wonReached: Boolean(truth.wonReached),
                claimed: Boolean(truth.claimed),
                guestDisplayName: truth.guestDisplayName || null,
                guestEntryId: truth.guestEntryId || null,
              };
              setGame(recovered);
              gameRef.current = recovered;
              setSyncState('synced');
            }
          } catch {
            // Keep error banner visible
          }
        }
      }
    } finally {
      processingQueueRef.current = false;
    }
  }, [getAuthHeaders, triggerNudge]);

  const enqueueMove = useCallback(
    (dir: Direction) => {
      if (!gameRef.current || gameRef.current.status === 'over') return;
      // Cap queued burst moves at 2 so controls stay crisp and never lag behind
      if (moveQueueRef.current.length >= 2) return;
      moveQueueRef.current.push(dir);
      drainMoveQueue();
    },
    [drainMoveQueue]
  );

  // Keyboard controls (Arrows + WASD)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      ) {
        return;
      }
      let dir: Direction | null = null;
      switch (e.key) {
        case 'ArrowUp':
        case 'w':
        case 'W':
          dir = 'up';
          break;
        case 'ArrowDown':
        case 's':
        case 'S':
          dir = 'down';
          break;
        case 'ArrowLeft':
        case 'a':
        case 'A':
          dir = 'left';
          break;
        case 'ArrowRight':
        case 'd':
        case 'D':
          dir = 'right';
          break;
      }
      if (dir) {
        e.preventDefault();
        enqueueMove(dir);
      }
    };

    window.addEventListener('keydown', onKeyDown, { passive: false });
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enqueueMove]);

  const handleSubmitGuest = useCallback(async (rawName: string) => {
    const current = gameRef.current;
    if (!current || !current.gameSecret) return;
    const trimmed = rawName.trim();
    if (trimmed.length < 2 || trimmed.length > 24) {
      setGuestError('Enter a nickname between 2 and 24 characters.');
      return;
    }

    setSubmittingGuest(true);
    setGuestError(null);
    try {
      const resp = await fetch(`/api/games/${current.gameId}/submit-guest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Game-Secret': current.gameSecret,
        },
        body: JSON.stringify({ displayName: trimmed }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || 'Could not record guest score');
      }
      setGame((prev) =>
        prev && prev.gameId === data.gameId
          ? {
              ...prev,
              guestDisplayName: data.guestDisplayName || trimmed,
              guestEntryId: data.guestEntryId || `guest_${data.gameId}`,
            }
          : prev
      );
      setPersonalBestFlash(true);
      window.setTimeout(() => setPersonalBestFlash(false), 2000);
    } catch (err) {
      setGuestError(err instanceof Error ? err.message : 'Could not record guest score');
    } finally {
      setSubmittingGuest(false);
    }
  }, []);

  const handleGoogleSignIn = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    const res = await signInWithGoogle();
    setSigningIn(false);
    if (res.needsStandaloneLink) {
      setNeedsStandaloneLink(true);
    }
    if (res.errorMessage) {
      setAuthError(res.errorMessage);
    }
    if (res.user) {
      setNeedsStandaloneLink(false);
      await claimCurrentGameIfNeeded(res.user, gameRef.current);
    }
  }, [claimCurrentGameIfNeeded]);

  const handleSignOut = useCallback(async () => {
    await signOutUser();
    setBestScore(0);
  }, []);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    dewSound.setEnabled(next);
  };

  const currentMaxTile = game?.maxTile ?? 2;
  const highestPigment = getPigment(currentMaxTile);

  return (
    <div className="atelier-page">
      {/* Subtle watercolor washes in corners */}
      <div className="paper-wash wash-top-left" aria-hidden="true" />
      <div className="paper-wash wash-bottom-right" aria-hidden="true" />

      <div className="atelier-shell">
        <header className="atelier-header">
          <div className="brand-block">
            <div className="brand-mark" aria-hidden="true">
              <Droplets size={22} />
            </div>
            <div>
              <h1 className="brand-title">Dew 2048</h1>
              <p className="brand-subtitle">
                Merge living watercolor pigments · Verified global rankings
              </p>
            </div>
          </div>

          <div className="header-controls">
            <div className={`sync-pill sync-${syncState}`}>
              <span className="sync-dot" />
              <span>
                {syncState === 'starting'
                  ? 'Preparing canvas…'
                  : syncState === 'syncing'
                  ? 'Verifying move'
                  : syncState === 'error'
                  ? 'Reconnecting'
                  : 'Server Verified'}
              </span>
            </div>

            <button
              type="button"
              className="icon-btn"
              onClick={toggleSound}
              aria-label={soundOn ? 'Mute water-drop sounds' : 'Enable water-drop sounds'}
              title={soundOn ? 'Sound on' : 'Sound muted'}
            >
              {soundOn ? <Volume2 size={18} /> : <VolumeX size={18} />}
            </button>

            <button type="button" className="btn-new-canvas" onClick={startNewGame}>
              <RotateCcw size={15} />
              <span>New Canvas</span>
            </button>
          </div>
        </header>

        {errorBanner && (
          <div className="alert-banner" role="alert">
            <span>{errorBanner}</span>
            <button type="button" className="btn-link" onClick={startNewGame}>
              Restart session
            </button>
          </div>
        )}

        <main className="atelier-main">
          {/* Left: Game Stage */}
          <section className="stage-column">
            <div className="metrics-strip">
              <div className="metric-card">
                <span className="metric-label">Score</span>
                <span className="metric-value">{(game?.score ?? 0).toLocaleString()}</span>
              </div>
              <div className={`metric-card ${personalBestFlash ? 'metric-flash' : ''}`}>
                <span className="metric-label">
                  {user ? 'Verified Best' : 'Session Best'}
                </span>
                <span className="metric-value">
                  {Math.max(bestScore, game?.score ?? 0).toLocaleString()}
                </span>
              </div>
              <div className="metric-card metric-pigment">
                <span className="metric-label">Highest Pigment</span>
                <div className="metric-pigment-row">
                  <span
                    className="pigment-swatch"
                    style={{
                      backgroundColor: highestPigment.base,
                      borderColor: highestPigment.edge,
                    }}
                  />
                  <span className="metric-pigment-name">{highestPigment.name}</span>
                </div>
              </div>
            </div>

            <div className="board-stage-wrap">
              <DewBoard
                tiles={game?.tiles ?? []}
                movePacket={movePacket}
                spawnPacket={spawnPacket}
                nudgeDirection={nudgeDirection}
                onSwipe={enqueueMove}
              />

              {/* 2048 Won Celebration Overlay */}
              {showWinModal && (
                <div className="board-overlay win-overlay" role="dialog" aria-label="2048 Reached">
                  <div className="overlay-card">
                    <Sparkles size={28} className="overlay-icon-gold" />
                    <h3>Gilded 2048 Achieved!</h3>
                    <p>
                      You fused pigment all the way to Gold Leaf in {game?.moves ?? 0} verified
                      moves.
                    </p>
                    <div className="overlay-actions">
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => setShowWinModal(false)}
                      >
                        Keep Painting
                      </button>
                      <button type="button" className="btn-secondary" onClick={startNewGame}>
                        New Canvas
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Game Over Overlay */}
              {game?.status === 'over' && (
                <div className="board-overlay" role="dialog" aria-label="Game Over">
                  <div className="overlay-card">
                    <span className="overlay-eyebrow">Canvas Complete</span>
                    <h3>{game.score.toLocaleString()} Points</h3>
                    <p>
                      Reached <strong>{highestPigment.name} ({game.maxTile})</strong> in{' '}
                      {game.moves} verified moves.
                    </p>

                    {user ? (
                      <div className="overlay-saved-note">
                        <CheckCircle2 size={15} />
                        <span>Run verified & synced to your global ranking</span>
                      </div>
                    ) : game.guestDisplayName ? (
                      <div className="overlay-saved-note">
                        <CheckCircle2 size={15} />
                        <span>Recorded on leaderboard as {game.guestDisplayName}</span>
                      </div>
                    ) : (
                      <div className="overlay-signin-box">
                        <p>Record this server-verified run on the global leaderboard:</p>
                        <form
                          className="guest-submit-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleSubmitGuest(guestNameDraft);
                          }}
                        >
                          <input
                            type="text"
                            className="guest-input"
                            value={guestNameDraft}
                            onChange={(e) => setGuestNameDraft(e.target.value)}
                            placeholder="Your name or initials"
                            maxLength={24}
                            disabled={submittingGuest}
                          />
                          <button
                            type="submit"
                            className="btn-guest-save"
                            disabled={submittingGuest || guestNameDraft.trim().length < 2 || game.score <= 0}
                          >
                            <Send size={13} />
                            <span>{submittingGuest ? 'Saving…' : 'Save'}</span>
                          </button>
                        </form>
                        {guestError && <p className="auth-inline-error">{guestError}</p>}

                        <div className="signin-divider">
                          <span>or sign in for a persistent profile</span>
                        </div>

                        <button
                          type="button"
                          className="btn-google btn-google-subtle"
                          onClick={handleGoogleSignIn}
                          disabled={signingIn}
                        >
                          <LogIn size={14} />
                          <span>{signingIn ? 'Signing in…' : 'Sign in with Google'}</span>
                        </button>
                        {needsStandaloneLink && (
                          <a
                            href={getStandaloneSignInUrl()}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-standalone-link"
                          >
                            <ExternalLink size={14} />
                            <span>Open in Browser to Sign In</span>
                          </a>
                        )}
                      </div>
                    )}

                    <div className="overlay-actions">
                      <button type="button" className="btn-primary" onClick={startNewGame}>
                        <RotateCcw size={15} />
                        <span>Play Again</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="controls-hint">
              <span>Drag on the board to pull &amp; fuse pigments, or use arrow keys / WASD.</span>
              <span className="moves-count">{game?.moves ?? 0} moves</span>
            </div>

            {/* Botanical Pigment Palette Progression */}
            <div className="palette-rail" aria-label="Botanical pigment progression">
              {PIGMENT_SCALE.map((p) => {
                const unlocked = currentMaxTile >= p.value;
                return (
                  <div
                    key={p.value}
                    className={`palette-bead ${unlocked ? 'unlocked' : ''}`}
                    title={`${p.value} — ${p.name}`}
                  >
                    <span
                      className="bead-dot"
                      style={{
                        backgroundColor: p.base,
                        borderColor: p.edge,
                        color: p.ink,
                      }}
                    >
                      {p.value >= 1024 ? `${p.value / 1024}k` : p.value}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Right: Live Verified Global Leaderboard */}
          <LeaderboardPanel
            user={user}
            authLoading={authLoading}
            currentScore={game?.score ?? 0}
            currentMoves={game?.moves ?? 0}
            guestDisplayName={game?.guestDisplayName ?? null}
            guestEntryId={game?.guestEntryId ?? null}
            guestNameDraft={guestNameDraft}
            onGuestNameDraftChange={setGuestNameDraft}
            onSubmitGuest={handleSubmitGuest}
            submittingGuest={submittingGuest}
            guestError={guestError}
            onSignIn={handleGoogleSignIn}
            onSignOut={handleSignOut}
            signingIn={signingIn}
            authError={authError}
            needsStandaloneLink={needsStandaloneLink}
          />
        </main>
      </div>
    </div>
  );
}
