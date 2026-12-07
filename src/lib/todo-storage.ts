import { Platform } from 'react-native';
import type { File as ExpoFileSystemFile } from 'expo-file-system';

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
 *
 * Crash safety: native saves write the new content to a temp file and
 * rename it over the store, so a crash mid-write leaves the previous store
 * intact instead of torn. Before replacing the store, the last known-good
 * store is copied to a `.bak` file (web: a `.bak` localStorage key), so a
 * damaged primary can be recovered on the next load. The backup always
 * holds the token-free normalized form — never a raw copy — so legacy
 * tokens can never linger in it, and a primary that no longer parses is
 * never backed up, so damaged data can never clobber the last good backup.
 * When both the primary and the backup are damaged, loading throws a
 * `TodoStoreCorruptError` instead of silently resetting to empty: the
 * files are left untouched on disk and the app surfaces the error (the
 * startup effect in `use-todos` reports load failures as a sync error)
 * instead of wiping the user's tasks and Google connection.
 */

const STORE_FILE = 'tb-todo-store.json';
const STORE_TMP_FILE = 'tb-todo-store.json.tmp';
const STORE_BACKUP_FILE = 'tb-todo-store.json.bak';
const STORE_KEY = 'tb-todo:store:v1';
const STORE_BACKUP_KEY = 'tb-todo:store:v1.bak';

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
    notes: readString(todo.notes),
    due: readString(todo.due),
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

/**
 * Thrown when the saved store can no longer be read — damaged JSON or a
 * top-level value that is not a todo object. Deliberately loud: callers
 * must surface this (and leave the files untouched) instead of silently
 * resetting to empty, which would wipe the user's tasks and connection.
 */
export class TodoStoreCorruptError extends Error {
  constructor() {
    super(
      'Local tasks could not be read because the saved data is damaged. ' +
        'Nothing was deleted — the saved file was left untouched.',
    );
    this.name = 'TodoStoreCorruptError';
  }
}

function parseStoredTodoData(stored: string): { data: StoredTodoData; legacyTokens: StoredTokens | null } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new TodoStoreCorruptError();
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TodoStoreCorruptError();
  }

  return { data: normalizeStoredTodoData(parsed), legacyTokens: readLegacyTokens(parsed) };
}

/**
 * Parse the primary store, falling back to the backup from the last good
 * save when the primary is damaged. Throws `TodoStoreCorruptError` when
 * the backup is missing or damaged too.
 */
async function parseStoredTodoDataWithBackup(
  primary: string,
  readBackup: () => Promise<string | null>,
) {
  try {
    return parseStoredTodoData(primary);
  } catch (error) {
    if (!(error instanceof TodoStoreCorruptError)) {
      throw error;
    }

    const backup = await readBackup();

    if (!backup) {
      throw error;
    }

    return parseStoredTodoData(backup);
  }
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

async function readNativeFile(name: string) {
  const { File, Paths } = await import('expo-file-system');
  const file = new File(Paths.document, name);

  if (!file.exists) {
    return null;
  }

  return file.text();
}

async function readNativeStore() {
  return readNativeFile(STORE_FILE);
}

async function readNativeBackup() {
  return readNativeFile(STORE_BACKUP_FILE);
}

/**
 * Write `content` to `target` atomically: the content goes to a temp file
 * first and is then renamed over the target (SDK 57 `File.move` with
 * `overwrite`), so a crash mid-write leaves the previous file intact
 * instead of torn. On a temp-write failure the temp file is removed and
 * the target is untouched.
 */
async function writeAtomically(target: ExpoFileSystemFile, content: string) {
  const { File, Paths } = await import('expo-file-system');
  const temp = new File(Paths.document, STORE_TMP_FILE);
  temp.create({ intermediates: true, overwrite: true });

  try {
    temp.write(content);
  } catch (error) {
    if (temp.exists) {
      temp.delete();
    }

    throw error;
  }

  await temp.move(target, { overwrite: true });
}

async function writeNativeStore(content: string) {
  const { File, Paths } = await import('expo-file-system');
  const store = new File(Paths.document, STORE_FILE);
  const backup = new File(Paths.document, STORE_BACKUP_FILE);

  // Back up the last known-good store before replacing it. The backup holds
  // the token-free normalized form, never a raw copy, so legacy tokens left
  // by an older version can never linger in the backup file — and a primary
  // that no longer parses is not backed up, so damaged data can never
  // clobber the last good backup.
  if (store.exists) {
    try {
      const current = await store.text();
      const { data: currentData } = parseStoredTodoData(current);
      await writeAtomically(backup, JSON.stringify(currentData));
    } catch {
      // Best-effort: a missing/unreadable/damaged primary, or a failed
      // backup write, must not block the save — the atomic rename below is
      // what protects against torn writes.
    }
  }

  await writeAtomically(store, content);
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

  // A damaged primary falls back to the backup from the last good save;
  // when both are damaged this throws TodoStoreCorruptError instead of
  // silently resetting to empty.
  const { data, legacyTokens } = await parseStoredTodoDataWithBackup(stored, readNativeBackup);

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

  // A damaged primary falls back to the backup from the last good save;
  // when both are damaged this throws TodoStoreCorruptError instead of
  // silently resetting to empty.
  const { data, legacyTokens } = await parseStoredTodoDataWithBackup(
    stored,
    async () => getWebStorage()?.getItem(STORE_BACKUP_KEY) ?? null,
  );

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
  const storage = getWebStorage();

  // Keep a backup of the last good save so a damaged primary can be
  // recovered. The backup is stored token-free, like the primary, and a
  // previous value that no longer parses is never backed up, so damaged
  // data can never clobber the last good backup. (localStorage writes are
  // already single synchronous calls, so torn writes are not the concern
  // here — the backup guards against a damaged primary instead.)
  const previous = storage?.getItem(STORE_KEY) ?? null;

  if (previous) {
    try {
      const { data: previousData } = parseStoredTodoData(previous);
      storage?.setItem(
        STORE_BACKUP_KEY,
        JSON.stringify({ todos: previousData.todos, google: null }),
      );
    } catch {
      // Best-effort backup: a damaged previous value must not block the save.
    }
  }

  // Tokens are never written to localStorage on web.
  storage?.setItem(STORE_KEY, JSON.stringify({ todos: data.todos, google: null }));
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
