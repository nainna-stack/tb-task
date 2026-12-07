import { describe, expect, test } from 'bun:test';

import {
  EMPTY_TODO_DATA,
  getVisibleTodos,
  normalizeGoogle,
  normalizeTodo,
  normalizeTodoData,
  sortTodos,
  type TodoItem,
} from '../src/lib/todo-types';

function todo(partial: Partial<TodoItem> & { id: string }): TodoItem {
  return {
    title: 'Task',
    completed: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  };
}

describe('sortTodos', () => {
  test('orders by explicit order, ascending', () => {
    const sorted = sortTodos([todo({ id: 'b', order: 2 }), todo({ id: 'a', order: 0 }), todo({ id: 'c', order: 1 })]);
    expect(sorted.map((t) => t.id)).toEqual(['a', 'c', 'b']);
  });

  test('does not mutate the input array', () => {
    const input = [todo({ id: 'b', order: 2 }), todo({ id: 'a', order: 0 })];
    sortTodos(input);
    expect(input.map((t) => t.id)).toEqual(['b', 'a']);
  });

  test('falls back to creation time (newest first) when order is missing', () => {
    const sorted = sortTodos([
      todo({ id: 'new', createdAt: '2026-01-02T00:00:00.000Z' }),
      todo({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z' }),
    ]);
    // The fallback is -Date.parse(createdAt), so newer tasks sort first,
    // matching new todos getting the smallest explicit order.
    expect(sorted.map((t) => t.id)).toEqual(['new', 'old']);
  });

  test('explicit order beats the creation-time fallback', () => {
    const sorted = sortTodos([
      todo({ id: 'old-first', createdAt: '2026-01-01T00:00:00.000Z', order: 5 }),
      todo({ id: 'new-second', createdAt: '2026-01-02T00:00:00.000Z', order: 1 }),
    ]);
    expect(sorted.map((t) => t.id)).toEqual(['new-second', 'old-first']);
  });
});

describe('getVisibleTodos', () => {
  test('drops soft-deleted todos and keeps the rest', () => {
    const visible = getVisibleTodos([
      todo({ id: 'a' }),
      todo({ id: 'b', deletedAt: '2026-01-02T00:00:00.000Z' }),
    ]);
    expect(visible.map((t) => t.id)).toEqual(['a']);
  });
});

describe('normalizeTodo', () => {
  test('keeps a valid todo, normalising completed and optional fields', () => {
    expect(
      normalizeTodo({
        id: 'x',
        title: '  Do it  ',
        completed: 'yes',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        order: 3,
        googleTaskId: 'g1',
      }),
    ).toEqual({
      id: 'x',
      title: '  Do it  ',
      completed: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      order: 3,
      googleTaskId: 'g1',
      deletedAt: undefined,
    });
  });

  test('rejects todos missing required fields or with blank titles', () => {
    expect(normalizeTodo({ id: 'x', title: '   ', createdAt: 't', updatedAt: 't' })).toBeNull();
    expect(normalizeTodo({ title: 'ok', createdAt: 't', updatedAt: 't' })).toBeNull();
    expect(normalizeTodo(null)).toBeNull();
    expect(normalizeTodo('nope')).toBeNull();
    expect(normalizeTodo([])).toBeNull();
  });

  test('drops non-finite order values', () => {
    const normalized = normalizeTodo({
      id: 'x',
      title: 'ok',
      createdAt: 't',
      updatedAt: 't',
      order: Number.NaN,
    });
    expect(normalized?.order).toBeUndefined();
  });
});

describe('normalizeGoogle', () => {
  test('keeps a valid connection', () => {
    expect(
      normalizeGoogle({
        clientId: 'cid',
        refreshToken: 'rt',
        connectedAt: '2026-01-01T00:00:00.000Z',
        taskListId: 'list-1',
      }),
    ).toEqual({
      clientId: 'cid',
      refreshToken: 'rt',
      connectedAt: '2026-01-01T00:00:00.000Z',
      accessToken: undefined,
      expiresAt: undefined,
      scope: undefined,
      taskListId: 'list-1',
      lastSyncAt: undefined,
    });
  });

  test('rejects connections missing the refresh token', () => {
    expect(normalizeGoogle({ clientId: 'cid', connectedAt: 't' })).toBeNull();
    expect(normalizeGoogle(null)).toBeNull();
  });
});

describe('normalizeTodoData', () => {
  test('returns empty data for junk input', () => {
    expect(normalizeTodoData(null)).toEqual(EMPTY_TODO_DATA);
    expect(normalizeTodoData('junk')).toEqual(EMPTY_TODO_DATA);
    expect(normalizeTodoData([])).toEqual(EMPTY_TODO_DATA);
  });

  test('drops malformed todos but keeps valid ones', () => {
    const normalized = normalizeTodoData({
      todos: [
        { id: 'good', title: 'Good', createdAt: 't', updatedAt: 't' },
        { id: 'bad', title: '   ', createdAt: 't', updatedAt: 't' },
        'not-an-object',
      ],
      google: null,
    });
    expect(normalized.todos.map((t) => t.id)).toEqual(['good']);
    expect(normalized.google).toBeNull();
  });
});
