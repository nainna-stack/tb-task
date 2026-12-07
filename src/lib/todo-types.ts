export type TodoFilter = 'all' | 'active' | 'completed';

export type TodoItem = {
  id: string;
  title: string;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
  order?: number;
  googleTaskId?: string;
  deletedAt?: string;
  /** Free-form note, synced to Google Tasks `notes`. */
  notes?: string;
  /** Due date as an RFC 3339 timestamp (midnight UTC), synced to Google Tasks `due`. */
  due?: string;
};

/**
 * Fields that can be edited after creation. Omitted fields are left alone;
 * an empty title is ignored, and empty notes/due clear the stored value.
 * `due` must already be a normalized RFC 3339 timestamp (see
 * `parseDueDateInput`) or undefined to clear it.
 */
export type TodoUpdate = {
  title?: string;
  notes?: string;
  due?: string;
};

export type GoogleConnection = {
  clientId: string;
  accessToken?: string;
  refreshToken: string;
  expiresAt?: number;
  scope?: string;
  taskListId?: string;
  connectedAt: string;
  lastSyncAt?: string;
};

export type TodoData = {
  todos: TodoItem[];
  google: GoogleConnection | null;
};

export const EMPTY_TODO_DATA: TodoData = {
  todos: [],
  google: null,
};

export function getVisibleTodos(todos: TodoItem[]) {
  return todos.filter((todo) => !todo.deletedAt);
}

export function filterTodos(todos: TodoItem[], filter: TodoFilter) {
  if (filter === 'active') return todos.filter((todo) => !todo.completed);
  if (filter === 'completed') return todos.filter((todo) => todo.completed);
  return todos;
}

function todoOrder(todo: TodoItem) {
  return todo.order ?? -Date.parse(todo.createdAt);
}

export function sortTodos(todos: TodoItem[]) {
  return [...todos].sort((left, right) => todoOrder(left) - todoOrder(right));
}

const DUE_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})/;

/** Extract the `YYYY-MM-DD` date part of a stored due timestamp, or '' when unset. */
export function dueDateValue(due?: string): string {
  if (!due) {
    return '';
  }

  const match = DUE_DATE_PATTERN.exec(due);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : '';
}

export type ParsedDueDate = { valid: true; due?: string } | { valid: false };

/**
 * Parse a `YYYY-MM-DD` due-date input. Empty input clears the due date;
 * an invalid date (bad shape or impossible day) reports `valid: false`.
 * Valid dates become midnight-UTC RFC 3339 timestamps, matching Google
 * Tasks' `due` format.
 */
export function parseDueDateInput(value: string): ParsedDueDate {
  const trimmed = value.trim();

  if (!trimmed) {
    return { valid: true, due: undefined };
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);

  if (!match) {
    return { valid: false };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return { valid: false };
  }

  return { valid: true, due: `${trimmed}T00:00:00.000Z` };
}

/** Human-readable due date, e.g. "Tue, Dec 8". Null when no due date is set. */
export function formatDueDate(due?: string): string | null {
  const value = dueDateValue(due);

  if (!value) {
    return null;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** True when the due date is before today (UTC). */
export function isDueDateOverdue(due?: string): boolean {
  const value = dueDateValue(due);

  if (!value) {
    return false;
  }

  return value < new Date().toISOString().slice(0, 10);
}
