// Storage for Better Books.
// Books and bookmarks live in IndexedDB (they are far too large for cookies).
// Reading positions and reader preferences live in cookies, mirrored to
// localStorage so they survive if the browser blocks cookies (e.g. file://).

const DB_NAME = 'better-books';
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('content')) db.createObjectStore('content', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('marks')) {
        const marks = db.createObjectStore('marks', { keyPath: 'id' });
        marks.createIndex('book', 'bookId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run(stores, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    fn(t);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage transaction aborted'));
  });
}

const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const uid = () => Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 8);

// ---------- Books ----------
export async function listBooks() {
  const db = await openDb();
  const all = await reqP(db.transaction('books').objectStore('books').getAll());
  return all.sort((a, b) => (b.openedAt || b.addedAt) - (a.openedAt || a.addedAt));
}
export async function getBook(id) {
  const db = await openDb();
  return reqP(db.transaction('books').objectStore('books').get(id));
}
export async function getContent(id) {
  const db = await openDb();
  return reqP(db.transaction('content').objectStore('content').get(id));
}
export function saveBook(meta, content) {
  return run(['books', 'content'], 'readwrite', t => {
    t.objectStore('books').put(meta);
    if (content) t.objectStore('content').put(content);
  });
}
export function updateBook(meta) {
  return run('books', 'readwrite', t => { t.objectStore('books').put(meta); });
}
export async function deleteBook(id) {
  const marks = await listMarks(id);
  await run(['books', 'content', 'marks'], 'readwrite', t => {
    t.objectStore('books').delete(id);
    t.objectStore('content').delete(id);
    marks.forEach(m => t.objectStore('marks').delete(m.id));
  });
  cookies.del(posKey(id));
  try { localStorage.removeItem(posKey(id)); } catch {}
}

// ---------- Bookmarks ----------
export async function listMarks(bookId) {
  const db = await openDb();
  const all = await reqP(db.transaction('marks').objectStore('marks').index('book').getAll(bookId));
  return all.sort((a, b) => a.c - b.c || a.p - b.p);
}
export function saveMark(mark) {
  return run('marks', 'readwrite', t => { t.objectStore('marks').put(mark); });
}
export function deleteMark(id) {
  return run('marks', 'readwrite', t => { t.objectStore('marks').delete(id); });
}

// ---------- Cookies ----------
export const cookies = {
  get(name) {
    const key = encodeURIComponent(name) + '=';
    const hit = document.cookie.split('; ').find(c => c.startsWith(key));
    return hit ? decodeURIComponent(hit.slice(key.length)) : null;
  },
  set(name, value, days = 400) { // 400 days is the longest Chrome allows
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; Max-Age=${days * 86400}; Path=/; SameSite=Lax${secure}`;
  },
  del(name) {
    document.cookie = `${encodeURIComponent(name)}=; Max-Age=0; Path=/; SameSite=Lax`;
  },
  enabled() {
    try {
      this.set('bb_test', '1', 1);
      const ok = this.get('bb_test') === '1';
      this.del('bb_test');
      return ok;
    } catch { return false; }
  },
};

function persist(name, value) {
  cookies.set(name, value);
  try { localStorage.setItem(name, value); } catch {}
}
function recall(name) {
  const c = cookies.get(name);
  if (c != null) return c;
  try { return localStorage.getItem(name); } catch { return null; }
}

// Reading position: chapter.paragraph.sentence.timestamp  e.g. "3.41.2.lq9z2a"
const posKey = id => 'bb_pos_' + id;
export function savePosition(bookId, pos) {
  persist(posKey(bookId), [pos.c | 0, pos.p | 0, pos.s | 0, Date.now().toString(36)].join('.'));
  persist('bb_last', bookId);
}
export function loadPosition(bookId) {
  const raw = recall(posKey(bookId));
  if (!raw) return null;
  const [c, p, s, t] = raw.split('.');
  return { c: +c || 0, p: +p || 0, s: +s || 0, at: t ? parseInt(t, 36) : 0 };
}
export const lastBookId = () => recall('bb_last');

// Preferences (theme, type size, default voice, speed...)
export function loadPrefs(defaults) {
  try { return { ...defaults, ...JSON.parse(recall('bb_prefs') || '{}') }; }
  catch { return { ...defaults }; }
}
export function savePrefs(prefs) { persist('bb_prefs', JSON.stringify(prefs)); }
