import { Platform } from 'react-native';

import { EMPTY_TODO_DATA, type GoogleConnection, type TodoData, type TodoItem } from './todo-types';

/**
 * Token storage split.
 *
 * Google OAuth tokens (`refreshToken`, `accessToken`) are secrets and must
 * never be written to the plain-JSON todo store (`tb-todo-store.json` on
 * native, `localStorage` on web), where anyone with file access — or any
 * script running on the page — could read them. On native they live in
 * `expo-secure-store` instead (iOS Keychain / Android Keystore-encrypted
 * SharedPreferences); the JSON file keeps only todos plus the non-secret
 * Google connection metadata (`clientId`, `connectedAt`, `expiresAt`, ...).
 *
 * Web has no equivalent: the installed `expo-secure-store` ships an empty
 * web implementation (`isAvailableAsync()` resolves `false`, every call
 * throws), and any JavaScript-readable store on web is exposed to XSS, so
 * there is no safer client-side place to put a long-lived refresh token
 * without a backend. Google connect is already native-only
 * (`connectGoogleTasks` throws on web), so on web tokens are simply never
 * persisted: saves write todos with `google: null`, and loads strip any
 * tokens left in `localStorage` by older versions. Web todos keep working;
 * only the (already native-only) Google connection is affected.
 *
 * One-time migration (native): if the JSON file still contains tokens
 * written by an older version, the first load moves them into SecureStore
 * and rewrites the file without them. SecureStore wins over the file if
 * both hold a refresh token, so a stale file (e.g. restored from backup)
 * can never clobber a newer, possibly rotated, token.
 */

const STORE_FILE = 'tb-todo-store.json';
const STORE_KEY = 'tb-todo:store:v1';

// Keys may only contain alphanumerics, `.`, `-` and `_`.
const REFRESH_TOKEN_KEY = 'tb-todo.google.refresh-token';
const ACCESS_TOKEN_KEY = 'tb-todo.google.access-token';

type WebStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** Non-secret Google connection metadata — the only Google data stored as JSON. */
type StoredGoogleConnection = Omit<GoogleConnection, 'accessToken' | 'refreshToken'>;

type StoredTodoData = {
  todos: TodoItem[];
  google: StoredGoogleConnection | null;
};

type StoredTokens = {
  refreshToken?: string;
  accessToken?: string;
};

const EMPTY_STORED_TODO_DATA: StoredTodoData = {
  todos: [],
  google: null,
};

function readString(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function readNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeTodo(value: unknown): TodoItem | null {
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

function normalizeStoredGoogle(value: unknown): StoredGoogleConnection | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const google = value as Partial<StoredGoogleConnection>;
  const clientId = readString(google.clientId);
  const connectedAt = readString(google.connectedAt);

  if (!clientId || !connectedAt) {
    return null;
  }

  return {
    clientId,
    connectedAt,
    expiresAt: readNumber(google.expiresAt),
    scope: readString(google.scope),
    taskListId: readString(google.taskListId),
    lastSyncAt: readString(google.lastSyncAt),
  };
}

function normalizeStoredTodoData(value: unknown): StoredTodoData {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return EMPTY_STORED_TODO_DATA;
  }

  const data = value as Partial<StoredTodoData>;
  const todos = Array.isArray(data.todos)
    ? data.todos.map(normalizeTodo).filter((todo): todo is TodoItem => todo !== null)
    : [];

  return {
    todos,
    google: normalizeStoredGoogle(data.google),
  };
}

/** Tokens left in the JSON store by an older version, if any. */
function readLegacyTokens(value: unknown): StoredTokens | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const google = (value as { google?: unknown }).google;

  if (typeof google !== 'object' || google === null || Array.isArray(google)) {
    return null;
  }

  const tokens = google as Partial<GoogleConnection>;
  const refreshToken = readString(tokens.refreshToken);
  const accessToken = readString(tokens.accessToken);

  if (!refreshToken && !accessToken) {
    return null;
  }

  return { refreshToken, accessToken };
}

function parseStoredTodoData(stored: string): { data: StoredTodoData; legacyTokens: StoredTokens | null } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(stored);
  } catch {
    return { data: EMPTY_STORED_TODO_DATA, legacyTokens: null };
  }

  return { data: normalizeStoredTodoData(parsed), legacyTokens: readLegacyTokens(parsed) };
}

/** The Google connection metadata without its tokens — what the JSON store may hold. */
function stripGoogleTokens(google: GoogleConnection): StoredGoogleConnection {
  return {
    clientId: google.clientId,
    connectedAt: google.connectedAt,
    expiresAt: google.expiresAt,
    scope: google.scope,
    taskListId: google.taskListId,
    lastSyncAt: google.lastSyncAt,
  };
}

function toStoredTodoData(data: TodoData): StoredTodoData {
  return {
    todos: data.todos,
    google: data.google ? stripGoogleTokens(data.google) : null,
  };
}

function getWebStorage() {
  return (globalThis as typeof globalThis & { localStorage?: WebStorage }).localStorage;
}

