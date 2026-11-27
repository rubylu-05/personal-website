import { fetchSpotifyNowPlaying, SpotifyError } from '@/lib/spotify-server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    return Response.json(await fetchSpotifyNowPlaying(), {
      headers: { 'Cache-Control': 'public, max-age=0, s-maxage=30' }
    });
  } catch (error) {
    const limited = error instanceof SpotifyError && error.status === 429;
    // Never expose credentials or upstream response bodies to site visitors.
    console.error('Spotify widget:', error instanceof SpotifyError ? error.message : 'Request failed.');
    return Response.json({ nowplaying: false, track: null, error: 'Music data is temporarily unavailable.' }, {
      status: limited ? 429 : 503,
      headers: {
        'Cache-Control': 'no-store',
        'Retry-After': String(error instanceof SpotifyError ? error.retryAfter : 30)
      }
    });
  }
}
