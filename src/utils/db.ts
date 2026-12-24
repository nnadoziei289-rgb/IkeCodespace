import type { SavedDiffRecord, UsageRecord } from '../types';

const DB_NAME = 'ike_codespace_db_v1';
const DB_VERSION = 1;

const STORE_KV = 'kv';
const STORE_DIFFS = 'diffs';
const STORE_USAGE = 'usage';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
      if (!db.objectStoreNames.contains(STORE_DIFFS)) {
        const diffStore = db.createObjectStore(STORE_DIFFS, { keyPath: 'id' });
        diffStore.createIndex('createdAt', 'createdAt');
        diffStore.createIndex('space', 'space');
      }
      if (!db.objectStoreNames.contains(STORE_USAGE)) {
        const usageStore = db.createObjectStore(STORE_USAGE, { keyPath: 'id' });
        usageStore.createIndex('date', 'date');
        usageStore.createIndex('weekKey', 'weekKey');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
  return dbPromise;
}

export async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const store = tx.objectStore(STORE_KV);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

export async function idbSet<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const store = tx.objectStore(STORE_KV);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
  }
}

export async function idbSaveDiff(record: SavedDiffRecord): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DIFFS, 'readwrite');
      const store = tx.objectStore(STORE_DIFFS);
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
  }
}

export async function idbListDiffs(limit = 200): Promise<SavedDiffRecord[]> {
  try {
    const db = await openDb();
    return await new Promise<SavedDiffRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_DIFFS, 'readonly');
      const store = tx.objectStore(STORE_DIFFS);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result as SavedDiffRecord[]) ?? [];
        rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        resolve(rows.slice(0, limit));
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function idbDeleteDiff(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DIFFS, 'readwrite');
      const store = tx.objectStore(STORE_DIFFS);
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
  }
}

export async function idbClearDiffs(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DIFFS, 'readwrite');
      const store = tx.objectStore(STORE_DIFFS);
      const req = store.clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
  }
}

export async function idbUpsertUsage(record: UsageRecord): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_USAGE, 'readwrite');
      const store = tx.objectStore(STORE_USAGE);
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
  }
}

export async function idbListUsage(): Promise<UsageRecord[]> {
  try {
    const db = await openDb();
    return await new Promise<UsageRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_USAGE, 'readonly');
      const store = tx.objectStore(STORE_USAGE);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result as UsageRecord[]) ?? [];
        rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}
