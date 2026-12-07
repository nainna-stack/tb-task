import { Platform } from 'react-native';

import { EMPTY_TODO_DATA, normalizeTodoData, type TodoData } from './todo-types';

const STORE_FILE = 'tb-todo-store.json';
const STORE_KEY = 'tb-todo:store:v1';

type WebStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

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

export async function loadTodoData() {
  const stored =
    Platform.OS === 'web' ? (getWebStorage()?.getItem(STORE_KEY) ?? null) : await readNativeStore();

  if (!stored) {
    return EMPTY_TODO_DATA;
  }

  try {
    return normalizeTodoData(JSON.parse(stored));
  } catch {
    return EMPTY_TODO_DATA;
  }
}

export async function saveTodoData(data: TodoData) {
  const serialized = JSON.stringify(data);

  if (Platform.OS === 'web') {
    getWebStorage()?.setItem(STORE_KEY, serialized);
    return;
  }

  await writeNativeStore(serialized);
}
