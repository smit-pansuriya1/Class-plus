# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

VideoSDK-based live class platform ("ClassPlus") with two roles — **tutor** and **student**. An Express backend mints VideoSDK JWTs, creates/ends rooms, and receives webhooks; a Create React App frontend joins rooms via `@videosdk.live/react-sdk`.

The monorepo root `package.json` orchestrates the two sub-packages (`backend/`, `frontend/`), each with its own `package.json` and `node_modules`.

## Commands

Run from the repo root:

```bash
npm run install:all      # installs both backend and frontend deps
npm run dev:backend      # backend on http://localhost:8000 (node server.js)
npm run dev:frontend     # frontend on http://localhost:3000 (react-scripts start)
npm run build:frontend   # production build of the React app
npm --prefix backend run webhook   # standalone webhook receiver on :9000
```

Frontend tests use CRA's Jest runner (no tests currently exist):

```bash
npm --prefix frontend test                 # watch mode
npm --prefix frontend test -- <pattern>    # run a single test file/pattern
CI=true npm --prefix frontend test         # run once, non-interactive
```

There is no backend test suite, linter config beyond CRA's `react-app` ESLint, or typechecker.

## Setup / environment

Copy `backend/.env.example` → `backend/.env` and fill `VIDEOSDK_API_KEY` and `VIDEOSDK_SECRET` (required — the server throws on `/create-meeting` if missing). Key vars:

- `WEBHOOK_URL` — public URL VideoSDK posts events to. Without it, tutor-left auto-end timers never fire. For local dev: `ngrok http 8000` (or `:9000` for the standalone webhook server).
- `FRONTEND_ORIGIN` — added to the CORS allowlist (hardcoded list also includes `http://10.0.1.16:3000`; edit `allowedOrigins` in `server.js` to add more).
- `TUTOR_LEFT_TIMEOUT_MS` — grace period (default 10 min) before a session auto-ends after the tutor leaves.
- Frontend: `REACT_APP_BACKEND_URL` (defaults to `http://localhost:8000`).

> **Note:** `VIDEOSDK_API_BASE_URL` and the frontend `signalingBaseUrl` are pinned to a Classplus-specific VideoSDK deployment (`api.classplus-prod.videosdk.live`), not the public `api.videosdk.live`. The public URL is left commented in `server.js`.

## Architecture

### Role convention drives everything

Roles are not stored server-side — they are encoded in identifiers and names, and the backend infers behavior from string prefixes:

- The frontend generates `participantId` as `` `${role}-${uuid}` `` and, for tutors, prefixes the display name with `Tutor ` (see `App.js` `createParticipantId` / `normalizeDisplayName`).
- The backend's `isTutorWebhookData()` decides a participant is a tutor when `participantId` starts with `tutor-` **or** the name starts with `tutor`. Breaking this naming convention breaks the auto-end feature.

### Tutor-left auto-end timer (core backend logic, `server.js`)

In-memory state, single-process only:

- `tutorTimers` — `{ meetingId: { interval, startedAt } }`. On a `participant-left` webhook for a tutor, `startTutorTimer` begins a per-second countdown; on expiry it calls `endSession`. A `participant-joined` tutor webhook clears the timer.
- `endedSessions` — a `Set` guarding against starting a timer for a session that already ended; entries self-expire after 15 min.
- Because state lives in module-level objects, this does **not** survive restarts and won't work across multiple backend instances.

### Token / permissions

`generateToken()` signs a VideoSDK JWT (HS256, 120 min) with `permissions: ["allow_join", "allow_mod"]` — every participant currently gets moderator rights regardless of role. The `roles` param exists but is commented out of the payload.

### Backend endpoints (`backend/server.js`)

- `POST /create-meeting` — creates a VideoSDK room (with HLS auto-start, webhook registration, auto-close config) and returns `{ roomId, token }`.
- `POST /join-meeting` — returns `{ roomId, token }` for an existing room.
- `POST /end-meeting` — ends the VideoSDK session; treats "already ended" as success.
- `POST /webhook` and `POST /` — both route to `receiveWebhook`, which 200s immediately, buffers/broadcasts the event to SSE clients, then processes it (only types in `LOGGED_WEBHOOK_TYPES` are acted on).
- `GET /webhook-events/stream` — Server-Sent Events stream of every received webhook (buffered ring of the last 100, replayed on connect). Powers the tutor's live "Webhook events" panel (`components/WebhookFeed.js` via `EventSource`).
- `GET /tutor-timer/stream` — SSE stream of the tutor-left countdown (`running` ticks with `remainingSeconds`, plus `cleared`/`expired`); running timers are replayed on connect. Powers the student-side `components/TutorTimerBanner.js`.
- `GET /health` — status + active timer count.

### Standalone webhook server (`backend/webhook-server.js`)

An optional separate Express app (port 9000) that receives VideoSDK webhooks and **forwards** the whitelisted ones to the main backend's `/webhook` (`BACKEND_WEBHOOK_FORWARD_URL`). Use it when you want a public webhook receiver decoupled from the main server.

### Frontend flow (`frontend/src/`)

