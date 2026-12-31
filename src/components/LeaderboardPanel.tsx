import React, { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { Award, CheckCircle2, ExternalLink, LogIn, LogOut, Sparkles } from 'lucide-react';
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
  achievedAt: string;
}

interface LeaderboardPanelProps {
  user: User | null;
  authLoading: boolean;
  currentScore: number;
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

      {/* Player identity / Sign-in bar */}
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
            <p className="player-guest-copy">
              {currentScore > 0
                ? `Sign in with Google to claim this verified ${currentScore.toLocaleString()}-pt run on the global board.`
                : 'Play immediately — sign in with Google anytime to claim your verified high score.'}
            </p>
            <div className="signin-actions">
              <button
                type="button"
                className="btn-google"
                onClick={onSignIn}
                disabled={signingIn}
              >
                <LogIn size={15} />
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
              const isMe = user?.uid === entry.uid;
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
