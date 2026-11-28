import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Impit } from 'impit';
import { fetchLetterboxdCount, fetchLetterboxdFavourites, fetchLetterboxdDiaryBaseline } from './letterboxd-server.js';
import baseline from './letterboxd-diary-baseline.js';
import { createLetterboxdStatsCache } from './letterboxd-stats-cache.js';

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

const diaryPage = (total, years) => `
  <div id="content-nav"><h1 class="section-heading"><span class="tooltip" title="${total} films">Diary</span></h1></div>
  <table>${years.map((year, index) => `
    <tr class="diary-entry-row" data-owner="rubylu" data-viewing-id="${index}" data-production-uid="film:123">
      <td><a class="daydate" href="/rubylu/diary/films/for/${year}/01/01/">1</a></td>
    </tr>`).join('')}</table>
  ${Number(String(total).replaceAll(',', '')) > years.length ? '<div class="pagination"><a class="next" href="/rubylu/diary/films/page/2/">Older</a></div>' : ''}`;

function mockBlockedYearlyPages(t, year, page) {
  return mockPages(t, {
    '/rubylu/': new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
    [`/rubylu/diary/for/${year}/`]: '<title>Just a moment...</title>',
    '/rubylu/diary/': page
  });
}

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

test('uses the live diary total when Cloudflare blocks yearly pages, and reflects new logs', async (t) => {
  for (const expected of [153, 154, 152, 1234]) {
    const total = (baseline.previousYearsCount + expected).toLocaleString('en-US');
    const requests = mockBlockedYearlyPages(t, baseline.year, diaryPage(total, Array(50).fill(baseline.year)));
    assert.equal(await fetchLetterboxdCount('yearlyCount', baseline.year), expected);
    assert.deepEqual(requests, ['/rubylu/', `/rubylu/diary/for/${baseline.year}/`, '/rubylu/diary/']);
    t.mock.restoreAll();
  }
});

test('counts small yearly diaries, rewatches, and confirmed zero without a new-year baseline', async (t) => {
  const year = baseline.year + 1;
  for (const [total, years, expected] of [
    [0, [], 0],
    [2, [year, year], 2],
    [475, [year, year, year - 1], 2],
    [475, [year - 1, year - 1], 0]
  ]) {
    mockBlockedYearlyPages(t, year, diaryPage(total, years));
    assert.equal(await fetchLetterboxdCount('yearlyCount', year), expected);
    t.mock.restoreAll();
  }
});

test('rejects challenged, malformed, incomplete, or inconsistent diaries', async (t) => {
  const year = baseline.year;
  const valid = diaryPage(baseline.previousYearsCount + 153, [year, year]);
  for (const page of [
    new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
    '<title>Just a moment...</title>',
    '<html>No diary</html>',
    ...['-1', '12.5', 'unknown'].map(total => diaryPage(total, [])),
    diaryPage(475, []),
    diaryPage(1, [year, year]),
    diaryPage(475, [year - 1, year]),
    diaryPage(baseline.previousYearsCount + 1, [year, year]),
    valid.replace('data-viewing-id="1"', 'data-viewing-id="0"'),
    valid.replace('data-owner="rubylu"', 'data-owner="someone-else"'),
    valid.replace('class="daydate"', 'class="unknown"'),
    valid.replace('class="next"', 'class="unknown"')
  ]) {
    mockBlockedYearlyPages(t, year, page);
    await assert.rejects(fetchLetterboxdCount('yearlyCount', year), /profile:.*diary:.*diary-total:/);
    t.mock.restoreAll();
  }
});

test('does not apply a previous year’s baseline to a new year', async (t) => {
  const year = baseline.year + 1;
  mockBlockedYearlyPages(t, year, diaryPage(525, Array(50).fill(year)));
  await assert.rejects(fetchLetterboxdCount('yearlyCount', year), /verified diary baseline/);
});

test('refreshes a large yearly diary baseline from direct sources and refuses a blocked profile', async (t) => {
  mockPages(t, { '/rubylu/': profile(153), '/rubylu/diary/': diaryPage(475, [2026]) });
  assert.equal((await fetchLetterboxdDiaryBaseline(2026)).previousYearsCount, 322);
  t.mock.restoreAll();
  const requests = mockBlockedYearlyPages(t, 2026, diaryPage(475, [2026]));
  await assert.rejects(fetchLetterboxdDiaryBaseline(2026), /Cloudflare challenge/);
  assert.deepEqual(requests, ['/rubylu/diary/', '/rubylu/']);
});

