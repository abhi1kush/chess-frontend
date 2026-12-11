import { describe, expect, it, vi } from 'vitest';
import {
  fetchRecentGames,
  isValidChessComUsername,
  outcomeForPlayer,
  summarizeArchiveGame,
} from './chessComApi';

const standardGame = {
  url: 'https://www.chess.com/game/live/101',
  pgn: '[White "Hikaru"]\n[Black "Rival"]\n\n1. e4 e5 *',
  time_class: 'blitz',
  rules: 'chess',
  end_time: 1_700_000_100,
  white: { username: 'Hikaru', rating: 3500, result: 'win' },
  black: { username: 'Rival', rating: 3300, result: 'resigned' },
};

function archiveGame(gameId: number, endTime: number, overrides = {}) {
  return {
    ...standardGame,
    url: `https://www.chess.com/game/live/${gameId}`,
    end_time: endTime,
    ...overrides,
  };
}

/** A fake chess.com keyed by URL suffix. */
function fakeChessCom(routes: Record<string, { status?: number; body?: unknown } | 'network-error'>) {
  return vi.fn(async (url: string) => {
    const routeKey = Object.keys(routes).find((suffix) => url.endsWith(suffix));
    if (!routeKey) throw new Error(`unexpected url ${url}`);
    const route = routes[routeKey];
    if (route === 'network-error') throw new TypeError('Failed to fetch');
    const status = route.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => route.body };
  });
}

const archivesFor = (...months: string[]) => ({
  archives: months.map((month) => `https://api.chess.com/pub/player/hikaru/games/${month}`),
});

describe('outcomeForPlayer', () => {
  it('maps chess.com result codes to win / loss / draw for one side', () => {
    expect(outcomeForPlayer('win')).toBe('win');
    for (const lossCode of ['checkmated', 'resigned', 'timeout', 'abandoned', 'lose']) {
      expect(outcomeForPlayer(lossCode)).toBe('loss');
    }
    for (const drawCode of ['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']) {
      expect(outcomeForPlayer(drawCode)).toBe('draw');
    }
  });
});

describe('summarizeArchiveGame', () => {
  it('describes a win as white', () => {
    expect(summarizeArchiveGame(standardGame, 'hikaru')).toMatchObject({
      userColor: 'white',
      userRating: 3500,
      opponentName: 'Rival',
      opponentRating: 3300,
      outcome: 'win',
      timeClass: 'blitz',
      endedAtMs: 1_700_000_100_000,
      isLoadable: true,
    });
  });

  it('describes a loss as black, matching the username case-insensitively', () => {
    const summary = summarizeArchiveGame(standardGame, 'RIVAL');
    expect(summary).toMatchObject({ userColor: 'black', opponentName: 'Hikaru', outcome: 'loss' });
  });

  it('describes a draw from either side', () => {
    const drawnGame = {
      ...standardGame,
      white: { username: 'Hikaru', rating: 3500, result: 'repetition' },
      black: { username: 'Rival', rating: 3300, result: 'repetition' },
    };
    expect(summarizeArchiveGame(drawnGame, 'Hikaru')?.outcome).toBe('draw');
    expect(summarizeArchiveGame(drawnGame, 'Rival')?.outcome).toBe('draw');
  });

  it('marks variants and games without a PGN as not loadable', () => {
    expect(summarizeArchiveGame({ ...standardGame, rules: 'chess960' }, 'Hikaru')?.isLoadable).toBe(false);
    expect(summarizeArchiveGame({ ...standardGame, rules: 'crazyhouse' }, 'Hikaru')?.isLoadable).toBe(false);
    expect(summarizeArchiveGame({ ...standardGame, pgn: undefined }, 'Hikaru')?.isLoadable).toBe(false);
  });

  it('ignores a game the user did not play in', () => {
    expect(summarizeArchiveGame(standardGame, 'someone-else')).toBeNull();
  });
});

describe('isValidChessComUsername', () => {
  it('accepts letters, digits, underscore and hyphen only', () => {
    expect(isValidChessComUsername('Hikaru')).toBe(true);
    expect(isValidChessComUsername('a_b-9')).toBe(true);
    expect(isValidChessComUsername('')).toBe(false);
    expect(isValidChessComUsername('bad name')).toBe(false);
    expect(isValidChessComUsername('../etc')).toBe(false);
  });
});

