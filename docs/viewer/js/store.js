// Keeps the game's archives and tracks in this browser (IndexedDB), so they are only picked once.
const NAME = "mcm2-viewer", ARCHIVES = "archives", TRACKS = "tracks";

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(ARCHIVES); r.result.createObjectStore(TRACKS); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function run(store, mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(store, mode), result = action(t.objectStore(store));
      t.oncomplete = () => resolve(result.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  } finally { db.close(); }
}
const save = (store, entries) => run(store, "readwrite", (s) => { for (const [key, file] of entries) s.put(file, key); return {}; });
async function load(store) {
  const [keys, files] = await Promise.all([run(store, "readonly", (s) => s.getAllKeys()), run(store, "readonly", (s) => s.getAll())]);
  return keys.map((key, i) => [key, files[i]]);
}
export const saveArchives = (files) => save(ARCHIVES, files.map((f) => [f.name.toUpperCase(), f.file]));
export const loadArchives = async () => (await load(ARCHIVES)).map(([name, file]) => ({ name, file }));
export const saveTracks = (entries) => save(TRACKS, entries);
export const loadTracks = () => load(TRACKS);
export const clearSaved = () => Promise.all([ARCHIVES, TRACKS].map((store) => run(store, "readwrite", (s) => s.clear())));
