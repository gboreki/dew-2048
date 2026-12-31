import React, { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  Award,
  CheckCircle2,
  ExternalLink,
  LogIn,
  LogOut,
  Send,
  Sparkles,
} from 'lucide-react';
import {
  db,
  getStandaloneSignInUrl,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import { getPigment } from '../palette';

export interface LeaderboardEntry {
  uid: string;
  displayName: string;
  photoURL?: string;
  score: number;
  maxTile: number;
  moves: number;
  won: boolean;
  gamesPlayed: number;
  isGuest?: boolean;
  achievedAt: string;
}

interface LeaderboardPanelProps {
  user: User | null;
  authLoading: boolean;
  currentScore: number;
  currentMoves: number;
  guestDisplayName: string | null;
  guestEntryId: string | null;
  guestNameDraft: string;
  onGuestNameDraftChange: (value: string) => void;
  onSubmitGuest: (name: string) => Promise<void>;
  submittingGuest: boolean;
  guestError: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  signingIn: boolean;
  authError: string | null;
  needsStandaloneLink: boolean;
}

export const LeaderboardPanel: React.FC<LeaderboardPanelProps> = ({
  user,
  authLoading,
  currentScore,
  currentMoves,
  guestDisplayName,
  guestEntryId,
  guestNameDraft,
  onGuestNameDraftChange,
  onSubmitGuest,
  submittingGuest,
  guestError,
  onSignIn,
  onSignOut,
  signingIn,
  authError,
  needsStandaloneLink,
}) => {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const q = query(
      collection(db, 'leaderboard'),
      orderBy('score', 'desc'),
      limit(20)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: LeaderboardEntry[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            uid: String(data.uid || d.id),
            displayName: String(data.displayName || 'Player'),
            photoURL: typeof data.photoURL === 'string' ? data.photoURL : undefined,
            score: Number(data.score || 0),
            maxTile: Number(data.maxTile || 2),
            moves: Number(data.moves || 0),
            won: Boolean(data.won),
            gamesPlayed: Number(data.gamesPlayed || 1),
            isGuest: Boolean(data.isGuest),
            achievedAt: String(data.achievedAt || ''),
          };
        });
        setEntries(list);
        setLoading(false);
        setErrorMsg(null);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'leaderboard');
        setLoading(false);
        setErrorMsg('Unable to load the global leaderboard right now.');
      }
    );

    return () => unsub();
  }, []);

  const userRankIdx = user ? entries.findIndex((e) => e.uid === user.uid) : -1;
  const userEntry = userRankIdx >= 0 ? entries[userRankIdx] : null;
  const canSubmitGuest = currentScore > 0 && currentMoves >= 2;

  const handleGuestFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitGuest || submittingGuest) return;
    onSubmitGuest(guestNameDraft);
  };

  return (
    <aside className="leaderboard-card" aria-label="Global verified leaderboard">
      <div className="leaderboard-header">
        <div>
          <div className="eyebrow-row">
            <Award size={15} className="eyebrow-icon" />
            <span className="eyebrow">Server-Verified Rankings</span>
          </div>
          <h2 className="leaderboard-heading">Global Leaderboard</h2>
        </div>
        <span className="verified-pill" title="Scores are computed and verified on the game server">
          <CheckCircle2 size={13} />
          Verified
        </span>
      </div>

      {/* Player identity / Guest score recording bar */}
      <div className="player-banner">
        {authLoading ? (
          <div className="player-banner-muted">Checking player session…</div>
        ) : user ? (
          <div className="player-signed-in">
            <div className="player-meta">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Player avatar'}
                  className="player-avatar"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="player-avatar-fallback">
                  {(user.displayName || 'P').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="player-text">
                <div className="player-name">{user.displayName || 'Signed-in Player'}</div>
                <div className="player-sub">
                  {userEntry
                    ? `Rank #${userRankIdx + 1} · Best ${userEntry.score.toLocaleString()}`
                    : 'Your verified runs publish automatically'}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={onSignOut}
              title="Sign out"
            >
              <LogOut size={14} />
              <span>Sign out</span>
            </button>
          </div>
        ) : (
          <div className="player-guest-cta">
            {guestDisplayName ? (
              <div className="guest-recorded-bar">
                <div className="guest-recorded-info">
                  <CheckCircle2 size={15} className="guest-check-icon" />
                  <span>
                    Posted as <strong>{guestDisplayName}</strong> · updates live as you score higher
                  </span>
                </div>
              </div>
            ) : (
              <>
                <p className="player-guest-copy">
                  {canSubmitGuest
                    ? `Record this server-verified ${currentScore.toLocaleString()}-pt run as a guest — no account needed:`
                    : 'Play a couple moves, then enter a nickname to record your verified score as a guest.'}
                </p>
                <form className="guest-submit-form" onSubmit={handleGuestFormSubmit}>
                  <input
                    type="text"
                    className="guest-input"
                    value={guestNameDraft}
                    onChange={(e) => onGuestNameDraftChange(e.target.value)}
                    placeholder="Nickname (2–24 chars)"
                    maxLength={24}
                    aria-label="Guest nickname for leaderboard"
                    disabled={submittingGuest}
                  />
                  <button
                    type="submit"
                    className="btn-guest-save"
                    disabled={!canSubmitGuest || submittingGuest || guestNameDraft.trim().length < 2}
                    title={
                      !canSubmitGuest
                        ? 'Score points first (at least 2 moves)'
                        : 'Save verified guest score'
                    }
                  >
                    <Send size={13} />
                    <span>{submittingGuest ? 'Saving…' : 'Post'}</span>
                  </button>
                </form>
                {guestError && <p className="auth-inline-error">{guestError}</p>}
              </>
            )}

            <div className="signin-divider">
              <span>or keep one persistent profile</span>
            </div>

            <div className="signin-actions">
              <button
                type="button"
                className="btn-google btn-google-subtle"
                onClick={onSignIn}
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
            {authError && <p className="auth-inline-error">{authError}</p>}
          </div>
        )}
      </div>

      {/* Leaderboard entries */}
      <div className="leaderboard-body">
        {loading ? (
          <div className="leaderboard-empty">Gathering botanical records…</div>
        ) : errorMsg ? (
          <div className="leaderboard-empty leaderboard-error">{errorMsg}</div>
        ) : entries.length === 0 ? (
          <div className="leaderboard-empty">
            <Sparkles size={20} className="empty-sparkle" />
            <p>No verified scores yet.</p>
            <span>Be the first to claim the top spot!</span>
          </div>
        ) : (
          <ol className="leaderboard-list">
            {entries.map((entry, idx) => {
              const rank = idx + 1;
              const isMe =
                (user && user.uid === entry.uid) ||
                (!user && Boolean(guestEntryId) && guestEntryId === entry.uid);
              const pigment = getPigment(entry.maxTile);

              return (
                <li
                  key={entry.uid}
                  className={`lb-row ${isMe ? 'lb-row-me' : ''} ${rank <= 3 ? `lb-rank-${rank}` : ''}`}
                >
                  <span className="lb-rank">{rank}</span>
                  <div className="lb-player">
                    {entry.photoURL ? (
                      <img
                        src={entry.photoURL}
                        alt=""
                        className="lb-avatar"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <span
                        className="lb-avatar-monogram"
                        style={{ backgroundColor: pigment.base, color: pigment.ink }}
                      >
                        {entry.displayName.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <div className="lb-name-wrap">
                      <span className="lb-name">
                        {entry.displayName}
                        {isMe && <span className="lb-you-tag">You</span>}
                        {entry.isGuest && <span className="lb-guest-tag">Guest</span>}
                      </span>
                      <span className="lb-detail">
                        {entry.moves} moves{entry.won ? ' · 2048✦' : ''}
                      </span>
                    </div>
                  </div>
                  <div className="lb-right">
                    <span className="lb-score">{entry.score.toLocaleString()}</span>
                    <span
                      className="lb-tile-chip"
                      style={{
                        backgroundColor: pigment.base,
                        color: pigment.ink,
                        borderColor: pigment.edge,
                      }}
                      title={`Highest pigment: ${pigment.name}`}
                    >
                      {entry.maxTile}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </aside>
  );
};
