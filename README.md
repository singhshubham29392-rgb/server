# Netfix backend

## Architecture

- Flutter app package ID: `in.asrvtech.db`
- Node.js API: Vercel serverless function in `api/index.js`
- Email/password authentication: Firebase Authentication
- Titles, configuration, favorites, and watch progress: Firebase Realtime Database (RTDB)
- Playback: VidRift embed routes from `https://vidrift.net/` plus official YouTube
  trailers from TMDB; the server does not use separate movie, series, anime, or
  scraping source URLs

## Embed frame

The app's inline player loads `GET /frame?src=<embed-url>&start=<seconds>` from this
server. It is a small HTTPS page hosted on the Vercel domain that frames only
allowlisted providers (VidRift, YouTube, Vimeo). Loading a real HTTPS page instead of
a `data:`/`loadDataWithBaseURL` document gives the iframe a proper origin, referrer,
and cookies, so YouTube trailers and VidRift movies actually play inside the app
WebView. `/play/:id` and `/details/:id` also return a ready-to-use `frameUrl`.

## Vercel deployment

This repository root is the server root (it contains `vercel.json`). Import the GitHub
repository in Vercel with **Root Directory** left empty / `./`. Vercel detects
`vercel.json`; the Node.js build command is `npm install` and no separate output
directory is needed.

Add these Vercel Environment Variables for Production and Preview as needed:

- `FIREBASE_WEB_API_KEY`: first client's `current_key` in `android/app/google-services.json`
- `TMDB_API_KEY`: TMDB API key used to fetch real cast, metadata, and official trailers
- `FIREBASE_SERVICE_ACCOUNT_JSON`: entire Firebase Admin service-account JSON, kept as a secret
- `ADMIN_EMAIL`: `singhshubham29392@gmail.com`
- `IMPORT_ON_START`: `0`
- `CORS_ORIGIN`: `*` for the native mobile client
- `PUBLIC_BASE_URL` (optional): forces the public origin used in `frameUrl`, e.g.
  `https://server-beta-rose.vercel.app`

Deploy, then verify `/health` and `/frame?src=https://www.youtube.com/embed/dQw4w9WgXcQ`.
On cold start, the API initializes RTDB defaults and assigns the admin claim to the
Firebase Auth user for `ADMIN_EMAIL` if that user exists.

## Firebase setup

Enable Email/Password under Firebase Authentication and create the admin user before
first deployment. The admin Auth account was created and the `admin` custom claim was
set for this project. Direct client access to RTDB is not needed; the server uses
Firebase Admin credentials.

The file `google-services.json` configures the Android client. It is not the Admin
service-account key. Never commit or package the service-account JSON. Rotate the key
after configuring Vercel.

## API

Public endpoints are `/`, `/health`, `/frame`, `/catalog`, `/details/:id`, `/play/:id`,
`/auth/login`, and `/auth/register`. User endpoints `/library`, `/favorite`, and
`/progress` require a Firebase ID token as a Bearer token. `/admin/*` routes require
the admin custom claim.

The Flutter app's `AppState.defaultApiUrl` points to the deployed Vercel URL
(`https://server-beta-rose.vercel.app`) and can be overridden with
`--dart-define=API_URL=...` when building.
