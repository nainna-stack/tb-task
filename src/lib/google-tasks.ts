import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';

import { GOOGLE_CLIENT_ID, GOOGLE_OAUTH_REDIRECT_URI, GOOGLE_TASKS_SCOPE } from './google-config';
import type { GoogleConnection, TodoData, TodoItem } from './todo-types';
import { sortTodos } from './todo-types';

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const TASKS_ENDPOINT = 'https://tasks.googleapis.com/tasks/v1';
const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const GOOGLE_FETCH_TIMEOUT_MS = 15_000;
// Google Tasks caps `maxResults` at 100 per page, so listing must follow
// `nextPageToken` to see everything. The page cap is a safety valve against
// a runaway loop, not a data limit: at 100 tasks per page it allows 10,000
// tasks, and hitting it fails loudly instead of silently dropping tasks.
const GOOGLE_LIST_PAGE_SIZE = 100;
const MAX_TASK_LIST_PAGES = 100;
// The documented alias for the authenticated user's default task list
// ("My Tasks"). See https://developers.google.com/tasks/reference/rest/v1/tasklists/get
const DEFAULT_TASK_LIST_ID = '@default';
const RANDOM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

type TokenResponseBody = {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
};

type GoogleTask = {
  id?: string;
  title?: string;
  status?: string;
  notes?: string;
  due?: string;
  updated?: string;
  deleted?: boolean;
  hidden?: boolean;
};

type GoogleTaskList = {
  id?: string;
  title?: string;
};

type GoogleListResponse<T> = {
  items?: T[];
  nextPageToken?: string;
};

class GoogleApiError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'GoogleApiError';
    this.status = status;
  }
}

if (Platform.OS === 'web') {
  WebBrowser.maybeCompleteAuthSession();
}

async function randomOAuthString(length: number) {
  const bytes = await Crypto.getRandomBytesAsync(length);

  return Array.from(bytes, (byte) => RANDOM_ALPHABET[byte % RANDOM_ALPHABET.length]).join('');
}

function toBase64Url(base64: string) {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function createCodeChallenge(verifier: string) {
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
    encoding: Crypto.CryptoEncoding.BASE64,
  });

  return { method: 'S256', challenge: toBase64Url(digest) };
}

function parseCallbackParams(url: string) {
  const queryIndex = url.indexOf('?');
  const fragmentIndex = url.indexOf('#');
  const start = queryIndex >= 0 ? queryIndex + 1 : fragmentIndex >= 0 ? fragmentIndex + 1 : -1;

  if (start < 0) {
    return new URLSearchParams();
  }

  const end = queryIndex >= 0 && fragmentIndex > queryIndex ? fragmentIndex : url.length;
  return new URLSearchParams(url.slice(start, end));
}

function tokenExpiryFromNow(expiresIn?: number) {
  const seconds = typeof expiresIn === 'number' && Number.isFinite(expiresIn) ? expiresIn : 3600;
  return Date.now() + Math.max(seconds * 1000 - TOKEN_EXPIRY_BUFFER_MS, TOKEN_EXPIRY_BUFFER_MS);
}

function tokenError(body: TokenResponseBody, fallback: string) {
  return body.error_description || body.error || fallback;
}

