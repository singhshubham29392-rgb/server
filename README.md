# Netfix backend

## Architecture

- Flutter app package ID: `in.asrvtech.db`
- Node.js API: Vercel serverless function in `api/index.js`
- Email/password authentication: Firebase Authentication
- Titles, configuration, favorites, and watch progress: Firebase Realtime Database (RTDB)
- Playback: anime and cartoons play from `https://toonix.bond/` (catalog from
  `/movies` and `/tv-shows`, direct streams from the signed hydrax / legacy HLS
  endpoints via `/stream-player`); movies and series use the MovieDeck servers
  (VidRift embeds etc.) plus official YouTube trailers from TMDB

## Embed frame

The app's inline player loads `GET /frame?src=<embed-url>&start=<seconds>` from this
server, or `GET /stream-player?urls=<json-array>` for direct toonix streams. It is a small HTTPS page hosted on the Vercel domain that frames only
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
- `STUN_URLS` (optional): comma-separated STUN URLs for Watch Together voice (default Google/Twilio STUN)
- `TURN_URLS` (optional, required for voice across strict NAT/mobile networks): comma-separated TURN URLs, e.g. `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp`
- `TURN_SECRET` (optional, required with `TURN_URLS`): TURN static-auth-secret used to mint short-lived HMAC credentials
- `TURN_TTL_SECONDS` (optional): lifetime of issued TURN credentials, default 600 (60-3600)
- `ROOM_VOICE_MAX_MESH` (optional): max people in room voice chat with the WebRTC mesh, default 4 (2-10)
- `ROOM_VOICE_STALE_MS` (optional): drop voice presence when a client stops polling, default 20000
- `ROOM_VOICE_SIGNAL_TTL_MS` (optional): signaling message TTL, default 45000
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
A room closes automatically when the last participant leaves (or when stale
participants are swept and nobody is left). A closed room cannot be joined
again. The host can also end a room at any time; anyone with the room code can
join until then (unless the host locked the room or it is full). Other optional tuning variables:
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

### Voice chat signaling (Watch Together)

The Flutter app uses `flutter_webrtc` and a small WebRTC **mesh**: each voice
participant opens one `RTCPeerConnection` to every other voice participant.
Audio never goes through this backend. The backend only stores voice presence
(`rooms/<CODE>/voice/<uid>`) and short-lived SDP/ICE messages
(`rooms/<CODE>/voiceSignals/<seq>`, TTL 45s) in the same room transaction.
No audio is recorded or stored.

Voice endpoints (Bearer Firebase ID token required, room member only):

- `POST /rooms/:code/voice/join` - join voice (`sessionId`, `muted`, `hasMic`).
  Defaults to muted. Returns short-lived ICE servers. `409 VOICE_FULL` when
  `ROOM_VOICE_MAX_MESH` voice slots are used (movie sync keeps working).
- `POST /rooms/:code/voice/state` - update `muted` / `hasMic` / `sessionId`.
- `POST /rooms/:code/voice/leave` - leave voice (called on leave, background,
  kick, room end).
- `POST /rooms/:code/voice/signal` - send `offer`, `answer`, `ice`, `hello` or
  `renegotiate` to `to` (one room member, must be in voice). `sessionId` must
  match the sender's current voice session, so stale sessions are rejected with
  `409 STALE_SESSION`. SDP max 20 KB, ICE candidate max 1 KB, 300 signals per
  room max.
- `GET /rooms/:code/voice?since=<cursor>` - voice roster + signals addressed to
  you (cursor based, multi-member isolation), ICE servers and `turnConfigured`.
  Also refreshes your voice heartbeat. Rate limited per user.
- `POST /rooms/:code/voice/mute` - host-only force mute of a participant
  (`uid`). There is no host unmute endpoint: only the participant can unmute
  from their device.

Kick, room leave, room end, voice leave and stale-heartbeat sweep delete the
voice record and its pending signals, so removed participants lose signaling
and media access. Client rules: mic capture needs `RECORD_AUDIO` permission and
consent (join muted by default, lazy mic on first unmute), no camera permission,
movie audio is never captured or mixed into WebRTC, and the mic and peer
connections are released on background, leave, kick or room end.

TURN setup (production):

1. Run coturn (or any TURN service that supports REST short-lived credentials)
   reachable from the public internet, e.g. on a small VPS with a public IP and
   `listening-port=3478`, `tls-listening-port=5349`, `static-auth-secret=<long secret>`,
   `use-auth-secret`, `realm=netfix.example.com`. Open UDP/TCP 3478 and TCP 5349.
2. Set the Vercel env vars `TURN_URLS=turn:<host>:3478?transport=udp,turns:<host>:5349?transport=tcp`
   and `TURN_SECRET=<same secret>`, then redeploy. Never put the secret in the app.
3. The backend mints `username=<expiry>:<uid>` and
   `credential=base64(HMAC-SHA1(TURN_SECRET, username))`; the app fetches them
   from `/voice/join` and `/voice` and they expire after `TURN_TTL_SECONDS`.

Infrastructure limits and cost:

- **Mesh is only for small rooms.** Every participant uploads one audio stream
  per peer: total upload is roughly `(N-1) x ~40-64 kbps` (N=4 ~0.2 Mbps,
  N=10 ~0.5 Mbps upload per phone) and the phone holds `N-1` peer connections.
  `ROOM_VOICE_MAX_MESH` defaults to 4 and caps voice slots to keep phones and
  mobile upload stable. Above that, users still watch in sync but get
  `VOICE_FULL`. For reliable 10-person voice use an SFU (e.g. LiveKit Cloud,
  Agora, Daily, mediasoup/Janus on a VPS); it needs its own server/service and
  credentials and is not included here.
- **Signaling polling cost.** Each voice participant polls `/voice` about every
  0.7s and room state every 1.2s. Vercel serverless + RTDB transactions are
  billed per invocation, read and write, so a 10-person 1-hour room is a few
  tens of thousands of invocations. This is not unlimited free infrastructure.
- **TURN bandwidth.** When peers cannot connect directly, all voice audio
  relays through TURN (~40-64 kbps up + down per listener). A small room on a
  cheap VPS is usually fine; 10-person rooms need a paid TURN/SFU plan. There is
  no TURN server or credential included in this repository; without
  `TURN_URLS`/`TURN_SECRET` the app uses STUN only and voice may fail on
  symmetric NAT / carrier networks.
- **iOS.** The Flutter project currently has no `ios/` folder, so iOS
  `Info.plist` (`NSMicrophoneUsageDescription`) and audio-session settings are
  not applied or tested. Android is the supported platform here.
- **Not verifiable in CI.** Real-device, two-network voice verification
  (mic mute/unmute, seek + voice, permission denial, headset/Bluetooth change,
  reconnect, room end) must be done on two physical devices with the deployed
  backend and TURN configured.
```
