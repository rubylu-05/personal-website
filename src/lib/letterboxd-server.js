import * as cheerio from 'cheerio';
import { Impit } from 'impit';
import diaryBaseline from './letterboxd-diary-baseline.js';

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

function profileYearlyCount($, year) {
  const value = $(`.profile-statistic a[href="/${USERNAME}/diary/for/${year}/"] .value`).text().trim();
  const count = /^[\d,]+$/.test(value) ? extractCount(value) : null;
  if (!isValidCount(count, 'yearlyCount')) {
    throw new Error(`Profile statistic for ${year} was missing or invalid`);
  }
  return count;
}

function diaryTotal($) {
  const tooltip = $('#content-nav .section-heading .tooltip');
  const label = (tooltip.attr('title') ?? tooltip.attr('data-original-title'))?.trim();
  const match = label?.match(/^([\d,]+)\s+films?$/i);
  const count = match ? extractCount(match[1]) : null;
  if (!isValidCount(count, 'yearlyCount')) throw new Error('Diary total was missing or invalid');
  return count;
}

function readDiaryPage($) {
  const total = diaryTotal($);
  const rows = $('.diary-entry-row').toArray();
  const ids = new Set();
  const years = rows.map(row => {
    const id = $(row).attr('data-viewing-id');
    const date = $(row).find('a.daydate').attr('href');
    const match = date?.match(new RegExp(`^/${USERNAME}/diary/films/for/(\\d{4})/\\d{2}/\\d{2}/$`));
    if (!id || ids.has(id) || $(row).attr('data-owner') !== USERNAME || !match) {
      throw new Error('Diary contained an invalid or duplicate entry');
    }
    ids.add(id);
    return Number(match[1]);
  });
  if (rows.length > total || (total > 0 && !rows.length)
    || years.some((value, index) => index > 0 && value > years[index - 1])) {
    throw new Error('Diary entries were incomplete or out of order');
  }
  return { total, years, hasMore: $('.pagination a.next').length > 0 };
}

function completeYearlyCount({ total, years }, year) {
  return years.length === total || years.at(-1) < year
    ? years.filter(value => value === year).length
    : null;
}

// In January the unfiltered first page includes the previous year, so we can
// establish the new baseline even when Cloudflare blocks the profile. Never
// derive a baseline from an incomplete year or from the baseline it replaces.
export async function fetchLetterboxdDiaryBaseline(year) {
  const diary = readDiaryPage(cheerio.load(await fetchPage(`${USERNAME}/diary/`)));
  if (diary.years.some(value => value > year)) {
    throw new Error('Cannot derive a historical baseline from future-dated entries');
  }
  let yearlyCount = completeYearlyCount(diary, year);
  if (yearlyCount === null) {
    yearlyCount = profileYearlyCount(cheerio.load(await fetchPage(`${USERNAME}/`)), year);
    const confirmedTotal = diaryTotal(cheerio.load(await fetchPage(`${USERNAME}/diary/`)));
    if (diary.total !== confirmedTotal || diary.total < yearlyCount) {
      throw new Error('Diary changed while reading the baseline; retry the sync');
    }
  }
  return { year, previousYearsCount: diary.total - yearlyCount, verifiedAt: new Date().toISOString() };
}

async function fetchYearlyCountFromDiaryTotal(year, baseline) {
  const diary = readDiaryPage(cheerio.load(await fetchPage(`${USERNAME}/diary/`)));
  const { total, years, hasMore } = diary;

  // When the entire year fits on page one, count dated entries directly. This
  // also handles January and explicit zero counts without last year's baseline.
  const completeCount = completeYearlyCount(diary, year);
  if (completeCount !== null) return completeCount;

  // The unfiltered diary is accessible from Vercel even when filtered pages
  // and pagination are challenged. Earlier years form a fixed baseline; each
  // new current-year entry (including a rewatch) increases the live total.
  // The route supplies the current year's persisted baseline.
  if (baseline?.year !== year || !isValidCount(baseline.previousYearsCount, 'yearlyCount')
    || years.some(value => value !== year) || !hasMore) {
    throw new Error(`A verified diary baseline for ${year} is required`);
  }
  const count = total - baseline.previousYearsCount;
  if (count < years.length) throw new Error('Diary total conflicts with the historical baseline');
  return count;
}

async function fetchYearlyCount(year, baseline) {
  const errors = [];
  try {
    const $ = cheerio.load(await fetchPage(`${USERNAME}/`));
    // Read the same statistic shown on the profile. Match the year in its link
    // so a cached profile from December cannot supply last year's count in January.
    return profileYearlyCount($, year);
  } catch (error) {
    errors.push(`profile: ${error.message}`);
  }

  // Public pages can fail independently; try another live source before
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

  try {
    return await fetchYearlyCountFromDiaryTotal(year, baseline);
  } catch (error) {
    errors.push(`diary-total: ${error.message}`);
  }

  throw new Error(`Failed to fetch Letterboxd yearlyCount (${errors.join('; ')})`);
}

export async function fetchLetterboxdCount(field, year, baseline = diaryBaseline) {
  if (field === 'yearlyCount') return fetchYearlyCount(year, baseline);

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
