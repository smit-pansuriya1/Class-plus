# Class Pluss VideoSDK Integration

A live class platform built on [VideoSDK](https://videosdk.live): an Express backend that mints
tokens, creates/ends rooms, and receives webhooks, plus a React (CRA) frontend for tutors and
students. Originally scoped in `VIDEOSDK_IMPLEMENTATION.md`.

## Features

- **Roles** — join as a **tutor** or a **student**.
- **Interactive live streaming** — students join as audience (`SIGNALLING_ONLY`) and watch the
  tutor's auto-started **HLS** broadcast. They **raise a hand**; the tutor **accepts** to promote
  them to `SEND_AND_RECV` (live on stage) or **removes** them back to the audience.
- **Media controls** — mic, camera, and **screen share** for participants on stage.
- **In-meeting chat** — for everyone, with history for late joiners.
- **Live webhook feed** — a tutor-only panel that streams every webhook VideoSDK sends, in real time.
- **Tutor-left auto-end** — when the tutor leaves, a timer starts and the session is ended
  automatically if they don't return within `TUTOR_LEFT_TIMEOUT_MS` (default 10 min). The countdown
  is streamed to participants and shown as a banner on the student side.

## Structure

```text
backend/
  server.js          Express app: tokens, rooms, webhooks, tutor-left timer, SSE event feed
  webhook-server.js  Optional standalone webhook receiver that forwards to the main backend
  .env.example
frontend/
  public/index.html
  src/
    App.js           Lobby (create/join + role + name) → MeetingRoom
    api.js           fetch wrapper over the backend
    constants.js     Participant modes + PubSub topic helpers
    components/
      MeetingRoom.js     MeetingProvider + meeting surface, mode handshake, panels
      Controls.js        Mic / cam / screen-share / raise-hand / chat / webhooks / leave / end
      ParticipantTile.js Per-participant video + audio tile
      PresenterView.js   Screen-share renderer
      HlsPlayer.js       HLS audience player (hls.js / Safari native)
      ChatPanel.js       In-meeting chat (PubSub)
      WebhookFeed.js     Tutor-only live webhook feed (SSE / EventSource)
```

## Setup

```bash
npm run install:all
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Fill `backend/.env` with `VIDEOSDK_API_KEY`, `VIDEOSDK_SECRET`, and a public `WEBHOOK_URL`.
For local webhook testing, run `ngrok http 8000` and use the generated HTTPS URL with `/webhook`.

> Webhooks are registered with VideoSDK **when a room is created**, so after changing `WEBHOOK_URL`
> (e.g. a new ngrok URL), restart the backend and create a fresh meeting.

## Run

```bash
npm run dev:backend
npm run dev:frontend
```

The frontend runs on `http://localhost:3000`; the backend runs on `http://localhost:8000`.

## Deploy with Docker

Each service has a `Dockerfile` (backend: Node; frontend: build + nginx), and `docker-compose.yml`
runs both together.

```bash
cp backend/.env.example backend/.env   # fill VIDEOSDK_API_KEY / SECRET / WEBHOOK_URL
cp .env.example .env                   # set REACT_APP_BACKEND_URL (browser-reachable backend URL)
docker compose up --build
```

Frontend → `http://localhost:3000`, backend → `http://localhost:8000`.

Environment wiring:
- **Backend** reads `backend/.env` at runtime (`env_file` in compose) — VideoSDK secrets, `WEBHOOK_URL`,
  `FRONTEND_ORIGIN`, `TUTOR_LEFT_TIMEOUT_MS`.
- **Frontend** bakes `REACT_APP_BACKEND_URL` in at **build time** (CRA limitation), sourced from the
  root `.env` as a compose build arg. Change it → rebuild (`docker compose up --build`).

Both `.env` files are gitignored, so provide them on the deployment host (copy from the `.env.example`
files). To build the images individually instead, see the comments in each `Dockerfile`.

## Using the app

1. **Create** is tutor-only (the tab forces the tutor role). **Join** lets you pick **Student** or
   **Tutor**.
2. The **tutor** joins on stage; mic + camera start automatically after joining, and they can share
   their screen.
3. A **student** chooses a watch mode when joining:
   - **Join as HLS** — watches the (delayed) HLS broadcast.
   - **Join as zero lag** — watches the tutor's live WebRTC stream (`RECV_ONLY`, low latency).
   Either way they have no self-tile and tap **Raise hand**; the tutor **Accept**s to bring them on
   stage (mic only) or **Remove**s them back to their original watch mode.
4. **Chat** (💬) is available to everyone. The **webhook feed** (📈) is tutor-only and shows live
   events streamed from the backend.

### Participant ids

The frontend generates ids as `<5 digits>_<roleCode>` where the role code is `3` for a tutor and
`1` for a student (e.g. `48217_3`). The backend identifies the tutor for the auto-end timer from the
`isTutor` metaData flag, the `_3` suffix, or a display name that starts with "Tutor" — keep
`ROLE_CODES` (frontend) and `TUTOR_ROLE_CODE` (backend) in sync.

## Backend endpoints

| Method & path                  | Purpose                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| `POST /create-meeting`         | Create a VideoSDK room (HLS auto-start + webhook) → `{ roomId, token }` |
| `POST /join-meeting`           | Token for an existing room → `{ roomId, token }`                   |
| `POST /end-meeting`            | End the session (treats "already ended" as success)                |
| `POST /webhook`, `POST /`      | Receive VideoSDK webhooks (drives the tutor-left timer + SSE feed) |
| `GET  /webhook-events/stream`  | Server-Sent Events stream of received webhooks (last 100 replayed) |
| `GET  /tutor-timer/stream`     | SSE stream of the tutor-left countdown (drives the student banner) |
| `GET  /health`                 | Status + active timer count                                        |

## Basic Webhook Server

Run a standalone public webhook receiver with no secret validation:

```bash
npm --prefix backend run webhook
```

It listens on `http://localhost:9000/webhook` by default and forwards events to the main backend
(`BACKEND_WEBHOOK_FORWARD_URL`). To expose it publicly in local dev:

```bash
ngrok http 9000
```

Use the generated HTTPS URL plus `/webhook` as your VideoSDK webhook URL.

## Notes

- `VIDEOSDK_API_BASE_URL` (backend) and `signalingBaseUrl` (frontend) are pinned to a
  Classplus-specific VideoSDK deployment (`api.classplus-prod.videosdk.live`), not the public
  `api.videosdk.live`.
- HLS gives the audience a broadcast that scales to thousands but runs several seconds behind and
  shows VideoSDK's "{host} is away" waiting screen until the tutor is live. For low-latency live
  viewing instead, set `AUDIENCE_MODE = MODES.RECV_ONLY` in `frontend/src/constants.js`.
- Backend state (timers, recent webhook events) is in-memory and single-process; it does not survive
  restarts or scale across instances.
