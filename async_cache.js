// Bounded, instance-local metadata cache. Errors are never cached.
export class AsyncCache {
  constructor(limit, ttl, now = Date.now) {
    this.limit = limit; this.ttl = ttl; this.now = now;
    this.entries = new Map();
  }
  get(key, fetchValue) {
    const hit = this.entries.get(key);
    if (hit && (hit.pending || hit.expires > this.now())) return hit.promise;
    const entry = { pending: true, expires: 0 };
    entry.promise = Promise.resolve().then(fetchValue).then(value => {
      entry.pending = false;
      entry.expires = this.now() + this.ttl;
      return value;
    }, error => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    });
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value);
    return entry.promise;
  }
}