- `App.js` — lobby: **Create is tutor-only** (the tab forces `effectiveRole = "tutor"`); **Join** offers Student/Tutor. A student joining also picks a watch mode → `audienceMode`: **Join as HLS** (`SIGNALLING_ONLY`) or **Join with zero lag** (`RECV_ONLY`). `audienceMode` is passed to `MeetingRoom`. State is all in-component; there is no router.
- `api.js` — thin `fetch` wrapper over the backend (`createMeeting`, `joinMeeting`, `endMeetingApi`).
- `constants.js` — `MODES` (mirrors VideoSDK `Constants.modes` with string fallbacks), `modeForRole()`, and the PubSub topic helpers (`RAISE_HAND_TOPIC`, `changeModeTopic`).
- `components/MeetingRoom.js` — wraps `MeetingProvider` (sets `participantId`, `name`, `mode`, `metaData.role`, `multiStream`, Classplus `signalingBaseUrl`). `MeetingSurface` owns local-mode state, the raise-hand/change-mode PubSub handshake, the tutor request panel, and renders the grid + presenter view.
- `components/Controls.js` — mic toggle for anyone on stage (`canSendMedia`); **camera + screen-share are tutor-only**; a promoted student gets the mic toggle only. Also a **raise hand** button for audience students, leave, and an **End meeting** button (tutor only). Media toggles MUST be called via arrow wrappers (`onClick={() => toggleMic()}`) — passing the click handler directly hands the SDK the React event as a custom track and breaks re-enabling.
- Everyone joins with `micEnabled: false` / `webcamEnabled: false`; on `onMeetingJoined` the tutor starts the webcam with the default camera (`enableWebcam()`, no custom track) and the mic with a custom audio track (`createMicrophoneAudioTrack(...)` → `unmuteMic(track)`).
- `components/PresenterView.js` — renders the active `presenterId`'s screen-share stream.
- `components/ParticipantTile.js` — per-participant video/audio tile.
- `components/ChatPanel.js` — in-meeting chat for everyone, via `usePubSub("CHAT", { persist: true })` (history replayed to late joiners through `onOldMessagesReceived`). Toggled from `Controls`; shown as a right-side drawer (`.side-panel`).
- `components/WebhookFeed.js` — tutor-only live webhook feed; opens an `EventSource` to the backend `/webhook-events/stream` and lists each event's type/time/data.
- `components/TutorTimerBanner.js` — subscribes to `/tutor-timer/stream` and shows a countdown banner (for this `roomId`) while the tutor is away; mirrors the backend timer that actually ends the session.

### Audience / mode management (ILS + HLS pattern)

Tutors join `SEND_AND_RECV`. A student's pre-promotion mode is chosen in the lobby and passed as `audienceMode` to `MeetingRoom`: **HLS** (`SIGNALLING_ONLY` — no WebRTC media, watches the backend's auto-started HLS broadcast via `components/HlsPlayer.js`) or **zero-lag** (`RECV_ONLY` — receives the tutor's live WebRTC). `MeetingSurface` renders `HlsPlayer` only when `localMode === SIGNALLING_ONLY`; otherwise it renders the WebRTC grid (`showGrid`). The local self-tile shows only when `isOnStage` (`SEND_AND_RECV`), so audience members never see their own tile in either mode. Promotion is a PubSub handshake:

This uses the canonical **"Flow A" contract** — four PubSub channels with plain-string payloads (`TOPICS` in `constants.js`), wire-compatible with the Android/iOS clients:

| Channel | Published by | Payload | Meaning |
|---|---|---|---|
| `raiseHand` | student | `<studentId>` | request the stage |
| `lowerHand` | student | `<studentId>` | cancel request |
| `handResponse` | tutor | `accept:<id>` / `reject:<id>` | answer (broadcast, each student filters on target) |
| `removeFromStage` | tutor | `<studentId>` | get off stage |

1. The raise-hand button toggles: publish `raiseHand` (own id) or `lowerHand` to cancel.
2. The tutor tracks `pendingHands` (ids) from `raiseHand`/`lowerHand`; **Accept** publishes `handResponse` `accept:<id>` (and locally adds to `active`), **Reject** publishes `reject:<id>`, **Remove** publishes the plain `<id>` on `removeFromStage`.
3. A student reacts to `handResponse` only when `parseHandResponse(payload).target === localId`: `accept` → `changeMode(SEND_AND_RECV)` (grid, mic-only); `reject` → toast, stay audience. On `removeFromStage` matching its id, the on-stage student downgrades to **its own `audienceMode`** (HLS or zero-lag — the tutor needn't know which) and disables media.

Three gotchas, all already handled — replicate them in new code:

- **Audience participants still appear in `meeting.participants`.** They're in the map but produce no media, so the tutor's grid filters them via `StageTile` (renders a tile only when `useParticipant().mode === SEND_AND_RECV`). Without this, audience members show as empty avatar tiles on the tutor's stage. (The tutor's request rows also resolve names via `useParticipant`, since `raiseHand` carries only the id.)
- **`changeMode` only affects the local participant**, so accept/remove must be relayed over PubSub, never called on a remote participant.
- **PubSub messages must be strings.** Flow A uses plain colon-delimited strings (`accept:<id>`) — parse with `parseHandResponse()`. Passing an object to `publish()` throws `"message" can only be string`.

Known HLS behavior: VideoSDK's HLS shows a `"{host} is away"` waiting screen until its compositor registers an active `SEND_AND_RECV` host, and the broadcast runs several seconds behind real time. For low-latency live viewing instead, set `AUDIENCE_MODE = MODES.RECV_ONLY` (students then watch live WebRTC in the grid; scales to ~hundreds rather than thousands).

## Reference docs

`VIDEOSDK_IMPLEMENTATION.md` is the original spec this workspace implements. `TESTING_GUIDE.md` and `README.md` cover manual run/test steps and the ngrok webhook setup.
