import { describe, expect, mock, test } from 'bun:test';

import type { TodoData } from '../src/lib/todo-types';

// google-tasks imports React Native / Expo modules at the top level, which
// cannot load under plain `bun test`. Stub them before importing it: the
// sync path under test never touches OAuth, crypto or the browser.
mock.module('react-native', () => ({ Platform: { OS: 'ios' } }));
mock.module('expo-crypto', () => ({
  getRandomBytesAsync: async () => new Uint8Array(0),
  digestStringAsync: async () => '',
  CryptoDigestAlgorithm: { SHA256: 'SHA256' },
  CryptoEncoding: { BASE64: 'BASE64' },
}));
mock.module('expo-linking', () => ({ getLinkingURL: () => '' }));
mock.module('expo-web-browser', () => ({ maybeCompleteAuthSession: () => undefined }));

const { syncTodosWithGoogle } = await import('../src/lib/google-tasks');

type FetchCall = { url: string; method: string; body?: string };

function jsonResponse(body: unknown, status = 200) {
  const text = body === null ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => body,
  };
}

function installFetchStub() {
  const calls: FetchCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });

    if (method === 'GET' && url.includes('/lists/list-1/tasks')) {
      return jsonResponse({
        items: [
          { id: 'remote-1', title: 'Synced task', status: 'needsAction', updated: '2026-01-02T00:00:00.000Z' },
          { id: 'remote-2', title: 'From Google', status: 'completed', updated: '2026-01-03T00:00:00.000Z' },
          // Hidden (cleared) completed task: must never come back as a todo.
          { id: 'remote-3', title: 'Cleared task', status: 'completed', hidden: true, updated: '2026-01-03T00:00:00.000Z' },
          { id: 'remote-4', title: 'Deleted task', deleted: true, updated: '2026-01-03T00:00:00.000Z' },
        ],
      });
    }

    if (method === 'POST' && url.includes('/lists/list-1/tasks')) {
      const payload = init?.body ? JSON.parse(String(init.body)) : {};
      return jsonResponse({ id: 'remote-new', title: payload.title, status: payload.status });
    }

    if (method === 'PATCH' && url.includes('/lists/list-1/tasks/')) {
      return jsonResponse({});
    }

    if (method === 'DELETE' && url.includes('/lists/list-1/tasks/')) {
      return jsonResponse(null);
    }

    return jsonResponse({ error: { message: `unexpected request ${method} ${url}` } }, 500);
  }) as typeof fetch;

  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

const NOW = Date.now();

function baseData(): TodoData {
  return {
    google: {
      clientId: 'test-client',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresAt: NOW + 3_600_000,
      connectedAt: '2026-01-01T00:00:00.000Z',
      taskListId: 'list-1',
    },
    todos: [
      {
        id: 'todo-local',
        title: 'Local only',
        completed: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        order: 0,
      },
      {
        id: 'todo-synced',
        title: 'Synced task',
        completed: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        order: 1,
        googleTaskId: 'remote-1',
      },
      {
        id: 'todo-gone',
        title: 'Gone',
        completed: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        order: 2,
        googleTaskId: 'remote-9',
        deletedAt: '2026-01-04T00:00:00.000Z',
      },
    ],
  };
}

describe('syncTodosWithGoogle', () => {
  test('returns data unchanged when Google is not connected', async () => {
    const data: TodoData = { todos: [], google: null };
    expect(await syncTodosWithGoogle(data)).toBe(data);
  });

  test('uploads new todos, deletes removed ones, imports remote ones at the end, skips hidden ones', async () => {
    const fetchStub = installFetchStub();
    try {
      const result = await syncTodosWithGoogle(baseData());
      const byId = new Map(result.todos.map((todo) => [todo.id, todo]));

      // Unsynced local todo was inserted and got its Google id.
      expect(byId.get('todo-local')?.googleTaskId).toBe('remote-new');

      // Soft-deleted local todo was deleted remotely and dropped.
      expect(byId.has('todo-gone')).toBe(false);
      expect(
        fetchStub.calls.some((call) => call.method === 'DELETE' && call.url.includes('remote-9')),
      ).toBe(true);

      // Remote-only task was imported, completed, and appended after the
      // highest local order instead of interleaving via the sort fallback.
      const imported = byId.get('google-remote-2');
      expect(imported?.title).toBe('From Google');
      expect(imported?.completed).toBe(true);
      expect(imported?.order).toBeGreaterThan(1);

      // Hidden (cleared) and deleted remote tasks never reappear.
      expect(byId.has('google-remote-3')).toBe(false);
      expect(byId.has('google-remote-4')).toBe(false);

      // Already-synced task was not patched: title/status already matched.
      expect(fetchStub.calls.some((call) => call.method === 'PATCH')).toBe(false);

      // Hidden tasks are requested so they can be filtered out
      // client-side (see the `!task.hidden` filter in listGoogleTasks):
      // cleared completed tasks must not reappear as normal todos.
      const listCall = fetchStub.calls.find((call) => call.method === 'GET');
      expect(listCall?.url.includes('showHidden=true')).toBe(true);

      expect(result.todos.map((todo) => todo.id)).toEqual(['todo-local', 'todo-synced', 'google-remote-2']);
      expect(result.google?.taskListId).toBe('list-1');
      expect(result.google?.lastSyncAt).toBeDefined();
    } finally {
      fetchStub.restore();
    }
  });
});