async function fetchGoogle(input: string, init: RequestInit = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, GOOGLE_FETCH_TIMEOUT_MS);

  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Google connection timed out. Tasks stay saved locally.');
    }

    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function postTokenForm(form: URLSearchParams) {
  const response = await fetchGoogle(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const body = (await response.json().catch(() => ({}))) as TokenResponseBody;

  if (!response.ok || !body.access_token) {
    throw new Error(tokenError(body, 'Google returned an invalid token response.'));
  }

  return body;
}

async function ensureAccessToken(google: GoogleConnection) {
  if (google.accessToken && google.expiresAt && google.expiresAt > Date.now()) {
    return google;
  }

  const form = new URLSearchParams({
    client_id: google.clientId,
    refresh_token: google.refreshToken,
    grant_type: 'refresh_token',
  });
  const token = await postTokenForm(form);

  return {
    ...google,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? google.refreshToken,
    expiresAt: tokenExpiryFromNow(token.expires_in),
    scope: token.scope ?? google.scope,
  };
}

async function googleFetch<T>(google: GoogleConnection, path: string, init: RequestInit = {}) {
  let activeGoogle = await ensureAccessToken(google);
  let response = await fetchGoogle(`${TASKS_ENDPOINT}${path}`, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      Authorization: `Bearer ${activeGoogle.accessToken}`,
    },
  });

  if (response.status === 401) {
    activeGoogle = await ensureAccessToken({ ...activeGoogle, accessToken: undefined, expiresAt: 0 });
    response = await fetchGoogle(`${TASKS_ENDPOINT}${path}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${activeGoogle.accessToken}`,
      },
    });
  }

  const text = await response.text();
  let body: { error?: { message?: string } } | null = null;

  if (text) {
    try {
      body = JSON.parse(text) as { error?: { message?: string } };
    } catch {
      // A non-JSON error body (e.g. an HTML 500 page) used to throw a raw
      // SyntaxError here. Report the HTTP status instead so sync shows a
      // readable error and the caller can tell the request apart from a
      // local failure.
      throw new GoogleApiError(
        `Google Tasks returned an unreadable response (HTTP ${response.status}).`,
        response.status,
      );
    }
  }

  if (!response.ok) {
    const message =
      typeof body?.error?.message === 'string'
        ? body.error.message
        : `Google Tasks request failed with ${response.status}.`;
    throw new GoogleApiError(message, response.status);
  }

  return { google: activeGoogle, body: body as T };
}

async function resolveTaskList(google: GoogleConnection) {
  if (google.taskListId) {
    return { google, taskListId: google.taskListId };
  }

  // Sync to the default list ("My Tasks") explicitly: resolve its real id
  // with the documented "@default" alias instead of picking the first list
  // from a single page of tasklists.list, which silently ignored every list
  // past the first 100 and synced to whichever list happened to come first.
  const result = await googleFetch<GoogleTaskList>(google, `/users/@me/lists/${DEFAULT_TASK_LIST_ID}`);

  if (!result.body.id) {
    throw new Error('No Google Tasks list was found for this account.');
  }

  return {
    google: { ...result.google, taskListId: result.body.id },
    taskListId: result.body.id,
  };
}

// Fetch every page of a Google Tasks list endpoint. Stops on a repeated page
// token (a stuck cursor would otherwise loop forever) and fails loudly if
// the page cap is hit, instead of silently dropping the remaining items.
async function listAllPages<T>(
  google: GoogleConnection,
  path: string,
  params: Record<string, string>,
) {
  const items: T[] = [];
  let activeGoogle = google;
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_TASK_LIST_PAGES; page += 1) {
    const query = new URLSearchParams({
      ...params,
      maxResults: String(GOOGLE_LIST_PAGE_SIZE),
    });

    if (pageToken) {
      query.set('pageToken', pageToken);
    }

    const result = await googleFetch<GoogleListResponse<T>>(activeGoogle, `${path}?${query}`);
    activeGoogle = result.google;
    items.push(...(result.body.items ?? []));

    const nextPageToken = result.body.nextPageToken;

    if (!nextPageToken || nextPageToken === pageToken) {
      return { google: activeGoogle, items };
    }

    pageToken = nextPageToken;
  }

  throw new Error(
    `Google Tasks returned more than ${MAX_TASK_LIST_PAGES * GOOGLE_LIST_PAGE_SIZE} items; ` +
      'sync stopped instead of silently dropping the rest.',
  );
}

async function listGoogleTasks(google: GoogleConnection, taskListId: string) {
  const listed = await listAllPages<GoogleTask>(
    google,
    `/lists/${encodeURIComponent(taskListId)}/tasks`,
    { showCompleted: 'true', showHidden: 'true' },
  );

  return {
    google: listed.google,
    // Never pull hidden tasks back: those are completed tasks the user
    // cleared in Google Tasks, and they must not reappear as normal todos.
    tasks: listed.items.filter((task) => task.id && !task.deleted && !task.hidden),
  };
}

