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