describe('fetchRecentGames', () => {
  it('lists the newest games first, from the latest month', async () => {
    const fetchFn = fakeChessCom({
      '/games/archives': { body: archivesFor('2026/11', '2026/12') },
      '/games/2026/12': {
        body: { games: [archiveGame(1, 100), archiveGame(3, 300), archiveGame(2, 200)] },
      },
    });
    const result = await fetchRecentGames(' Hikaru ', { fetchFn, limit: 20 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.games.map((game) => game.url.split('/').pop())).toEqual(['3', '2', '1']);
    }
    // 3 games are fewer than the limit, so the previous month is consulted too
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('asks for the lower-cased username and stops after enough games', async () => {
    const fetchFn = fakeChessCom({
      '/games/archives': { body: archivesFor('2026/11', '2026/12') },
      '/games/2026/12': {
        body: { games: [1, 2, 3, 4].map((gameId) => archiveGame(gameId, gameId * 100)) },
      },
    });
    const result = await fetchRecentGames('HiKaRu', { fetchFn, limit: 3 });
    expect(fetchFn.mock.calls[0][0]).toBe('https://api.chess.com/pub/player/hikaru/games/archives');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result.ok && result.games.map((game) => game.endedAtMs)).toEqual([400_000, 300_000, 200_000]);
  });

  it('continues into the previous month when the latest month has few games', async () => {
    const fetchFn = fakeChessCom({
      '/games/archives': { body: archivesFor('2026/10', '2026/11', '2026/12') },
      '/games/2026/12': { body: { games: [archiveGame(5, 500)] } },
      '/games/2026/11': { body: { games: [archiveGame(4, 400), archiveGame(3, 300)] } },
    });
    const result = await fetchRecentGames('hikaru', { fetchFn, limit: 20 });
    expect(result.ok && result.games.map((game) => game.url.split('/').pop())).toEqual(['5', '4', '3']);
    expect(fetchFn).toHaveBeenCalledTimes(3); // archives + two months, never the third
  });

  it('keeps the games it has when the older month fails', async () => {
    const fetchFn = fakeChessCom({
      '/games/archives': { body: archivesFor('2026/11', '2026/12') },
      '/games/2026/12': { body: { games: [archiveGame(5, 500)] } },
      '/games/2026/11': 'network-error',
    });
    const result = await fetchRecentGames('hikaru', { fetchFn, limit: 20 });
    expect(result.ok && result.games).toHaveLength(1);
  });

  it('reports an unknown user', async () => {
    const fetchFn = fakeChessCom({ '/games/archives': { status: 404 } });
    const result = await fetchRecentGames('nobody', { fetchFn });
    expect(result).toMatchObject({ ok: false, reason: 'user-not-found' });
    if (!result.ok) expect(result.message).toContain('nobody');
  });

  it('reports a user with no games as an empty list', async () => {
    const fetchFn = fakeChessCom({ '/games/archives': { body: { archives: [] } } });
    expect(await fetchRecentGames('newbie', { fetchFn })).toEqual({ ok: true, games: [] });
  });

  it('reports network errors, server errors and rate limits in friendly words', async () => {
    const offline = await fetchRecentGames('hikaru', { fetchFn: fakeChessCom({ '/games/archives': 'network-error' }) });
    expect(offline).toMatchObject({ ok: false, reason: 'network' });
    const serverError = await fetchRecentGames('hikaru', { fetchFn: fakeChessCom({ '/games/archives': { status: 500 } }) });
    expect(serverError).toMatchObject({ ok: false, reason: 'network' });
    const limited = await fetchRecentGames('hikaru', { fetchFn: fakeChessCom({ '/games/archives': { status: 429 } }) });
    expect(limited).toMatchObject({ ok: false, reason: 'busy' });
  });

  it('uses plain GET requests with no extra headers (no CORS preflight), and a fresh query only on refresh', async () => {
    const fetchFn = vi.fn(async (...requestArguments: [string]) => {
      void requestArguments;
      return { ok: true, status: 200, json: async () => ({ archives: [] }) };
    });
    await fetchRecentGames('hikaru', { fetchFn });
    expect(fetchFn.mock.calls[0]).toEqual(['https://api.chess.com/pub/player/hikaru/games/archives']);
    await fetchRecentGames('hikaru', { fetchFn, skipBrowserCache: true });
    expect(fetchFn.mock.calls[1]).toHaveLength(1);
    expect(fetchFn.mock.calls[1][0]).toMatch(/\/games\/archives\?fresh=\d+$/);
  });

  it('rejects a malformed username without calling the network', async () => {
    const fetchFn = fakeChessCom({});
    const result = await fetchRecentGames('not a name!', { fetchFn });
    expect(result).toMatchObject({ ok: false, reason: 'invalid-username' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('keeps variant games in the list, flagged as not loadable', async () => {
    const fetchFn = fakeChessCom({
      '/games/archives': { body: archivesFor('2026/12') },
      '/games/2026/12': { body: { games: [archiveGame(1, 100), archiveGame(2, 200, { rules: 'chess960' })] } },
    });
    const result = await fetchRecentGames('hikaru', { fetchFn });
    expect(result.ok && result.games.map((game) => game.isLoadable)).toEqual([false, true]);
  });
});
