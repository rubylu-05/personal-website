import snapshot from './letterboxd-diary-baseline.js';
import { fetchLetterboxdCount, fetchLetterboxdDiaryBaseline } from './letterboxd-server.js';

export function createLetterboxdStatsCache(cache) {
  // The year is an argument, so each year retains its own verified baseline.
  // A failed background refresh leaves the last successful value intact.
  // Next includes callback.toString() in its key. A bound callback keeps that
  // part stable across builds; the explicit key versions the stored baseline.
  const getBaseline = cache(fetchLetterboxdDiaryBaseline.bind(null), ['letterboxd-diary-baseline-v1'], { revalidate: 86400 });
  const getCount = cache(
    async (field, year, previousYearsCount) => fetchLetterboxdCount(field, year, { year, previousYearsCount }),
    ['letterboxd-live-counts-v4'],
    { revalidate: 3600 }
  );

  return async (year) => {
    const lifetime = getCount('count', year, null);
    const yearly = (async () => {
      let baseline = snapshot.year === year ? snapshot : null;
      if (!baseline) {
        try {
          baseline = await getBaseline(year);
        } catch (error) {
          console.warn(`Could not initialize Letterboxd baseline for ${year}:`, error.message);
        }
      }
      // Resolve this outside getCount: Next.js bypasses nested unstable_cache
      // reads, which would lose the saved January baseline later in the year.
      return getCount('yearlyCount', year, baseline?.previousYearsCount ?? null);
    })();
    return Promise.allSettled([lifetime, yearly]);
  };
}
