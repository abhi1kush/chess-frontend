// Reads a player's recent games from chess.com's public API.
// https://www.chess.com/news/view/published-data-api

const CHESS_COM_API_BASE = 'https://api.chess.com/pub/player';
const RECENT_GAMES_LIMIT = 20;
const MAX_MONTHS_TO_READ = 2;

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,50}$/;

export type GameOutcome = 'win' | 'loss' | 'draw';

export interface ChessComGameSummary {
  url: string;
  pgn: string;
  userColor: 'white' | 'black';
  userRating: number | null;
  opponentName: string;
  opponentRating: number | null;
  outcome: GameOutcome;
  timeClass: string;
  endedAtMs: number;
  /** False for variants (Chess960, Crazyhouse, ...) and games without a PGN. */
  isLoadable: boolean;
}

export type RecentGamesResult =
  | { ok: true; games: ChessComGameSummary[] }
  | { ok: false; reason: 'invalid-username' | 'user-not-found' | 'busy' | 'network'; message: string };

interface ArchivePlayer {
  username?: string;
  rating?: number;
  result?: string;
}

interface ArchiveGame {
  url?: string;
  pgn?: string;
  time_class?: string;
  rules?: string;
  end_time?: number;
  white?: ArchivePlayer;
  black?: ArchivePlayer;
}

const DRAW_RESULTS = new Set([
  'agreed',
  'repetition',
  'stalemate',
  'insufficient',
  '50move',
  'timevsinsufficient',
]);

export function isValidChessComUsername(username: string): boolean {
  return USERNAME_PATTERN.test(username);
}

/** chess.com reports each side's result ("win", "checkmated", "agreed", ...). */
export function outcomeForPlayer(ownResult: string | undefined): GameOutcome {
  if (ownResult === 'win') return 'win';
  if (ownResult && DRAW_RESULTS.has(ownResult)) return 'draw';
  return 'loss';
}

/** Turns one archive entry into a row for the list, from the point of view of `username`. */
export function summarizeArchiveGame(archiveGame: ArchiveGame, username: string): ChessComGameSummary | null {
  const whiteName = archiveGame.white?.username ?? '';
  const blackName = archiveGame.black?.username ?? '';
  const lowerUsername = username.toLowerCase();

  let userColor: 'white' | 'black';
  if (whiteName.toLowerCase() === lowerUsername) userColor = 'white';
  else if (blackName.toLowerCase() === lowerUsername) userColor = 'black';
  else return null;

  const userSide = userColor === 'white' ? archiveGame.white : archiveGame.black;
  const opponentSide = userColor === 'white' ? archiveGame.black : archiveGame.white;
  const isStandardChess = archiveGame.rules === 'chess';

  return {
    url: archiveGame.url ?? '',
    pgn: archiveGame.pgn ?? '',
    userColor,
    userRating: userSide?.rating ?? null,
    opponentName: opponentSide?.username ?? 'Unknown',
    opponentRating: opponentSide?.rating ?? null,
    outcome: outcomeForPlayer(userSide?.result),
    timeClass: archiveGame.time_class ?? '',
    endedAtMs: (archiveGame.end_time ?? 0) * 1000,
    isLoadable: isStandardChess && Boolean(archiveGame.pgn),
  };
}

type FetchLike = (url: string) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

export interface FetchRecentGamesOptions {
  fetchFn?: FetchLike;
  limit?: number;
  /**
   * chess.com lets browsers cache answers for a minute. A refresh adds a throw-away query
   * value so the answer is fetched again. (Not `cache: 'no-store'`: that adds request
   * headers chess.com's CORS rules don't allow.)
   */
  skipBrowserCache?: boolean;
}

async function fetchJson(fetchFn: FetchLike, url: string) {
  const response = await fetchFn(url);
  if (response.status === 404) return { status: 404 as const };
  if (response.status === 429) return { status: 429 as const };
  if (!response.ok) throw new Error(`chess.com answered ${response.status}`);
  return { status: 200 as const, body: await response.json() };
}

const NETWORK_FAILURE: RecentGamesResult = {
  ok: false,
  reason: 'network',
  message: "Couldn't reach chess.com. Check your connection and try again.",
};
const BUSY_FAILURE: RecentGamesResult = {
  ok: false,
  reason: 'busy',
  message: 'chess.com is busy right now. Try again in a moment.',
};

/**
 * The newest games of a player, newest first. Reads the latest month of the player's
 * archive, and the month before it when the latest one has fewer than `limit` games.
 */
export async function fetchRecentGames(
  username: string,
  options: FetchRecentGamesOptions = {},
): Promise<RecentGamesResult> {
  const { fetchFn: rawFetchFn = (url: string) => fetch(url), limit = RECENT_GAMES_LIMIT, skipBrowserCache = false } = options;
  const freshnessSuffix = skipBrowserCache ? `?fresh=${Date.now()}` : '';
  const fetchFn: FetchLike = (url) => rawFetchFn(url + freshnessSuffix);
  const trimmedUsername = username.trim();
  if (!isValidChessComUsername(trimmedUsername)) {
    return { ok: false, reason: 'invalid-username', message: 'Enter a valid chess.com username.' };
  }
  const playerUrl = `${CHESS_COM_API_BASE}/${encodeURIComponent(trimmedUsername.toLowerCase())}`;

  try {
    const archives = await fetchJson(fetchFn, `${playerUrl}/games/archives`);
    if (archives.status === 404) {
      return {
        ok: false,
        reason: 'user-not-found',
        message: `No chess.com user named "${trimmedUsername}".`,
      };
    }
    if (archives.status === 429) return BUSY_FAILURE;

    const monthUrls = ((archives.body as { archives?: string[] }).archives ?? []).slice(-MAX_MONTHS_TO_READ);
    const games: ChessComGameSummary[] = [];

    // Newest month first; stop as soon as there are enough games.
    for (let monthIndex = monthUrls.length - 1; monthIndex >= 0 && games.length < limit; monthIndex -= 1) {
      let month;
      try {
        month = await fetchJson(fetchFn, monthUrls[monthIndex]);
      } catch (error) {
        if (games.length > 0) break; // already have games from a newer month
        throw error;
      }
      if (month.status === 429) return BUSY_FAILURE;
      if (month.status !== 200) continue;
      const monthGames = ((month.body as { games?: ArchiveGame[] }).games ?? [])
        .map((archiveGame) => summarizeArchiveGame(archiveGame, trimmedUsername))
        .filter((summary): summary is ChessComGameSummary => summary !== null)
        .sort((first, second) => second.endedAtMs - first.endedAtMs);
      games.push(...monthGames);
    }

    return { ok: true, games: games.slice(0, limit) };
  } catch {
    return NETWORK_FAILURE;
  }
}
