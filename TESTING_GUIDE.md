# VideoSDK Testing Guide

Use this guide to test room creation, HLS auto-start, webhook events, and the tutor-left 10 minute auto-end timer.

## 1. Prepare Env Files

Backend:

```bash
cp backend/.env.example backend/.env
```

Set these in `backend/.env`:

```env
VIDEOSDK_API_KEY=your_api_key
VIDEOSDK_SECRET=your_secret
WEBHOOK_URL=https://your-public-url/webhook
PORT=8000
FRONTEND_ORIGIN=http://localhost:3000
TUTOR_LEFT_TIMEOUT_MS=600000
TUTOR_TIMER_LOG_INTERVAL_MS=60000
```

Frontend:

```bash
cp frontend/.env.example frontend/.env
```

Set:

```env
REACT_APP_BACKEND_URL=http://localhost:8000
```

## 2. Start Backend And Watch Logs

Run:

```bash
npm run dev:backend
```

Keep this terminal open. This is where you will see:

- room creation payload logs
- incoming webhook logs
- HLS event logs
- tutor-left countdown logs
- session-end API logs or errors

Important log examples:

```text
[CreateMeeting] VideoSDK room payload: ...
[Webhook] participant-left ...
[TutorTimer] Tutor left room abc-xyzw-lmno. Timer started for 10m 00s.
[TutorTimer] Room abc-xyzw-lmno: 9m 00s remaining before session end.
[TutorTimer] Tutor rejoined room abc-xyzw-lmno. Cancelling pending end-session timer.
[TutorTimer] Timer expired for room abc-xyzw-lmno. Ending VideoSDK session now.
[Webhook:HLS] hls-started ...
```

## 3. Expose Webhook Publicly

VideoSDK needs a public HTTPS webhook URL.

Run in another terminal:

```bash
ngrok http 8000
```

Copy the HTTPS URL and set it in `backend/.env`:

```env
WEBHOOK_URL=https://your-ngrok-url.ngrok-free.app/webhook
```

Restart backend after changing `.env`.

## 4. Start Frontend

Run:

```bash
npm run dev:frontend
```

Open:

```text
http://localhost:3000
```

## 5. Test Meeting Creation And HLS

1. Open frontend in browser tab 1.
2. Select role `Tutor`.
3. Enter tutor name.
4. Click `Create meeting`.
5. Watch backend logs for the create-room payload.
6. Watch backend logs for HLS webhook events:

```text
[Webhook:HLS] hls-starting ...
[Webhook:HLS] hls-started ...
[Webhook:HLS] hls-playable ...
```

The frontend also has a tutor-side fallback that calls `startHls()` after the tutor joins. In browser console, you may see:

```text
[HLS] Starting fallback HLS from tutor client.
[HLS] Fallback HLS start requested.
```

## 6. Test Tutor-Left 10 Minute Timer

1. Keep backend terminal visible.
2. Join as tutor.
3. Leave the meeting from tutor tab.
4. Backend should log:

```text
[Webhook] participant-left ...
[TutorTimer] Tutor left room ROOM_ID. Timer started for 10m 00s.
```

5. Every minute, backend should log remaining time:

```text
[TutorTimer] Room ROOM_ID: 9m 00s remaining before session end.
[TutorTimer] Room ROOM_ID: 8m 00s remaining before session end.
```

6. If tutor does not rejoin, after 10 minutes backend calls VideoSDK End Session API:

```text
[TutorTimer] Timer expired for room ROOM_ID. Ending VideoSDK session now.
```

## 7. Test Tutor Rejoin Cancels Timer

1. Join as tutor.
2. Leave the meeting.
3. Confirm timer starts in backend logs.
4. Rejoin the same room as tutor before 10 minutes.
5. Backend should log:

```text
[TutorTimer] Tutor rejoined room ROOM_ID. Cancelling pending end-session timer.
[TutorTimer] Cleared timer for room ROOM_ID.
```

The session should not end.

If tutor leaves again after rejoining, the backend starts a fresh 10 minute timer.

## 8. Faster Local Timer Test

For local testing, shorten 10 minutes to 30 seconds.

In `backend/.env`:

```env
TUTOR_LEFT_TIMEOUT_MS=30000
TUTOR_TIMER_LOG_INTERVAL_MS=5000
```

Restart backend.

Now tutor leave logs should appear every 5 seconds, and the session should end after 30 seconds if tutor does not rejoin.

Restore production values after testing:

```env
TUTOR_LEFT_TIMEOUT_MS=600000
TUTOR_TIMER_LOG_INTERVAL_MS=60000
```

## 9. Manual Webhook Test

You can test the timer without VideoSDK by posting fake webhook payloads.

Start timer:

```bash
curl -X POST http://localhost:8000/webhook \
  -H "Content-Type: application/json" \
  -d '{
    "type": "participant-left",
    "data": {
      "roomId": "test-room",
      "participant": {
        "id": "tutor-test-1",
        "displayName": "Tutor Test"
      }
    }
  }'
```

Cancel timer:

```bash
curl -X POST http://localhost:8000/webhook \
  -H "Content-Type: application/json" \
  -d '{
    "type": "participant-joined",
    "data": {
      "roomId": "test-room",
      "participant": {
        "id": "tutor-test-1",
        "displayName": "Tutor Test"
      }
    }
  }'
```

## 10. Troubleshooting

If HLS does not start:

- confirm backend logs show `autoStartConfig` in create-room payload
- confirm tutor actually joined the meeting
- check browser console for fallback `startHls()` logs
- check backend for `hls-*` webhook events
- confirm `WEBHOOK_URL` is public HTTPS and points to `/webhook`

If tutor timer does not start:

- confirm webhook events are reaching backend
- confirm participant ID or name includes tutor
- tutor frontend participant IDs should look like `tutor-...`
- check backend terminal for `[Webhook] participant-left`

If session does not end:

- confirm `VIDEOSDK_API_KEY` and `VIDEOSDK_SECRET` are correct
- confirm backend logs do not show `[TutorTimer] Failed to end session`
- confirm the room is still active when the timer expires

