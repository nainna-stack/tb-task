export type TodoItem = {
  id: string;
  title: string;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
  order?: number;
  googleTaskId?: string;
  deletedAt?: string;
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

function todoOrder(todo: TodoItem) {
  return todo.order ?? -Date.parse(todo.createdAt);
}

export function sortTodos(todos: TodoItem[]) {
  return [...todos].sort((left, right) => todoOrder(left) - todoOrder(right));
}

function readString(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function readNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Validates one stored todo; returns null for anything malformed. Pure. */
export function normalizeTodo(value: unknown): TodoItem | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const todo = value as Partial<TodoItem>;
  const id = readString(todo.id);
  const title = readString(todo.title);
  const createdAt = readString(todo.createdAt);
  const updatedAt = readString(todo.updatedAt);

  if (!id || !title || !createdAt || !updatedAt) {
    return null;
  }

  return {
    id,
    title,
    completed: todo.completed === true,
    createdAt,
    updatedAt,
    order: readNumber(todo.order),
    googleTaskId: readString(todo.googleTaskId),
    deletedAt: readString(todo.deletedAt),
  };
}

/** Validates one stored Google connection; returns null for anything malformed. Pure. */
export function normalizeGoogle(value: unknown): GoogleConnection | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const google = value as Partial<GoogleConnection>;
  const clientId = readString(google.clientId);
  const refreshToken = readString(google.refreshToken);
  const connectedAt = readString(google.connectedAt);

  if (!clientId || !refreshToken || !connectedAt) {
    return null;
  }

  return {
    clientId,
    refreshToken,
    connectedAt,
    accessToken: readString(google.accessToken),
    expiresAt: readNumber(google.expiresAt),
    scope: readString(google.scope),
    taskListId: readString(google.taskListId),
    lastSyncAt: readString(google.lastSyncAt),
  };
}

/** Validates stored data (e.g. from disk); falls back to empty data. Pure. */
export function normalizeTodoData(value: unknown): TodoData {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return EMPTY_TODO_DATA;
  }

  const data = value as Partial<TodoData>;
  const todos = Array.isArray(data.todos)
    ? data.todos.map(normalizeTodo).filter((todo): todo is TodoItem => todo !== null)
    : [];

  return {
    todos,
    google: normalizeGoogle(data.google),
  };
}
