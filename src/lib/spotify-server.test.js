import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSpotifyClient } from './spotify-server.js';

const track = {
  type: 'track', name: 'Last Goodbye',
  artists: [{ name: 'Artist One' }, { name: 'Artist Two' }],
  album: { name: 'An Album', images: [{ width: 640, url: 'large.jpg' }, { width: 300, url: 'medium.jpg' }] },
  external_urls: { spotify: 'https://open.spotify.com/track/example' }
};
const env = { SPOTIFY_CLIENT_ID: 'client-id', SPOTIFY_CLIENT_SECRET: 'client-secret', SPOTIFY_REFRESH_TOKEN: 'refresh-secret' };
const token = () => Response.json({ access_token: 'access-secret', expires_in: 3600 });

function fixture(responses, options = {}) {
  const requests = [];
  let time = 1000;
  const client = createSpotifyClient({
    env, now: () => time, ...options,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      assert.ok(responses.length, `Unexpected request to ${url}`);
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    }
  });
  return { client, requests, advance: ms => { time += ms; } };
}

test('returns current song and artwork without exposing tokens or requesting history', async () => {
  const { client, requests } = fixture([token(), Response.json({ is_playing: true, item: track })]);
  const result = await client.getNowPlaying();
  assert.deepEqual(result, { nowplaying: true, track: {
    name: 'Last Goodbye', artist: 'Artist One, Artist Two', album: 'An Album',
    image: 'medium.jpg', url: 'https://open.spotify.com/track/example'
  } });
  assert.equal(requests.length, 2);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.equal(requests[0].init.body.get('grant_type'), 'refresh_token');
});

test('uses recent history when Spotify has no active player', async () => {
  const { client, requests } = fixture([token(), new Response(null, { status: 204 }), Response.json({ items: [{ track }] })]);
  assert.equal((await client.getNowPlaying()).nowplaying, false);
  assert.ok(requests[2].url.endsWith('recently-played?limit=1'));
});

test('a paused track is last played, and an empty history is an empty result', async () => {
  const paused = fixture([token(), Response.json({ is_playing: false, item: track })]);
  assert.equal((await paused.client.getNowPlaying()).nowplaying, false);
  const empty = fixture([token(), new Response(null, { status: 204 }), Response.json({ items: [] })]);
  assert.deepEqual(await empty.client.getNowPlaying(), { nowplaying: false, track: null });
});

test('podcasts do not replace the music widget or incorrectly animate the last song', async () => {
  const { client } = fixture([token(), Response.json({ is_playing: true, item: { type: 'episode', name: 'Podcast' } }), Response.json({ items: [{ track }] })]);
  const result = await client.getNowPlaying();
  assert.equal(result.track.name, 'Last Goodbye');
  assert.equal(result.nowplaying, false);
});

test('coalesces concurrent visitors and caches songs while reusing the access token', async () => {
  const { client, requests, advance } = fixture([token(), Response.json({ is_playing: true, item: track }), Response.json({ is_playing: false, item: track })]);
  await Promise.all([client.getNowPlaying(), client.getNowPlaying(), client.getNowPlaying()]);
  await client.getNowPlaying();
  assert.equal(requests.length, 2);
  advance(30_000);
  assert.equal((await client.getNowPlaying()).nowplaying, false);
  assert.equal(requests.length, 3);
});

test('refreshes a rejected access token once before retrying the player request', async () => {
  const { client, requests } = fixture([token(), new Response(null, { status: 401 }), token(), Response.json({ is_playing: true, item: track })]);
  assert.equal((await client.getNowPlaying()).nowplaying, true);
  assert.equal(requests.filter(request => request.url.endsWith('/api/token')).length, 2);
});

test('honors Retry-After across requests instead of repeatedly hitting the Spotify quota', async () => {
  const { client, requests, advance } = fixture([token(), new Response(null, { status: 429, headers: { 'Retry-After': '120' } }), Response.json({ is_playing: true, item: track })]);
  await assert.rejects(client.getNowPlaying(), error => error.status === 429 && error.retryAfter === 120);
  advance(60_000);
  await assert.rejects(client.getNowPlaying(), { status: 429 });
  assert.equal(requests.length, 2);
  advance(60_000);
  assert.equal((await client.getNowPlaying()).nowplaying, true);
});

test('does not fabricate last played data or expose upstream error details on failures', async () => {
  for (const response of [Response.json({ error: 'refresh-secret' }, { status: 400 }), new Error('request containing refresh-secret')]) {
    const { client } = fixture([response]);
    await assert.rejects(client.getNowPlaying(), error => !error.message.includes('secret'));
  }
  const { client, requests } = fixture([], { env: {} });
  await assert.rejects(client.getNowPlaying(), /not configured/);
  assert.equal(requests.length, 0);
});
