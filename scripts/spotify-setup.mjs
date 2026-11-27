import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// A one-time local authorization flow. Credentials never appear in the URL,
// terminal output, or the public Next.js application.
const origin = 'http://127.0.0.1:43821';
const redirectUri = `${origin}/callback`;
const envPath = fileURLToPath(new URL('../.env.local', import.meta.url));
const nonce = randomBytes(32).toString('hex');
let credentials;
let result = 'Authorization has not completed.';
let finished = false;

function page(body) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect the Spotify widget</title><style>body{font:16px system-ui;max-width:560px;margin:60px auto;padding:24px;line-height:1.6}label,input{display:block}input{width:100%;box-sizing:border-box;padding:12px;margin:6px 0 20px;font:inherit}button{font:inherit;padding:12px 20px;cursor:pointer}</style><main>${body}</main></html>`;
}

function matchesNonce(value) {
  return typeof value === 'string' && value.length === nonce.length
    && timingSafeEqual(Buffer.from(value), Buffer.from(nonce));
}

async function saveCredentials(token) {
  let content = await readFile(envPath, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  for (const [key, value] of Object.entries({
    SPOTIFY_CLIENT_ID: credentials.clientId,
    SPOTIFY_CLIENT_SECRET: credentials.clientSecret,
    SPOTIFY_REFRESH_TOKEN: token
  })) {
    const line = `${key}=${JSON.stringify(value)}`;
    const pattern = new RegExp(`^${key}=.*$`, 'm');
    content = pattern.test(content) ? content.replace(pattern, () => line)
      : `${content.trimEnd()}\n${line}\n`;
  }
  await writeFile(envPath, content, { mode: 0o600 });
  await chmod(envPath, 0o600);
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.spotify.com; frame-ancestors 'none'");
  if (req.headers.host !== '127.0.0.1:43821') {
    res.writeHead(403).end('Invalid host');
    return;
  }
  const url = new URL(req.url, origin);
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.setHeader('Referrer-Policy', 'same-origin');
      res.end(page(`<h1>Connect the Spotify widget</h1><p>This local setup requests only your current song and recently played tracks. Credentials are saved in this website’s ignored <code>.env.local</code> file.</p><form method="post" action="/authorize"><input type="hidden" name="nonce" value="${nonce}"><label>Client ID<input name="clientId" required autocomplete="off"></label><label>Client secret<input name="clientSecret" type="password" required autocomplete="off"></label><button>Connect Spotify</button></form>`));
    } else if (req.method === 'POST' && url.pathname === '/authorize' && !finished) {
      if (req.headers.origin !== origin) {
        res.writeHead(403).end('Invalid origin');
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) throw new Error('Request too large');
      }
      const form = new URLSearchParams(body);
      if (!matchesNonce(form.get('nonce'))) {
        res.writeHead(403).end('Invalid setup session');
        return;
      }
      const clientId = form.get('clientId')?.trim();
      const clientSecret = form.get('clientSecret')?.trim();
      if (!/^[a-f0-9]{32}$/i.test(clientId || '') || !/^[a-f0-9]{32}$/i.test(clientSecret || '')) {
        res.writeHead(400).end('Enter the Client ID and client secret shown in the Spotify dashboard.');
        return;
      }
      credentials = { clientId, clientSecret };
      const params = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        state: nonce,
        scope: 'user-read-currently-playing user-read-recently-played'
      });
      res.writeHead(303, { Location: `https://accounts.spotify.com/authorize?${params}` }).end();
    } else if (req.method === 'GET' && url.pathname === '/callback' && !finished) {
      if (!credentials || !matchesNonce(url.searchParams.get('state'))) {
        res.writeHead(403).end('Invalid authorization state. Restart setup.');
        return;
      }
      if (url.searchParams.has('error') || !url.searchParams.get('code')) {
        result = 'Spotify authorization was declined. No credentials were saved.';
      } else {
        const response = await fetch('https://accounts.spotify.com/api/token', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: redirectUri }),
          signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw new Error('Spotify could not complete authorization. Restart setup.');
        const tokens = await response.json();
        if (!tokens.refresh_token) throw new Error('Spotify did not return a refresh token. Restart setup.');
        await saveCredentials(tokens.refresh_token);
        result = 'Connected. Spotify credentials were saved privately in .env.local. You can close this tab and stop the setup command.';
        console.log('Spotify authorization completed. Credentials saved privately in .env.local.');
      }
      credentials = undefined;
      finished = true;
      res.writeHead(303, { Location: '/result' }).end();
    } else if (req.method === 'GET' && url.pathname === '/result') {
      res.end(page(`<h1>Spotify setup</h1><p>${result}</p>`));
    } else {
      res.writeHead(404).end('Not found');
    }
  } catch {
    // Never echo upstream responses, request URLs, or credentials.
    res.writeHead(500).end(page('<h1>Setup could not finish</h1><p>Restart this command and try connecting again. No credentials have been printed.</p>'));
    console.error('Spotify setup failed. Restart setup to retry.');
  }
});

server.listen(43821, '127.0.0.1', () => {
  console.log(`Open ${origin} and enter the app credentials from your Spotify developer dashboard.`);
  console.log(`Register this exact redirect URI in Spotify: ${redirectUri}`);
});
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? 'Port 43821 is in use. Stop the other setup process and retry.' : 'Could not start the local setup server.');
  process.exitCode = 1;
});
