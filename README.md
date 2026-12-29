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

## Watch Together (rooms)

Watch Together rooms reuse this backend: Firebase Auth identifies each user, and
room state is stored in Realtime Database under `rooms/<CODE>`. Every room
mutation (commands, join, leave, kick, host transfer, lock, expiry sweep) runs in a
server-side RTDB transaction in `server.js`, using the pure state machine in
`room_engine.js`. The Flutter app never writes room data directly.

Apply `database.rules.json` to the Realtime Database so direct client access is
blocked and only the Admin SDK can read/write:

```json
{ "rules": { ".read": false, ".write": false } }
```

Room capacity defaults to 10 and is configurable with `ROOM_MAX_PARTICIPANTS`.
A room stays open even when it is empty or everyone leaves. Only the host can
close (end) a room; anyone with the room code can join until then (unless the
host locked the room or it is full). Other optional tuning variables:
`ROOM_HOST_GRACE_MS` (host transfer grace, default 15s), `ROOM_OFFLINE_MS`
(heartbeat offline age, default 12s), `ROOM_PARTICIPANT_TTL_MS` (stale member
cleanup, default 60s), `ROOM_BUFFER_TIMEOUT_SEC` (pause-on-buffer timeout,
default 10s), `ROOM_ENDED_RETENTION_MS` (ended room retention, default 1h).

### Room endpoints (Bearer Firebase ID token required)

- `POST /rooms` - create room (`mediaId`, optional `episodeUrl`, `episodeLabel`,
  `durationSeconds`, `displayName`, `poster`, `kind`). Validates title access.
- `POST /rooms/join` - join by `code` + `displayName`; re-validates title access,
  lock, capacity and ended state. Rate limited.
- `GET /rooms/:code/state` - snapshot + deltas (`eventSince`, `chatSince`,
  `activitySince`), presence heartbeat, and room sweep (host grace transfer and
  stale participant cleanup).
- `POST /rooms/:code/command` - playback command with `eventId`,
  `expectedVersion`, `action` (`start`, `play`, `pause`, `seek`, `skipForward`,
  `skipBackward`, `setRate`, `setControlMode`) and optional `position`, `rate`,
  `controlMode`, `reason`.
- `POST /rooms/:code/status` - presence status (`ready`/`loading`/`buffering`)
  and optional `durationSeconds` for media-version mismatch detection.
- `POST /rooms/:code/leave`, `/end`, `/lock`, `/settings`, `/kick`,
  `/transfer`, `/chat`, `/react`.
- `GET /invite/:code` - public HTML invite page that shows only the room code
  (no tokens or private video URLs).
- `POST /admin/rooms/cleanup` - admin-only cleanup of ended rooms.

Room state stores `roomId`, `mediaId`, `hostId`, `playbackStatus`,
`positionSeconds`, `playbackRate`, `updatedAtServer`, `stateVersion`,
`lastActorId` and `controlMode`. Clients compute the expected playing position
from the server timestamp and an estimated clock offset. Duplicate event IDs are
ignored, stale absolute commands return `409 STALE_STATE` with a fresh snapshot,
and relative +/-10 second skips are computed from the server's latest position.
Because Vercel serverless functions cannot keep WebSockets open, clients poll
`/state` about every 1.2 seconds; trade-off is roughly 1 second propagation delay
for remote controls with no new infrastructure. Host-only mode, lock, capacity
and title access are enforced server-side. Rate limits use
`rateLimits/<uid>/<bucket>` in RTDB.

### Tests

```bash
npm test    # room_engine tests + live route tests
```
