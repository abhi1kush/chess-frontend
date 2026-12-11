import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch } from 'react-redux';
import {
  fetchRecentGames,
  type ChessComGameSummary,
  type GameOutcome,
} from '../services/chessComApi';
import { loadPgnFromText } from '../services/loadPgnText';
import '../../../styles/components/chessComImporter.css';

const USERNAME_STORAGE_KEY = 'chessFrontend.chessComUsername';

const OUTCOME_LABEL: Record<GameOutcome, string> = { win: 'Win', loss: 'Loss', draw: 'Draw' };

function readSavedUsername(): string {
  try {
    return localStorage.getItem(USERNAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveUsername(username: string) {
  try {
    localStorage.setItem(USERNAME_STORAGE_KEY, username);
  } catch {
    // Storage can be unavailable (private mode); the username just isn't remembered.
  }
}

function formatTimeClass(timeClass: string): string {
  return timeClass ? timeClass.charAt(0).toUpperCase() + timeClass.slice(1) : '';
}

function formatGameDate(endedAtMs: number): string {
  return endedAtMs
    ? new Date(endedAtMs).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : '';
}

function formatRating(rating: number | null): string {
  return rating === null ? '' : ` (${rating})`;
}

type ListState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; games: ChessComGameSummary[] };

const ChessComImporter = () => {
  const dispatch = useDispatch();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [usernameInput, setUsernameInput] = useState(readSavedUsername);
  const [listState, setListState] = useState<ListState>({ status: 'idle' });
  const [loadErrorMessage, setLoadErrorMessage] = useState('');
  const latestRequestNumber = useRef(0);

  const loadGames = useCallback(async (username: string, skipBrowserCache = false) => {
    const requestNumber = latestRequestNumber.current + 1;
    latestRequestNumber.current = requestNumber;
    setLoadErrorMessage('');
    setListState({ status: 'loading' });

    const result = await fetchRecentGames(username, { skipBrowserCache });
    if (requestNumber !== latestRequestNumber.current) return; // a newer request replaced this one

    if (result.ok) {
      saveUsername(username.trim());
      setListState({ status: 'ready', games: result.games });
    } else {
      setListState({ status: 'error', message: result.message });
    }
  }, []);

  const openDialog = () => {
    setIsDialogOpen(true);
    const savedUsername = readSavedUsername();
    setUsernameInput(savedUsername);
    if (savedUsername) void loadGames(savedUsername);
    else setListState({ status: 'idle' });
  };

  const closeDialog = useCallback(() => {
    latestRequestNumber.current += 1; // ignore any answer still on its way
    setIsDialogOpen(false);
  }, []);

  useEffect(() => {
    if (!isDialogOpen) return;
    const handleKeyDown = (keyboardEvent: KeyboardEvent) => {
      if (keyboardEvent.key === 'Escape') closeDialog();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDialogOpen, closeDialog]);

  const handleSubmit = (formEvent: FormEvent<HTMLFormElement>) => {
    formEvent.preventDefault();
    void loadGames(usernameInput);
  };

  // Same path as Upload PGN and Paste PGN.
  const handleGameChosen = (game: ChessComGameSummary) => {
    const parseResult = loadPgnFromText(dispatch, game.pgn);
    if (parseResult.ok) closeDialog();
    else setLoadErrorMessage(parseResult.error);
  };

  const renderGameRow = (game: ChessComGameSummary) => {
    const sideLabel = game.userColor === 'white' ? 'White' : 'Black';
    return (
      <li key={game.url}>
        <button
          type="button"
          className={`chesscom-game-row chesscom-game-row--${game.outcome}`}
          disabled={!game.isLoadable}
          onClick={() => handleGameChosen(game)}
        >
          <span
            className={`chesscom-game-side chesscom-game-side--${game.userColor}`}
            title={`You played ${sideLabel.toLowerCase()}`}
            aria-label={`You played ${sideLabel.toLowerCase()}`}
          />
          <span className="chesscom-game-details">
            <span className="chesscom-game-opponent">
              vs {game.opponentName}
              {formatRating(game.opponentRating)}
            </span>
            <span className="chesscom-game-meta">
              {[
                formatTimeClass(game.timeClass),
                formatGameDate(game.endedAtMs),
                game.userRating !== null ? `You ${game.userRating}` : '',
                game.isLoadable ? '' : 'Variant – can’t be loaded',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </span>
          <span className="chesscom-game-result">{OUTCOME_LABEL[game.outcome]}</span>
        </button>
      </li>
    );
  };

  const isLoading = listState.status === 'loading';

  return (
    <>
      <button
        type="button"
        className="top-icon-button top-icon-button--with-tooltip"
        data-tooltip="Import from chess.com"
        aria-label="Import from chess.com"
        onClick={openDialog}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12 3.75a.75.75 0 0 1 .75.75v8.69l2.47-2.47a.75.75 0 1 1 1.06 1.06l-3.75 3.75a.75.75 0 0 1-1.06 0l-3.75-3.75a.75.75 0 1 1 1.06-1.06l2.47 2.47V4.5a.75.75 0 0 1 .75-.75Zm-6.75 10a.75.75 0 0 1 .75.75v2A1.25 1.25 0 0 0 7.25 17.75h9.5A1.25 1.25 0 0 0 18 16.5v-2a.75.75 0 0 1 1.5 0v2a2.75 2.75 0 0 1-2.75 2.75h-9.5A2.75 2.75 0 0 1 4.5 16.5v-2a.75.75 0 0 1 .75-.75Z"
          />
        </svg>
      </button>

      {isDialogOpen &&
        createPortal(
          <div
            className="fen-overlay-backdrop"
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-chesscom-title"
            onClick={closeDialog}
          >
            <div
              className="fen-overlay-box chesscom-import-box"
              onClick={(clickEvent) => clickEvent.stopPropagation()}
            >
              <h2 id="import-chesscom-title" className="fen-overlay-title">
                Import from chess.com
              </h2>

              <form className="chesscom-username-form" onSubmit={handleSubmit}>
                <input
                  className="chesscom-username-input"
                  type="text"
                  value={usernameInput}
                  placeholder="chess.com username"
                  aria-label="chess.com username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="username"
                  spellCheck={false}
                  autoFocus={!usernameInput}
                  onChange={(changeEvent) => setUsernameInput(changeEvent.target.value)}
                />
                <button
                  type="submit"
                  className="action-button action-button--primary chesscom-username-submit"
                  disabled={isLoading || !usernameInput.trim()}
                >
                  Show games
                </button>
                <button
                  type="button"
                  className="action-button chesscom-refresh-button"
                  aria-label="Refresh games"
                  title="Refresh games"
                  disabled={isLoading || !usernameInput.trim()}
                  onClick={() => void loadGames(usernameInput, true)}
                >
                  ↻
                </button>
              </form>

              <div className="chesscom-list-area" aria-live="polite">
                {listState.status === 'idle' && (
                  <p className="fen-overlay-hint">Enter your chess.com username to see your recent games.</p>
                )}
                {isLoading && <p className="fen-overlay-hint">Loading games…</p>}
                {listState.status === 'error' && (
                  <p className="fen-overlay-error" role="alert">
                    {listState.message}
                  </p>
                )}
                {listState.status === 'ready' && listState.games.length === 0 && (
                  <p className="fen-overlay-hint">No games found for this user yet.</p>
                )}
                {listState.status === 'ready' && listState.games.length > 0 && (
                  <ul className="chesscom-game-list">{listState.games.map(renderGameRow)}</ul>
                )}
              </div>

              {loadErrorMessage && (
                <p className="fen-overlay-error" role="alert">
                  {loadErrorMessage}
                </p>
              )}
              {listState.status === 'ready' && listState.games.length > 0 && (
                <p className="fen-overlay-hint">
                  Tap a game to load it. Just finished one? Refresh, chess.com can take a few seconds to list it.
                </p>
              )}

              <div className="fen-overlay-actions">
                <button type="button" className="action-button" onClick={closeDialog}>
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

export default ChessComImporter;
