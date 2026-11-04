import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Impit } from 'impit';
import { fetchLetterboxdCount } from './letterboxd-server.js';

// Representative markup from the public Letterboxd profile and diary pages.
const profile = (value, year = 2026) => `
  <h4 class="profile-statistic statistic">
    <a href="/rubylu/films/"><span class="value">819</span><span>Films</span></a>
  </h4>
  <h4 class="profile-statistic statistic">
    <a href="/rubylu/diary/for/${year}/"><span class="value">${value}</span><span>This year</span></a>
  </h4>`;

const diary = (value, year = 2026, noun = 'entries for films') => `
  <div class="filtered-message"><p class="ui-block-heading">
    <span>ruby has</span> logged ${value}&nbsp;${noun} during ${year}.
  </p></div>`;

function mockPages(t, pages) {
  const requests = [];
  t.mock.method(Impit.prototype, 'fetch', async (url) => {
    const path = new URL(url).pathname;
    requests.push(path);
    assert.ok(Object.hasOwn(pages, path), `Unexpected request: ${path}`);
    const page = pages[path];
    if (page instanceof Error) throw page;
    return typeof page === 'string' ? new Response(page) : page;
  });
  return requests;
}

test('reads the profile count without depending on a working diary page', async (t) => {
  const requests = mockPages(t, {
    '/rubylu/': profile(135),
    '/rubylu/diary/for/2026/': new Response('', { status: 403 })
  });
  assert.equal(await fetchLetterboxdCount('yearlyCount', 2026), 135);
  assert.deepEqual(requests, ['/rubylu/']);
});

test('accepts an explicit zero on the profile at the start of the year', async (t) => {
  mockPages(t, { '/rubylu/': profile(0, 2027) });
  assert.equal(await fetchLetterboxdCount('yearlyCount', 2027), 0);
});

test('parses comma-separated profile counts', async (t) => {
  mockPages(t, { '/rubylu/': profile('1,234') });
  assert.equal(await fetchLetterboxdCount('yearlyCount', 2026), 1234);
});

test('uses the requested year’s diary if the profile still shows the previous year', async (t) => {
  mockPages(t, {
    '/rubylu/': profile(135),
    '/rubylu/diary/for/2027/': diary(1, 2027, 'entry for films')
  });
  assert.equal(await fetchLetterboxdCount('yearlyCount', 2027), 1);
});

test('uses the diary when the profile is challenged or unavailable', async (t) => {
  for (const unavailable of [
    new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
    '<title>Just a moment...</title>',
    new Error('Request timed out')
  ]) {
    const requests = mockPages(t, {
      '/rubylu/': unavailable,
      '/rubylu/diary/for/2026/': diary(135)
    });
    assert.equal(await fetchLetterboxdCount('yearlyCount', 2026), 135);
    assert.deepEqual(requests, ['/rubylu/', '/rubylu/diary/for/2026/']);
    t.mock.restoreAll();
  }
});

test('missing or invalid profile values use the diary instead of becoming zero', async (t) => {
  for (const value of ['', 'unknown', '-1', '12.5', '9007199254740992']) {
    mockPages(t, {
      '/rubylu/': profile(value),
      '/rubylu/diary/for/2026/': diary(135, 2026, 'entries')
    });
    assert.equal(await fetchLetterboxdCount('yearlyCount', 2026), 135);
    t.mock.restoreAll();
  }
});

test('throws when neither source has a count for the requested year', async (t) => {
  mockPages(t, {
    '/rubylu/': profile(135),
    '/rubylu/diary/for/2027/': diary(135)
  });
  await assert.rejects(fetchLetterboxdCount('yearlyCount', 2027), /profile:.*diary:/);
});

test('preserves the separate lifetime film count', async (t) => {
  mockPages(t, {
    '/rubylu/films/': '<div id="content-nav"><h1 class="section-heading"><span class="tooltip" title="819 films">Films</span></h1></div>'
  });
  assert.equal(await fetchLetterboxdCount('count', 2026), 819);
});
