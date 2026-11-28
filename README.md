## [rubylu.dev](https://www.rubylu.dev/)

![Screenshot](public/images/screenshots/light.png)

A personal website showcasing my professional history, passion projects, and personal interests.

- **Framework**: Next.js
- **Styling**: Tailwind CSS
- **Deployment**: Vercel
- **APIs & Services Integrated**:
  - Letterboxd RSS feed (for recently watched movie data)
  - Public Letterboxd list and film pages (for automatically synced favourite movies)
  - Spotify Web API (for current and recently played music)
  - Deezer API (for music artist images)
  - Nodemailer (to email recommendations)

Favourite Movies follows [20 favourites on Letterboxd](https://letterboxd.com/rubylu/list/20-favourites/), displaying up to 20 films in list order. The server reads the public list and film-page poster metadata without API credentials, and caches complete results for six hours. After that, the next visit triggers a background refresh; failed refreshes retain the last successful list. `public/data/movies.json` is a fallback snapshot for when no cached result is available, so normal list changes only need to be made on Letterboxd.

Run `npm run test:letterboxd` to check the public-page parsers and failure handling.

The About page caches Letterboxd counts for one hour. If Letterboxd blocks Vercel from reading the profile and yearly diary, the server calculates this year's entries from the live unfiltered diary total minus a verified count of entries from earlier years. New logs and rewatches update automatically.

Vercel calls `/api/letterboxd_stats` daily during the 12:00 UTC hour, even without site visitors. At the start of a new year, the unfiltered diary page contains the complete current year, letting the server derive and save that year's baseline automatically. Baselines are cached separately by year in Next.js's persistent Data Cache, refreshed daily when the sources allow it, and retained when refreshes fail. The checked-in snapshot seeds its recorded year; subsequent years need no command or redeploy. The scheduled endpoint is the same read-only public endpoint used by the About page and requires no additional credentials.

`npm run sync:letterboxd-stats` remains a recovery tool if the cache is manually cleared after the year's entries exceed the first diary page, or if you edit older diary entries while the profile is blocked. Run it locally and redeploy in those exceptional cases. The command preserves the existing snapshot if verification fails.

### Spotify widget

The widget reads `/api/spotify`, which keeps Spotify credentials on the server and returns only song metadata. It shows the current song, or the most recently played song when there is no active player. Server and CDN caching limit upstream requests; visible browser tabs refresh every 30 seconds.

To connect or renew the account:

1. Create a Web API app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard) with the redirect URI `http://127.0.0.1:43821/callback`.
2. Run `npm run setup:spotify`, open the printed local address, and enter the app's Client ID and client secret. Authorize the two read-only scopes: `user-read-currently-playing` and `user-read-recently-played`.
3. The setup saves `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, and `SPOTIFY_REFRESH_TOKEN` in the ignored `.env.local` file without printing secrets. Stop the setup command after connecting and restart the development server.
4. Set the same three variables in the Vercel project's server environment and redeploy. Never prefix them with `NEXT_PUBLIC_` or commit them.

The developer app owner needs Spotify Premium. This app's dashboard currently specifies a 180-day refresh-token lifetime; repeat setup and update Vercel when reauthorization is needed. Access can be revoked from [Spotify's connected apps](https://www.spotify.com/account/apps/).

Run `npm run test:spotify` to verify current/paused/recent track behavior, token renewal, caching, and rate-limit handling.
