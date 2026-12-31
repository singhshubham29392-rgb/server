import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncCache } from '../async_cache.js';
test('concurrent requests share a fetch, expire and bound memory', async () => {
  let now = 0, calls = 0;
  const c = new AsyncCache(2, 100, () => now);
  const fetch = async () => ++calls;
  assert.deepEqual(await Promise.all([c.get('a', fetch), c.get('a', fetch)]), [1,1]);
  now = 101;
  assert.equal(await c.get('a', fetch), 2);
  await c.get('b', fetch); await c.get('c', fetch);
  assert.equal(c.entries.size, 2);
});
test('failed metadata requests can be retried', async () => {
  const c = new AsyncCache(2, 100);
  await assert.rejects(c.get('a', () => { throw Error('offline'); }));
  assert.equal(await c.get('a', () => 42), 42);
});
