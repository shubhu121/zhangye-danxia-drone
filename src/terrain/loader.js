// Loads the terrain: serves it from IndexedDB when the generation parameters are unchanged,
// otherwise runs the generator in a Web Worker. Results are cached so later visits start instantly.
const DB = 'zhangye-danxia', STORE = 'terrain';

function keyOf(opts) {
  return JSON.stringify(opts);
}

function openDB() {
  return new Promise((resolve, reject) => {
    const rq = indexedDB.open(DB, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}

async function cacheGet(key) {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const rq = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      rq.onsuccess = () => resolve(rq.result || null);
      rq.onerror = () => reject(rq.error);
    });
  } catch { return null; }
}

async function cachePut(key, value) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* cache is best-effort */ }
}

export async function loadTerrain(opts, onProgress = () => {}, { useCache = true } = {}) {
  const key = keyOf(opts);
  if (useCache) {
    const hit = await cacheGet(key);
    if (hit && hit.near && hit.far && hit.pgrid && hit.column && hit.ledge && hit.near.macro && hit.gully) {
      onProgress('cache', 1);
      return { ...hit, cached: true };
    }
  }
  const data = await new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      if (e.data.type === 'progress') onProgress(e.data.stage, e.data.p);
      else if (e.data.type === 'done') { worker.terminate(); resolve(e.data); }
    };
    worker.onerror = (e) => reject(new Error(e.message || 'terrain worker failed'));
    worker.postMessage({ opts });
  });
  if (useCache) cachePut(key, data);
  return { ...data, cached: false };
}
