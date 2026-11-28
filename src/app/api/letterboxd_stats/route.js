import { unstable_cache } from 'next/cache';
import { withLetterboxdFallbacks } from '../../../lib/letterboxd.js';
import { createLetterboxdStatsCache } from '../../../lib/letterboxd-stats-cache.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Cache successful counts separately. Failed refreshes retain the last success;
// fallback numbers never enter the cache. The year is part of the cache key.
const getLiveStats = createLetterboxdStatsCache(unstable_cache);

export async function GET() {
  const year = new Date().getFullYear();
  const fields = ['count', 'yearlyCount'];
  const results = await getLiveStats(year);
  const stats = {};
  const sources = {};

  results.forEach((result, index) => {
    const field = fields[index];
    if (result.status === 'fulfilled') {
      stats[field] = result.value;
      sources[field] = 'letterboxd';
    } else {
      sources[field] = 'fallback';
      console.warn(`Failed to fetch Letterboxd ${field}:`, result.reason?.message);
    }
  });

  return Response.json({ ...withLetterboxdFallbacks(stats), sources, year });
}
