// Keeps one shared file in a private GitHub repository. The key is typed on each phone and never leaves it, except to GitHub.
const API = 'https://api.github.com', FILE = 'hub.json';
const b64 = text => { let s = ''; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return btoa(s); };
export class SyncError extends Error { constructor(kind) { super(kind); this.kind = kind; } }
export function github({ token, owner, repo, sha = null }) {
  const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  async function call(path, init = {}, accept = 'application/vnd.github+json') {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 20000);
    try {
      const r = await fetch(base + path, { ...init, signal: stop.signal, cache: 'no-store', headers: { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' } });
      const body = init.blob && r.ok ? await r.blob() : await r.text();
      if (r.status === 401) throw new SyncError('key');
      if (r.status === 403 || r.status === 429) throw new SyncError(r.headers.get('x-ratelimit-remaining') === '0' || r.status === 429 ? 'busy' : 'access');
      return { status: r.status, ok: r.ok, body };
    } catch (e) { throw e instanceof SyncError ? e : new SyncError('offline'); } finally { clearTimeout(t); }
  }
  return {
    get sha() { return sha; },
    /** The stored copy, null if there is none yet, or undefined if it is the one we already have. */
    async read() {
      const r = await call('/contents/');
      if (r.status === 404) { // An empty repository also answers 404, so tell that apart from no access.
        if ((await call('')).status !== 200) throw new SyncError('access');
        sha = null; return null;
      }
      if (!r.ok) throw new SyncError('offline');
      const list = JSON.parse(r.body), f = Array.isArray(list) ? list.find(x => x.name === FILE) : null;
      if (!f) { sha = null; return null; }
      if (f.sha === sha) return undefined;
      const b = await call(`/git/blobs/${f.sha}`, {}, 'application/vnd.github.raw+json');
      if (!b.ok) throw new SyncError('offline');
      let doc; try { doc = JSON.parse(b.body); } catch { throw new SyncError('damaged'); }
      if (doc?.app !== 'hub' || !doc.docs || typeof doc.docs !== 'object') throw new SyncError('damaged');
      sha = f.sha; return doc;
    },
    /** A slip photo. One that is already there is left as it is. */
    async putPhoto(name, data) {
      const r = await call(`/contents/${name.includes('/') ? '' : 'slips/'}${name}`, { method: 'PUT', body: JSON.stringify({ message: 'Slip photo', content: data }) });
      if (!r.ok && r.status !== 422) throw new SyncError('offline');
    },
    async getPhoto(name) { const r = await call(`/contents/${name.includes('/') ? '' : 'slips/'}${name}`, { blob: true }, 'application/vnd.github.raw+json'); if (!r.ok) throw new SyncError('offline'); return r.body; },
    /** Asks the reminder job to send one test to this phone. */
    async ping(id) {
      const l = await call('/contents/'); if (!l.ok) throw new SyncError('offline');
      const f = JSON.parse(l.body).find(x => x.name === 'ping.json');
      const r = await call('/contents/ping.json', { method: 'PUT', body: JSON.stringify({ message: 'Send a test reminder', content: b64(JSON.stringify({ id, at: Date.now() }) + '\n'), ...(f ? { sha: f.sha } : {}) }) });
      if (!r.ok) throw new SyncError('offline');
    },
    /** Saves, unless another phone saved first: then answers false, and the caller reads again and puts its changes on top. */
    async write(text) {
      const r = await call(`/contents/${FILE}`, { method: 'PUT', body: JSON.stringify({ message: 'Hub update', content: b64(text), ...(sha ? { sha } : {}) }) });
      if (r.status === 409 || r.status === 422) { sha = null; return false; }
      if (r.status === 404) throw new SyncError('access');
      if (!r.ok) throw new SyncError('offline');
      sha = JSON.parse(r.body).content.sha; return true;
    },
  };
}