test('initializes a new-year baseline from the unfiltered diary despite a blocked profile', async (t) => {
  const year = baseline.year + 1;
  for (const [total, years, expected] of [
    [475, [year - 1, year - 1], 475],
    [477, [year, year, year - 1], 475],
    [0, [], 0],
    [2, [year, year], 0]
  ]) {
    const requests = mockBlockedYearlyPages(t, year, diaryPage(total, years));
    const result = await fetchLetterboxdDiaryBaseline(year);
    assert.equal(result.year, year);
    assert.equal(result.previousYearsCount, expected);
    assert.deepEqual(requests, ['/rubylu/diary/']);
    t.mock.restoreAll();
  }
});

test('does not turn future-dated entries or a changed diary into a baseline', async (t) => {
  mockPages(t, { '/rubylu/diary/': diaryPage(477, [2027, 2026, 2025]) });
  await assert.rejects(fetchLetterboxdDiaryBaseline(2026), /future-dated/);
  t.mock.restoreAll();
  const pages = { '/rubylu/': profile(153), '/rubylu/diary/': diaryPage(475, [2026]) };
  t.mock.method(Impit.prototype, 'fetch', async (url) => {
    const path = new URL(url).pathname;
    if (path === '/rubylu/') pages['/rubylu/diary/'] = diaryPage(476, [2026]);
    return new Response(pages[path]);
  });
  await assert.rejects(fetchLetterboxdDiaryBaseline(2026), /changed while reading/);
});

// Exercise the cache contract: expiring counts, retaining successful baselines
// on refresh failures, and forbidding the nested cache reads Next.js bypasses.
function persistentTestCache() {
  let now = 0;
  const insideCache = new AsyncLocalStorage();
  const records = new Map();
  return {
    advance: seconds => { now += seconds; },
    cache: (fetchValue, keyParts, { revalidate }) => async (...args) => {
      assert.ok(!insideCache.getStore(), 'Baseline reads must not be nested in the count cache');
      const key = JSON.stringify([fetchValue.toString(), keyParts, args]);
      const previous = records.get(key);
      if (previous && now - previous.at < revalidate) return previous.value;
      try {
        const value = await insideCache.run(true, () => fetchValue(...args));
        records.set(key, { value, at: now });
        return value;
      } catch (error) {
        if (previous) return previous.value;
        throw error;
      }
    }
  };
}

test('retains January baselines beyond 50 entries and rolls over automatically again the next year', async (t) => {
  const year = baseline.year + 1;
  const pages = {
    '/rubylu/': '<title>Just a moment...</title>',
    [`/rubylu/diary/for/${year}/`]: '<title>Just a moment...</title>',
    [`/rubylu/diary/for/${year + 1}/`]: '<title>Just a moment...</title>',
    '/rubylu/films/': '<div id="content-nav"><h1 class="section-heading"><span class="tooltip" title="839 films">Films</span></h1></div>',
    '/rubylu/diary/': diaryPage(477, [year, year, year - 1])
  };
  mockPages(t, pages);
  const clock = persistentTestCache();
  let stats = createLetterboxdStatsCache(clock.cache);
  assert.deepEqual((await stats(year)).map(result => result.value), [839, 2]);

  // A correction to an older entry while January is still visible is captured.
  clock.advance(86401);
  pages['/rubylu/diary/'] = diaryPage(478, [year, year, year - 1]);
  assert.equal((await stats(year))[1].value, 2);

  clock.advance(30 * 86400);
  pages['/rubylu/diary/'] = diaryPage(536, Array(50).fill(year));
  stats = createLetterboxdStatsCache(clock.cache); // New server instance, same persistent cache.
  assert.equal((await stats(year))[1].value, 60);

  // The next year gets its own baseline, not the old year's cached one.
  clock.advance(365 * 86400);
  pages['/rubylu/diary/'] = diaryPage(538, [year + 1, year + 1, year]);
  assert.equal((await stats(year + 1))[1].value, 2);
  clock.advance(30 * 86400);
  pages['/rubylu/diary/'] = diaryPage(596, Array(50).fill(year + 1));
  assert.equal((await stats(year + 1))[1].value, 60);
});

test('throws when no source has a count for the requested year', async (t) => {
  mockPages(t, {
    '/rubylu/': profile(135),
    '/rubylu/diary/for/2027/': diary(135),
    '/rubylu/diary/': '<html>No diary</html>'
  });
  await assert.rejects(fetchLetterboxdCount('yearlyCount', 2027), /profile:.*diary:.*diary-total:/);
});

test('preserves the separate lifetime film count', async (t) => {
  mockPages(t, {
    '/rubylu/films/': '<div id="content-nav"><h1 class="section-heading"><span class="tooltip" title="819 films">Films</span></h1></div>'
  });
  assert.equal(await fetchLetterboxdCount('count', 2026), 819);
});

const favouritesPath = '/rubylu/list/20-favourites/';
const fly = { title: 'The Fly', year: '1986', slug: 'the-fly-1986' };
const vampire = { title: 'Let the Right One In', year: '2008', slug: 'let-the-right-one-in' };
const posterUrl = slug => `https://a.ltrbxd.com/resized/film-poster/${slug}-0-600-0-900-crop.jpg`;

