// Storage adapters with one interface: getJSON, setJSON (conditional), list.

// Netlify Blobs, used in production. Strong consistency so a write is visible at once.
export async function netlifyStore(name = 'congress-sim') {
  const { getStore } = await import('@netlify/blobs');
  const store = getStore({ name, consistency: 'strong' });
  return {
    async getJSON(key) {
      const got = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
      return got ? { value: got.data, etag: got.etag } : null;
    },
    async setJSON(key, value, opts = {}) {
      const res = await store.setJSON(key, value, opts);
      return { modified: res?.modified ?? true };
    },
    async list(prefix) {
      const { blobs } = await store.list({ prefix });
      return blobs.map((b) => b.key);
    },
  };
}

// In-memory store for tests and the local dev server, with the same etag behavior.
export function memoryStore() {
  const data = new Map();
  let n = 0;
  return {
    async getJSON(key) {
      const e = data.get(key);
      return e ? { value: structuredClone(e.value), etag: e.etag } : null;
    },
    async setJSON(key, value, opts = {}) {
      const e = data.get(key);
      if (opts.onlyIfNew && e) return { modified: false };
      if (opts.onlyIfMatch && (!e || e.etag !== opts.onlyIfMatch)) return { modified: false };
      data.set(key, { value: structuredClone(value), etag: `"${++n}"` });
      return { modified: true };
    },
    async list(prefix) {
      return [...data.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}