async function insertGoogleTask(google: GoogleConnection, taskListId: string, todo: TodoItem) {
  const result = await googleFetch<GoogleTask>(google, `/lists/${encodeURIComponent(taskListId)}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(taskPayload(todo)),
  });

  if (!result.body.id) {
    throw new Error('Google created a task without an id.');
  }

  return { google: result.google, task: result.body };
}

async function patchGoogleTask(google: GoogleConnection, taskListId: string, todo: TodoItem) {
  const taskId = todo.googleTaskId;

  if (!taskId) {
    return { google };
  }

  const result = await googleFetch<GoogleTask>(
    google,
    `/lists/${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(taskPayload(todo)),
    },
  );

  return { google: result.google };
}

async function deleteGoogleTask(google: GoogleConnection, taskListId: string, taskId: string) {
  try {
    const result = await googleFetch<null>(
      google,
      `/lists/${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(taskId)}`,
      { method: 'DELETE' },
    );

    return { google: result.google };
  } catch (error) {
    if (error instanceof GoogleApiError && error.status === 404) {
      return { google };
    }

    throw error;
  }
}

function taskPayload(todo: TodoItem) {
  const payload: {
    title: string;
    status: 'completed' | 'needsAction';
    notes?: string;
    due?: string;
    completed?: string;
  } = {
    title: todo.title,
    status: todo.completed ? 'completed' : 'needsAction',
  };

  if (todo.notes) {
    payload.notes = todo.notes;
  }

  if (todo.due) {
    payload.due = todo.due;
  }

  if (todo.completed) {
    payload.completed = todo.updatedAt;
  }

  return payload;
}

function shouldPatchRemoteTask(remote: GoogleTask, todo: TodoItem) {
  const status = todo.completed ? 'completed' : 'needsAction';
  return (
    remote.title !== todo.title ||
    remote.status !== status ||
    (remote.notes ?? undefined) !== todo.notes ||
    (remote.due ?? undefined) !== todo.due
  );
}

// Last-writer-wins: the remote `updated` timestamp decides which side is
// newer. A missing/unparseable remote timestamp never wins, so a local edit
// is not clobbered by a remote task with no usable timestamp. Ties go to
// local (PATCH only when content actually differs).
function isRemoteNewer(remote: GoogleTask, todo: TodoItem) {
  if (!remote.updated) {
    return false;
  }

  const remoteMs = Date.parse(remote.updated);
  const localMs = Date.parse(todo.updatedAt);

  if (Number.isNaN(remoteMs)) {
    return false;
  }

  if (Number.isNaN(localMs)) {
    return true;
  }

  return remoteMs > localMs;
}

// Apply a newer remote task onto the local todo, keeping the local id and
// order so existing references stay stable.
function applyRemoteToTodo(remote: GoogleTask, todo: TodoItem): TodoItem {
  return {
    ...todo,
    title: remote.title ?? todo.title,
    completed: remote.status === 'completed',
    updatedAt: remote.updated ?? todo.updatedAt,
  };
}

function todoFromGoogleTask(task: GoogleTask): TodoItem | null {
  if (!task.id || !task.title) {
    return null;
  }

  const timestamp = task.updated ?? new Date().toISOString();

  return {
    id: `google-${task.id}`,
    title: task.title,
    completed: task.status === 'completed',
    createdAt: timestamp,
    updatedAt: timestamp,
    googleTaskId: task.id,
    notes: task.notes,
    due: task.due,
  };
}

function mergeUniqueTodos(todos: TodoItem[]) {
  const seen = new Set<string>();
  const merged: TodoItem[] = [];

  for (const todo of todos) {
    const key = todo.googleTaskId ?? todo.id;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    merged.push(todo);
  }

  return sortTodos(merged);
}

