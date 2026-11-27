const API_ROOT = 'https://api.spotify.com/v1/';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const CACHE_MS = 30_000;

export class SpotifyError extends Error {
  constructor(message, status = 503, retryAfter = 30) {
    super(message);
    this.name = 'SpotifyError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function normalizeTrack(track) {
  if (!track?.name || track.type !== 'track') return null;
  return {
    name: track.name,
    artist: (track.artists || []).map(artist => artist.name).filter(Boolean).join(', '),
    album: track.album?.name || '',
    image: track.album?.images?.find(image => image.width === 300)?.url
      || track.album?.images?.[0]?.url || null,
    url: track.external_urls?.spotify || null
  };
}

// Kept on the server: only normalized public song metadata leaves this module.
export function createSpotifyClient({ fetchImpl = fetch, now = Date.now, env = process.env } = {}) {
  let accessToken;
  let expiresAt = 0;
  let tokenRequest;
  let trackRequest;
  let cachedResult;
  let cachedAt = 0;
  let retryAt = 0;
  let lastError;
  let refreshToken = env.SPOTIFY_REFRESH_TOKEN;

  async function request(url, options) {
    let response;
    try {
      response = await fetchImpl(url, { ...options, cache: 'no-store', signal: AbortSignal.timeout(8000) });
    } catch {
      throw new SpotifyError('Spotify is temporarily unavailable.');
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'));
      throw new SpotifyError('Spotify request limit reached.', 429, Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60);
    }
    return response;
  }

  async function getAccessToken() {
    if (accessToken && now() < expiresAt) return accessToken;
    if (tokenRequest) return tokenRequest;
    tokenRequest = (async () => {
      if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET || !refreshToken) {
        throw new SpotifyError('Spotify is not configured.');
      }
      const response = await request(TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken })
      });
      if (!response.ok) throw new SpotifyError('Spotify authorization needs to be renewed.');
      const data = await response.json();
      if (!data.access_token) throw new SpotifyError('Spotify authorization needs to be renewed.');
      accessToken = data.access_token;
      expiresAt = now() + Math.max(0, (Number(data.expires_in) || 3600) - 60) * 1000;
      if (data.refresh_token) refreshToken = data.refresh_token;
      return accessToken;
    })();
    try {
      return await tokenRequest;
    } finally {
      tokenRequest = undefined;
    }
  }

  async function get(path, canRetry = true) {
    const token = await getAccessToken();
    const response = await request(`${API_ROOT}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 401 && canRetry) {
      accessToken = undefined;
      return get(path, false);
    }
    if (!response.ok) throw new SpotifyError('Spotify listening data is unavailable.');
    if (response.status === 204) return null;
    return response.json();
  }

  async function loadTrack() {
    const current = await get('me/player/currently-playing');
    const currentTrack = normalizeTrack(current?.item);
    if (currentTrack) return { nowplaying: current.is_playing === true, track: currentTrack };
    const recent = await get('me/player/recently-played?limit=1');
    return { nowplaying: false, track: normalizeTrack(recent?.items?.[0]?.track) };
  }

  return {
    async getNowPlaying() {
      if (now() < retryAt) throw lastError;
      if (cachedResult && now() - cachedAt < CACHE_MS) return cachedResult;
      if (trackRequest) return trackRequest;
      trackRequest = (async () => {
        try {
          const result = await loadTrack();
          cachedResult = result;
          cachedAt = now();
          return result;
        } catch (error) {
          lastError = error instanceof SpotifyError ? error : new SpotifyError('Spotify listening data is unavailable.');
          retryAt = now() + lastError.retryAfter * 1000;
          throw lastError;
        }
      })();
      try {
        return await trackRequest;
      } finally {
        trackRequest = undefined;
      }
    }
  };
}

const spotify = createSpotifyClient();
export const fetchSpotifyNowPlaying = () => spotify.getNowPlaying();
