import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseToonixCards,
  parseToonixId,
  parseToonixPage,
  normalizeToonixStreamUrl,
  titleFromSlug,
  itemIsToonix,
} from '../toonix.js';

test('parses show and movie cards from Next.js flight HTML', () => {
  const html =
    'self.__next_f.push([1,"cards\\":[' +
    '{\\"slug\\":\\"doraemon\\",\\"href\\":\\"/show/doraemon\\",\\"poster\\":\\"https://image.tmdb.org/t/p/w500/a.jpg\\",\\"title\\":\\"Doraemon\\",\\"year\\":2005,\\"type\\":\\"SHOW\\",\\"category\\":\\"ANIME\\",\\"rating\\":\\"$undefined\\",\\"meta\\":\\"1097 eps\\",\\"genres\\":[\\"Anime\\",\\"Comedy\\"]},' +
    '{\\"slug\\":\\"shin-chan-movie\\",\\"href\\":\\"/title/shin-chan-movie\\",\\"poster\\":\\"https://image.tmdb.org/t/p/w500/b.jpg\\",\\"title\\":\\"Shin-chan Movie\\",\\"year\\":\\"$undefined\\",\\"type\\":\\"MOVIE\\",\\"category\\":\\"CARTOON\\",\\"rating\\":\\"$undefined\\",\\"genres\\":[\\"Animation\\"]}' +
    '"]);';
  const rows = parseToonixCards(html);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, 'tx:show:doraemon');
  assert.equal(rows[0].kind, 'cartoon');
  assert.equal(rows[0].category, 'anime');
  assert.equal(rows[0].year, '2005');
  assert.deepEqual(rows[0].genres, ['Anime', 'Comedy']);
  assert.equal(rows[0].source, 'toonix.bond');
  assert.equal(rows[0].page, 'https://toonix.bond/show/doraemon');
  assert.equal(rows[1].id, 'tx:movie:shin-chan-movie');
  assert.equal(rows[1].kind, 'movie');
  assert.equal(rows[1].category, 'cartoon');
  assert.equal(rows[1].year, '');
});

test('parses toonix ids and pages', () => {
  assert.deepEqual(parseToonixId('tx:show:ben-10'), { type: 'show', slug: 'ben-10' });
  assert.deepEqual(parseToonixId('tx:movie:abc'), { type: 'movie', slug: 'abc' });
  assert.equal(parseToonixId('tmdb:movie:1'), null);
  assert.deepEqual(parseToonixPage('https://toonix.bond/show/ben-10/2/5'), {
    type: 'show',
    slug: 'ben-10',
    season: 2,
    episode: 5,
  });
  assert.deepEqual(parseToonixPage('https://toonix.bond/watch/abc'), {
    type: 'movie',
    slug: 'abc',
    season: 1,
    episode: 1,
  });
  assert.equal(parseToonixPage('https://example.com/show/a'), null);
  assert.equal(titleFromSlug('ben-10'), 'Ben 10');
});

test('normalizes only trusted toonix stream hosts', () => {
  assert.match(
    normalizeToonixStreamUrl('https://v6.hlsfasthub.workers.dev/hx?d=abc&s=xyz'),
    /^https:\/\/v6\.hlsfasthub\.workers\.dev\/hx\?/
  );
  assert.match(
    normalizeToonixStreamUrl('https://toonix.bond/api/stream/s/abc?t=1.2'),
    /^https:\/\/toonix\.bond\/api\/stream\/s\//
  );
  assert.equal(normalizeToonixStreamUrl('https://evil.example.com/x.mp4'), '');
  assert.equal(normalizeToonixStreamUrl('http://v6.hlsfasthub.workers.dev/x'), '');
  assert.equal(normalizeToonixStreamUrl('https://toonix.bond/watch/abc'), '');
});

test('identifies toonix items', () => {
  assert.equal(itemIsToonix({ id: 'tx:show:doraemon' }), true);
  assert.equal(itemIsToonix({ source: 'toonix.bond' }), true);
  assert.equal(itemIsToonix({ page: 'https://toonix.bond/show/a' }), true);
  assert.equal(itemIsToonix({ id: 'tmdb:movie:1', source: 'vidrift.net' }), false);
});