export async function connectGoogleTasks() {
  if (!GOOGLE_CLIENT_ID) {
    throw new Error('Set EXPO_PUBLIC_GOOGLE_CLIENT_ID to connect Google Tasks.');
  }

  if (Platform.OS === 'web') {
    throw new Error('Google Tasks connection is configured for native iOS and Android builds.');
  }

  const verifier = await randomOAuthString(64);
  const state = await randomOAuthString(32);
  const codeChallenge = await createCodeChallenge(verifier);
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: GOOGLE_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope: GOOGLE_TASKS_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    code_challenge: codeChallenge.challenge,
    code_challenge_method: codeChallenge.method,
    state,
  });
  const result = await WebBrowser.openAuthSessionAsync(
    `${AUTH_ENDPOINT}?${params.toString()}`,
    GOOGLE_OAUTH_REDIRECT_URI,
  );

  if (result.type !== 'success') {
    throw new Error('Google connection was cancelled.');
  }

  const callbackUrl = 'url' in result ? result.url : Linking.getLinkingURL();
  const callbackParams = parseCallbackParams(callbackUrl ?? '');
  const error = callbackParams.get('error');
  const code = callbackParams.get('code');

  if (error) {
    throw new Error(error);
  }

  if (!code || callbackParams.get('state') !== state) {
    throw new Error('Google returned an invalid OAuth response.');
  }

  const token = await postTokenForm(
    new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: GOOGLE_OAUTH_REDIRECT_URI,
    }),
  );

  if (!token.refresh_token) {
    throw new Error('Google did not return a refresh token. Revoke app access and connect again.');
  }

  return {
    clientId: GOOGLE_CLIENT_ID,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: tokenExpiryFromNow(token.expires_in),
    scope: token.scope,
    connectedAt: new Date().toISOString(),
  } satisfies GoogleConnection;
}

export async function syncTodosWithGoogle(data: TodoData) {
  if (!data.google) {
    return data;
  }

  let activeGoogle = await ensureAccessToken(data.google);
  const taskListResult = await resolveTaskList(activeGoogle);
  activeGoogle = taskListResult.google;
  const taskListId = taskListResult.taskListId;
  const listed = await listGoogleTasks(activeGoogle, taskListId);
  activeGoogle = listed.google;

  const remoteById = new Map(listed.tasks.map((task) => [task.id, task]));
  const mappedGoogleIds = new Set<string>();
  const nextTodos: TodoItem[] = [];

  for (const todo of data.todos) {
    if (todo.deletedAt) {
      if (todo.googleTaskId) {
        const deleted = await deleteGoogleTask(activeGoogle, taskListId, todo.googleTaskId);
        activeGoogle = deleted.google;
      }

      continue;
    }

    let nextTodo = todo;
    const remote = todo.googleTaskId ? remoteById.get(todo.googleTaskId) : undefined;

    if (!todo.googleTaskId) {
      // Never synced before: create it in Google.
      const inserted = await insertGoogleTask(activeGoogle, taskListId, todo);
      activeGoogle = inserted.google;
      nextTodo = { ...todo, googleTaskId: inserted.task.id, updatedAt: new Date().toISOString() };
      mappedGoogleIds.add(inserted.task.id!);
    } else if (!remote) {
      // Previously synced, but Google no longer has it: it was deleted on
      // the web or another device. Drop the local copy instead of
      // re-inserting it and resurrecting the deleted task.
      continue;
    } else {
      mappedGoogleIds.add(todo.googleTaskId);

      if (isRemoteNewer(remote, todo)) {
        nextTodo = applyRemoteToTodo(remote, todo);
      } else if (shouldPatchRemoteTask(remote, todo)) {
        const patched = await patchGoogleTask(activeGoogle, taskListId, todo);
        activeGoogle = patched.google;
      }
    }

    nextTodos.push(nextTodo);
  }

  for (const remoteTask of listed.tasks) {
    if (!remoteTask.id || mappedGoogleIds.has(remoteTask.id)) {
      continue;
    }

    const remoteTodo = todoFromGoogleTask(remoteTask);

    if (remoteTodo) {
      // Imported tasks have no local order; appending them after the
      // highest local order keeps them at the end instead of interleaving
      // arbitrarily via the -Date.parse(createdAt) sort fallback.
      const maxOrder = Math.max(
        -1,
        ...nextTodos.map((todo) => todo.order ?? -Date.parse(todo.createdAt)),
      );
      nextTodos.push({ ...remoteTodo, order: maxOrder + 1 });
    }
  }

  return {
    todos: mergeUniqueTodos(nextTodos),
    google: {
      ...activeGoogle,
      taskListId,
      lastSyncAt: new Date().toISOString(),
    },
  } satisfies TodoData;
}
