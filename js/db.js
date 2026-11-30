// db.js — tiny promise-based IndexedDB wrapper (the app's on-device data store).
// No external dependencies. All project data lives here, on the user's device.

const DB_NAME = 'pocket-studio';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_KV = 'kv';

let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        const s = db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('Failed to open database.'));
    req.onblocked = () => reject(new Error('Database is blocked by another open tab.'));
  });
  return _dbPromise;
}

function tx(storeName, mode, fn) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    let result;
    Promise.resolve(fn(store)).then(r => { result = r; }).catch(reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction aborted (storage may be full).'));
  }));
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const db = {
  // ---- Projects ----
  async getAllProjects() {
    return tx(STORE_PROJECTS, 'readonly', store => reqToPromise(store.getAll()))
      .then(list => (list || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)));
  },
  async getProject(id) {
    return tx(STORE_PROJECTS, 'readonly', store => reqToPromise(store.get(id)));
  },
  async putProject(project) {
    return tx(STORE_PROJECTS, 'readwrite', store => reqToPromise(store.put(project)))
      .then(() => project);
  },
  async deleteProject(id) {
    return tx(STORE_PROJECTS, 'readwrite', store => reqToPromise(store.delete(id)));
  },

  // ---- Key/Value (app settings, non-secret prefs) ----
  async kvGet(key, fallback = null) {
    const row = await tx(STORE_KV, 'readonly', store => reqToPromise(store.get(key)));
    return row ? row.value : fallback;
  },
  async kvSet(key, value) {
    return tx(STORE_KV, 'readwrite', store => reqToPromise(store.put({ key, value })));
  },
  async kvDelete(key) {
    return tx(STORE_KV, 'readwrite', store => reqToPromise(store.delete(key)));
  },

  // ---- Storage diagnostics ----
  async estimate() {
    if (navigator.storage && navigator.storage.estimate) {
      try { return await navigator.storage.estimate(); } catch { /* ignore */ }
    }
    return null;
  },
  async persist() {
    if (navigator.storage && navigator.storage.persist) {
      try { return await navigator.storage.persist(); } catch { /* ignore */ }
    }
    return false;
  },
};
