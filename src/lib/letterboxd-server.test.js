import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Impit } from 'impit';
import { fetchLetterboxdCount, fetchLetterboxdFavourites } from './letterboxd-server.js';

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