async function readNativeStore() {
  const { File, Paths } = await import('expo-file-system');
  const store = new File(Paths.document, STORE_FILE);

  if (!store.exists) {
    return null;
  }

  return store.text();
}

async function writeNativeStore(content: string) {
  const { File, Paths } = await import('expo-file-system');
  const store = new File(Paths.document, STORE_FILE);
  store.create({ intermediates: true, overwrite: true });
  store.write(content);
}

async function getSecureStore() {
  const SecureStore = await import('expo-secure-store');

  if (!(await SecureStore.isAvailableAsync())) {
    throw new Error('Secure storage is not available on this device.');
  }

  return SecureStore;
}

async function readSecureTokens(): Promise<{ refreshToken: string; accessToken?: string } | null> {
  const SecureStore = await getSecureStore();
  const refreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);

  if (!refreshToken) {
    return null;
  }

  const accessToken = await SecureStore.getItemAsync(ACCESS_TOKEN_KEY);

  return { refreshToken, accessToken: accessToken ?? undefined };
}

async function writeSecureTokens(tokens: StoredTokens) {
  if (!tokens.refreshToken) {
    return;
  }

  const SecureStore = await getSecureStore();
  await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, tokens.refreshToken);

  if (tokens.accessToken) {
    await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, tokens.accessToken);
  } else {
    await SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY).catch(() => undefined);
  }
}

/** Best-effort: disconnecting must not fail because the keychain is unreachable. */
async function deleteSecureTokens() {
  try {
    const SecureStore = await getSecureStore();
    await Promise.all([
      SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY).catch(() => undefined),
      SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY).catch(() => undefined),
    ]);
  } catch {
    // Nothing could have been stored if SecureStore is unavailable, and a
    // failed delete leaves only orphaned entries that are never read back
    // once the JSON store says the account is disconnected.
  }
}

async function migrateLegacyTokens(
  SecureStore: typeof import('expo-secure-store'),
  legacyTokens: StoredTokens,
) {
  const existingRefreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);

  // Only migrate when SecureStore holds no refresh token yet. A stale JSON
  // file (e.g. restored from a backup) must never overwrite the token
  // already in SecureStore, which may be a newer rotated one.
  if (!existingRefreshToken && legacyTokens.refreshToken) {
    await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, legacyTokens.refreshToken);

    if (legacyTokens.accessToken) {
      await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, legacyTokens.accessToken);
    }
  }
}

async function loadNativeTodoData(): Promise<TodoData> {
  const stored = await readNativeStore();

  if (!stored) {
    return EMPTY_TODO_DATA;
  }

  const { data, legacyTokens } = parseStoredTodoData(stored);

  if (legacyTokens) {
    // One-time migration: move tokens out of the plaintext JSON file into
    // SecureStore, then rewrite the file without them. The SecureStore
    // write must succeed first — if it throws, the load fails loudly and
    // the tokens stay in the file instead of being silently lost.
    const SecureStore = await getSecureStore();
    await migrateLegacyTokens(SecureStore, legacyTokens);
    await writeNativeStore(JSON.stringify(data));
  }

  if (!data.google) {
    return { todos: data.todos, google: null };
  }

  const secureTokens = await readSecureTokens();

  if (!secureTokens) {
    // Metadata without a refresh token cannot sync, so the connection is
    // treated as disconnected rather than rebuilt without its secret.
    return { todos: data.todos, google: null };
  }

  return {
    todos: data.todos,
    google: { ...data.google, ...secureTokens },
  };
}

async function saveNativeTodoData(data: TodoData) {
  // Write the token-free JSON first so the todos are safe even if the
  // SecureStore write below fails; a stale token self-heals on the next
  // sync via the refresh-token flow.
  await writeNativeStore(JSON.stringify(toStoredTodoData(data)));

  if (data.google) {
    await writeSecureTokens(data.google);
  } else {
    await deleteSecureTokens();
  }
}

async function loadWebTodoData(): Promise<TodoData> {
  const stored = getWebStorage()?.getItem(STORE_KEY) ?? null;

  if (!stored) {
    return EMPTY_TODO_DATA;
  }

  const { data, legacyTokens } = parseStoredTodoData(stored);

  if (legacyTokens) {
    // Drop tokens left in localStorage by older versions; they cannot be
    // moved anywhere safer on web (see the note at the top of this file).
    getWebStorage()?.setItem(STORE_KEY, JSON.stringify({ todos: data.todos, google: null }));
  }

  // Web never has tokens to combine with the metadata, and a connection
  // without its refresh token cannot sync, so it reads as disconnected.
  return { todos: data.todos, google: null };
}

function saveWebTodoData(data: TodoData) {
  // Tokens are never written to localStorage on web.
  getWebStorage()?.setItem(STORE_KEY, JSON.stringify({ todos: data.todos, google: null }));
}

export async function loadTodoData(): Promise<TodoData> {
  if (Platform.OS === 'web') {
    return loadWebTodoData();
  }

  return loadNativeTodoData();
}

export async function saveTodoData(data: TodoData): Promise<void> {
  if (Platform.OS === 'web') {
    saveWebTodoData(data);
    return;
  }

  await saveNativeTodoData(data);
}