// Representative server HTML: list images are placeholders, and film posters
// are in JSON-LD wrapped in CDATA comments, not the landscape og:image.
function favouritesList(films, count = films.length) {
  return `<meta property="og:url" content="https://letterboxd.com${favouritesPath}">
    <meta name="description" content="A list of ${count} films compiled on Letterboxd.">
    <ul class="poster-list">${films.map(film => `
      <li class="posteritem"><div data-item-slug="${film.slug}"
        data-item-link="/film/${film.slug}/"
        data-item-name="${film.title} (${film.year})">
        <img src="https://s.ltrbxd.com/static/img/empty-poster.png">
      </div></li>`).join('')}</ul>`;
}

function filmPage(slug) {
  return `<meta property="og:image" content="https://a.ltrbxd.com/backdrop.jpg">
    <script type="application/ld+json">/* <![CDATA[ */
      ${JSON.stringify({ '@type': 'Movie', image: posterUrl(slug) })}
    /* ]]> */</script>`;
}

test('syncs list order, titles, years, exact film links, and portrait posters', async (t) => {
  mockPages(t, {
    [favouritesPath]: favouritesList([vampire, fly]),
    '/film/let-the-right-one-in/': filmPage(vampire.slug),
    '/film/the-fly-1986/': filmPage(fly.slug)
  });
  assert.deepEqual(await fetchLetterboxdFavourites(), [vampire, fly].map(film => ({
    title: film.title,
    year: film.year,
    link: `https://letterboxd.com/film/${film.slug}/`,
    image: posterUrl(film.slug)
  })));
});

test('reflects additions, removals, and reordering on a fresh list fetch', async (t) => {
  const pages = {
    [favouritesPath]: favouritesList([fly]),
    '/film/the-fly-1986/': filmPage(fly.slug),
    '/film/let-the-right-one-in/': filmPage(vampire.slug)
  };
  mockPages(t, pages);
  assert.deepEqual((await fetchLetterboxdFavourites()).map(film => film.title), [fly.title]);
  pages[favouritesPath] = favouritesList([vampire, fly]);
  assert.deepEqual((await fetchLetterboxdFavourites()).map(film => film.title), [vampire.title, fly.title]);
  pages[favouritesPath] = favouritesList([vampire]);
  assert.deepEqual((await fetchLetterboxdFavourites()).map(film => film.title), [vampire.title]);
});

test('limits a larger list to its first 20 films', async (t) => {
  const films = Array.from({ length: 21 }, (_, index) => ({ title: `Film ${index}`, year: '2000', slug: `film-${index}` }));
  const pages = { [favouritesPath]: favouritesList(films) };
  for (const film of films.slice(0, 20)) pages[`/film/${film.slug}/`] = filmPage(film.slug);
  const requests = mockPages(t, pages);
  const movies = await fetchLetterboxdFavourites();
  assert.equal(movies.length, 20);
  assert.deepEqual(movies.map(movie => movie.title), films.slice(0, 20).map(film => film.title));
  assert.ok(!requests.includes('/film/film-20/'));
});

test('accepts an explicitly empty favourites list', async (t) => {
  const requests = mockPages(t, { [favouritesPath]: favouritesList([]) });
  assert.deepEqual(await fetchLetterboxdFavourites(), []);
  assert.deepEqual(requests, [favouritesPath]);
});

test('rejects unavailable, changed, or incomplete lists instead of caching bad data', async (t) => {
  for (const page of [
    new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
    '<title>Just a moment...</title>',
    '<html>Unexpected page</html>',
    favouritesList([], 20),
    favouritesList([fly], 2),
    favouritesList([fly, fly]),
    favouritesList([{ ...fly, year: 'unknown' }]),
    favouritesList([fly]).replace('/film/the-fly-1986/', 'https://example.com/film/the-fly-1986/'),
    new Error('Request timed out')
  ]) {
    const requests = mockPages(t, { [favouritesPath]: page });
    await assert.rejects(fetchLetterboxdFavourites());
    assert.deepEqual(requests, [favouritesPath]);
    t.mock.restoreAll();
  }
});

test('rejects the whole snapshot when a poster fetch fails or contains no valid poster', async (t) => {
  for (const page of [
    new Response('', { status: 503 }),
    '<script type="application/ld+json">invalid json</script>',
    '<meta property="og:image" content="https://a.ltrbxd.com/backdrop.jpg">',
    '<script type="application/ld+json">{"@type":"Movie","image":"javascript:alert(1)"}</script>'
  ]) {
    mockPages(t, {
      [favouritesPath]: favouritesList([fly]),
      '/film/the-fly-1986/': page
    });
    await assert.rejects(fetchLetterboxdFavourites());
    t.mock.restoreAll();
  }
});
