/* Everything is saved on this phone first, then shared.
   base = the shared file as last seen. ops = changes made here that have not reached it yet, in order.
   What the app shows is always base with ops on top. To share, the newest file is read, ops are put on top of it and it is written back.
   If the other phone wrote in between, GitHub refuses and the same steps run again, so neither phone's changes are lost.
   Only the fields that changed are sent. If both change the same field, the one that syncs last stays. */
import { github } from './github.js';
const KEY = 'hub.v1', REPO = 'hub-data';
const copy = v => JSON.parse(JSON.stringify(v)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
let D = { base: {}, rev: 0, ops: [], n: 0, sha: null, token: '', me: '', met: false }, view = {};
const hear = {}, states = new Set();
let gh = null, busy = false, again = false, timer, retry = 2000, wrote = 0, localOk = true;
export let state = 'new';

/** Put changes on top of a set of documents, in place. A change to something that was deleted is dropped. */
export function apply(docs, ops) {
  for (const { p, op, d, i } of ops) {
    if (op === 'delete') delete docs[p];
    else if (op === 'set') docs[p] = copy(d);
    else if (has(docs, p)) {
      Object.assign(docs[p], copy(d));
      for (const [k, ch] of Object.entries(i || {})) if (Array.isArray(docs[p][k])) for (const [x, v] of Object.entries(ch)) if (+x < docs[p][k].length) docs[p][k][x] = copy(v);
    }
  }
  return docs;
}
/** A list that keeps its length, such as the 12 monthly amounts, is sent as the places that changed. */
function slim(old, d) {
  const out = {}, i = {};
  for (const [k, v] of Object.entries(d)) {
    if (Array.isArray(v) && Array.isArray(old[k]) && v.length === old[k].length && v.length) { const ch = {}; v.forEach((x, n) => { if (!same(x, old[k][n])) ch[n] = x; }); if (Object.keys(ch).length) i[k] = ch; }
    else out[k] = v;
  }
  return { d: out, ...(Object.keys(i).length && { i }) };
}
/** One document a line, in order, so each change is easy to read in the repository's history. */
export const pack = (docs, rev) => `{"app":"hub","rev":${rev},"docs":{\n${Object.keys(docs).sort().map(p => JSON.stringify(p) + ':' + JSON.stringify(docs[p])).join(',\n')}\n}}\n`;

function keep() { try { localStorage.setItem(KEY, JSON.stringify(D)); localOk = true; } catch { localOk = false; } return localOk; }
function load() { try { D = { ...D, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch {} view = apply(copy(D.base), D.ops); }
const snap = c => ({ docs: Object.keys(view).filter(p => p.startsWith(c + '/')).map(p => ({ id: p.slice(c.length + 1), data: () => copy(view[p]) })), metadata: { fromCache: false } });
const tell = c => (hear[c] || []).forEach(f => f(snap(c)));
const tellAll = () => Object.keys(hear).forEach(tell);
const mark = s => { state = s; states.forEach(f => f()); };

async function put(p, op, d) {
  if (op === 'update' && !has(view, p)) throw Object.assign(new Error('That item is gone'), { code: 'invalid_argument' });
  const o = { n: ++D.n, p, op, ...(op === 'update' ? slim(view[p], d) : op === 'set' ? { d: copy(d) } : {}) };
  D.ops.push(o);
  if (!keep()) { D.ops.pop(); throw new Error('This phone would not save it'); }
  apply(view, [o]); tell(p.split('/')[0]); states.forEach(f => f()); soon(1200);
}
const doc = p => ({ id: p.slice(p.indexOf('/') + 1), set: d => put(p, 'set', d), update: d => put(p, 'update', d), delete: () => put(p, 'delete') });
const id = () => { const a = crypto.getRandomValues(new Uint8Array(12)); return [...a].map(x => 'abcdefghijklmnopqrstuvwxyz234567'[x & 31]).join(''); };
export const db = { doc, collection: c => ({ doc: (x = id()) => doc(c + '/' + x), onSnapshot: f => { (hear[c] ??= []).push(f); queueMicrotask(() => f(snap(c))); } }) };

const soon = ms => { clearTimeout(timer); timer = setTimeout(sync, ms); };
export async function sync() {
  if (!gh) return; if (busy) { again = true; return; }
  busy = true; clearTimeout(timer);
  const g = gh;
  try {
    for (let go = 0; go < 6; go++) {
      const far = await g.read(); if (g !== gh) break;
      let changed = false;
      // GitHub can answer with the copy from just before our own save. Skip that one, and look again shortly.
      if (far && far.rev < D.rev && Date.now() - wrote < 60000) { again = true; if (D.ops.length) { await new Promise(r => setTimeout(r, 1500)); continue; } break; }
      if (far) { changed = true; D.base = far.docs; D.rev = +far.rev || 0; D.sha = g.sha; }
      D.met = true;
      if (changed) { view = apply(copy(D.base), D.ops); keep(); tellAll(); }
      const sent = D.ops.slice();
      if (!sent.length && !(far === null && Object.keys(D.base).length)) break;
      const next = apply(copy(D.base), sent), rev = D.rev + 1;
      if (await g.write(pack(next, rev))) { wrote = Date.now(); const last = sent.at(-1)?.n ?? 0; D.base = next; D.rev = rev; D.sha = g.sha; D.ops = D.ops.filter(o => o.n > last); keep(); break; }
      await new Promise(r => setTimeout(r, 200 + Math.random() * 600));
    }
    if (g === gh) await sendPhotos(g);
    retry = 2000; if (g === gh) mark('ok');
  } catch (e) { if (g === gh) { retry = Math.min(retry * 2, 120000); mark(e.kind || 'offline'); } if (!e.kind) console.error(e); }
  busy = false;
  if (state === 'key' || state === 'access' || state === 'damaged') { again = false; return; }
  if (state !== 'ok') soon(retry); else if (again || D.ops.length) { again = false; soon(3000); }
}
/** Try a key. Nothing is kept unless GitHub accepts it. */
export async function connect(token) {
  const was = [gh, D.token]; clearTimeout(timer); while (busy) await new Promise(r => setTimeout(r, 100));
  gh = open(token); await sync();
  if (state === 'key' || state === 'access' || (state !== 'ok' && !D.met)) { const s = state; [gh, D.token] = was; return s; }
  D.token = token; keep(); return 'ok';
}
/* Slip photos wait in the phone's own database until they have been sent, so one can be taken with no signal. */
const box = (mode, f) => new Promise((ok, no) => { const o = indexedDB.open('hub.photos', 1); o.onupgradeneeded = () => o.result.createObjectStore('q'); o.onerror = () => no(o.error); o.onsuccess = () => { const d = o.result, t = d.transaction('q', mode), r = f(t.objectStore('q')); t.oncomplete = () => { d.close(); ok(r.result); }; t.onerror = t.onabort = () => { d.close(); no(t.error); }; }; });
let photosLeft = 0;
const countPhotos = async () => { try { photosLeft = await box('readonly', q => q.count()); } catch {} states.forEach(f => f()); };
export const photos = {
  async add(name, data) { await box('readwrite', q => q.put(data, name)); await countPhotos(); },
  /** As a picture address: from this phone if it has not been sent yet, else from the private repository. */
  async see(name) { const d = await box('readonly', q => q.get(name)).catch(() => null); if (d) return 'data:image/jpeg;base64,' + d; if (!gh) throw new Error('offline'); return URL.createObjectURL(new Blob([await gh.getPhoto(name)], { type: 'image/jpeg' })); },
};
async function sendPhotos(g) {
  for (const name of await box('readonly', q => q.getAllKeys()).catch(() => [])) { const d = await box('readonly', q => q.get(name)); if (d) await g.putPhoto(name, d); await box('readwrite', q => q.delete(name)); await countPhotos(); }
}
export const ping = id => gh ? gh.ping(id) : Promise.reject(new Error('offline'));
const owner = () => location.hostname.split('.')[0];
const open = token => github({ token, owner: owner(), repo: REPO, sha: D.sha });
export const info = { get me() { return D.me; }, set me(v) { D.me = v; keep(); }, get ready() { return D.met && !!D.token; }, get key() { return !!D.token; }, get waiting() { return D.ops.length + photosLeft; }, get localOk() { return localOk; }, repo: () => `${owner()}/${REPO}`, onState: f => states.add(f) };
export function begin() {
  load(); countPhotos(); if (D.token) { gh = open(D.token); state = 'wait'; sync(); }
  addEventListener('online', () => { retry = 2000; sync(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden || D.ops.length) { retry = 2000; sync(); } });
  setInterval(() => { if (!document.hidden && gh && state !== 'key' && state !== 'access') sync(); }, 45000);
  addEventListener('storage', e => { if (e.key === KEY && e.newValue) { load(); tellAll(); } }); // the same app open in a second tab
  navigator.storage?.persist?.().catch(() => {});
}
/** Files go through the phone's share sheet, or a normal download on a computer. */
export const files = { async save({ filename, data }) {
  const f = new File([data], filename, { type: filename.endsWith('json') ? 'application/json' : 'text/csv' });
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [f] })) return navigator.share({ files: [f] });
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
} };
