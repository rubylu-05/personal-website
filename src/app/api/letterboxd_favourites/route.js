import { unstable_cache } from 'next/cache';
import { fetchLetterboxdFavourites } from '../../../lib/letterboxd-server.js';
import fallbackMovies from '../../../../public/data/movies.json';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Refresh on demand every six hours. Next keeps the last successful snapshot
// when background revalidation fails; the bundled fallback is never cached.
const getLiveFavourites = unstable_cache(
  fetchLetterboxdFavourites,
  ['letterboxd-favourites-v1'],
  { revalidate: 6 * 60 * 60 }
);

export async function GET() {
  let movies;
  let source = 'letterboxd';
  try {
    movies = await getLiveFavourites();
  } catch (error) {
    console.warn('Failed to fetch Letterboxd favourites:', error.message);
    movies = fallbackMovies;
    source = 'fallback';
  }

  return Response.json(movies, {
    headers: {
      'Cache-Control': 'no-store',
      'X-Letterboxd-Source': source
    }
  });
}
