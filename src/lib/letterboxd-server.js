import * as cheerio from 'cheerio';
import { Impit } from 'impit';

const USERNAME = 'rubylu';
// Match browser TLS/HTTP behavior as well as headers. No login cookies are used.
const client = new Impit({ browser: 'chrome151', timeout: 8000 });

async function fetchPage(path) {
  const response = await client.fetch(`https://letterboxd.com/${path}`, {
    signal: AbortSignal.timeout(8000)
  });

  if (response.headers.get('cf-mitigated') === 'challenge') {
    throw new Error('Letterboxd returned a Cloudflare challenge');
  }
  if (!response.ok) throw new Error(`Letterboxd returned ${response.status}`);

  const html = await response.text();
  if (html.includes('<title>Just a moment...</title>')) {
    throw new Error('Letterboxd returned a Cloudflare challenge');
  }
  return html;
}

function extractCount(value) {
  const match = value?.match(/[\d,]+/);
  return match ? Number.parseInt(match[0].replaceAll(',', ''), 10) : null;
}

function isValidCount(count, field) {
  return Number.isSafeInteger(count) && count >= 0 && (field !== 'count' || count > 0);
}

async function fetchYearlyCount(year) {
  const errors = [];
  try {
    const $ = cheerio.load(await fetchPage(`${USERNAME}/`));
    // Read the same statistic shown on the profile. Match the year in its link
    // so a cached profile from December cannot supply last year's count in January.
    const value = $(`.profile-statistic a[href="/${USERNAME}/diary/for/${year}/"] .value`).text().trim();
    const count = /^[\d,]+$/.test(value) ? extractCount(value) : null;
    if (isValidCount(count, 'yearlyCount')) return count;
    throw new Error(`Profile statistic for ${year} was missing or invalid`);
  } catch (error) {
    errors.push(`profile: ${error.message}`);
  }

  // Either public page can fail independently; try another live source before
  // letting the route use its fallback. Never cache a failed fetch as a success.
  try {
    const $ = cheerio.load(await fetchPage(`${USERNAME}/diary/for/${year}/`));
    const text = $('.filtered-message .ui-block-heading').text().replace(/\s+/g, ' ').trim();
    const match = text.match(new RegExp(`logged ([\\d,]+) entr(?:y|ies)(?: for films)? during ${year}\\b`, 'i'));
    const count = match ? extractCount(match[1]) : null;
    if (isValidCount(count, 'yearlyCount')) return count;
    throw new Error(`Diary count for ${year} was missing or invalid`);
  } catch (error) {
    errors.push(`diary: ${error.message}`);
  }

  throw new Error(`Failed to fetch Letterboxd yearlyCount (${errors.join('; ')})`);
}

export async function fetchLetterboxdCount(field, year) {
  if (field === 'yearlyCount') return fetchYearlyCount(year);

  const $ = cheerio.load(await fetchPage(`${USERNAME}/films/`));
  const heading = $('#content-nav .section-heading');
  const tooltip = heading.find('.tooltip');
  const count = extractCount(tooltip.attr('title'))
    ?? extractCount(tooltip.attr('data-original-title'))
    ?? extractCount(heading.text());

  if (!isValidCount(count, field)) {
    throw new Error(`Valid ${field} was missing from the Letterboxd response`);
  }
  return count;
}

const FAVOURITES_PATH = `${USERNAME}/list/20-favourites/`;
const FAVOURITES_LIMIT = 20;

async function fetchFilmPoster(link) {
  const $ = cheerio.load(await fetchPage(new URL(link).pathname.slice(1)));

  // The poster grid is hydrated in the browser. Movie JSON-LD contains the
  // actual portrait poster; og:image can instead be a landscape backdrop.
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    const json = $(script).text()
      .replace(/^\s*\/\*\s*<!\[CDATA\[\s*\*\/\s*/, '')
      .replace(/\s*\/\*\s*\]\]>\s*\*\/\s*$/, '');
    let metadata;
    try {
      metadata = JSON.parse(json);
    } catch {
      continue;
    }

    if (metadata?.['@type'] === 'Movie'
      && typeof metadata.image === 'string'
      && metadata.image.startsWith('https://a.ltrbxd.com/')) {
      return metadata.image;
    }
  }

  throw new Error(`Letterboxd poster was missing for ${link}`);
}

export async function fetchLetterboxdFavourites() {
  const $ = cheerio.load(await fetchPage(FAVOURITES_PATH));
  const expectedUrl = `https://letterboxd.com/${FAVOURITES_PATH}`;
  const countMatch = $('meta[name="description"]').attr('content')
    ?.match(/^A list of ([\d,]+) films?\b/);
  const count = countMatch ? Number(countMatch[1].replaceAll(',', '')) : null;

  // Reject login/challenge pages and changed markup, but accept an explicitly
  // empty list. Failures must not replace the last successful cached result.
  if ($('meta[property="og:url"]').attr('content') !== expectedUrl
    || !Number.isSafeInteger(count) || count < 0) {
    throw new Error('Letterboxd favourites list metadata was missing or invalid');
  }

  const items = $('.poster-list [data-item-slug]').slice(0, FAVOURITES_LIMIT).toArray();
  if (items.length !== Math.min(count, FAVOURITES_LIMIT)) {
    throw new Error('Letterboxd favourites list was incomplete');
  }

  const entries = items.map(item => {
    const name = $(item).attr('data-item-name')?.match(/^(.+) \((\d{4})\)$/);
    const path = $(item).attr('data-item-link');
    if (!name || !/^\/film\/[a-z0-9-]+\/$/i.test(path ?? '')) {
      throw new Error('Letterboxd favourites contained an invalid film');
    }
    return { title: name[1], year: name[2], link: `https://letterboxd.com${path}` };
  });

  if (new Set(entries.map(movie => movie.link)).size !== entries.length) {
    throw new Error('Letterboxd favourites contained duplicate films');
  }

  // Limit concurrent requests while preserving list order. Only return a
  // complete snapshot, so a failed poster fetch also retains the cached list.
  const movies = [];
  for (let index = 0; index < entries.length; index += 4) {
    const batch = await Promise.all(entries.slice(index, index + 4).map(async movie => ({
      ...movie,
      image: await fetchFilmPoster(movie.link)
    })));
    movies.push(...batch);
  }
  return movies;
}
