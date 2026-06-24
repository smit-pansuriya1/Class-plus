# VideoSDK Implementation Guide

> **Stack:** Node.js + Express (Backend) · React JS (Frontend, no Vite)  
> **Features:** Create Room · HLS Auto-Start · Webhook · Tutor-Left Timer · Mic/Webcam/Leave/End Controls

---

## Table of Contents

1. [Project Structure](#1-project-structure)
2. [Environment Variables](#2-environment-variables)
3. [Backend — Node.js + Express](#3-backend--nodejs--express)
   - [Dependencies](#31-dependencies)
   - [Token Generation](#32-token-generation)
   - [Create Room Endpoint](#33-create-room-endpoint)
   - [Webhook Endpoint](#34-webhook-endpoint)
   - [End Session Endpoint](#35-end-session-endpoint)
   - [Full server.js](#36-full-serverjs)
4. [Frontend — React JS (CRA)](#4-frontend--react-js-cra)
   - [Dependencies](#41-dependencies)
   - [App Entry Point](#42-app-entry-point)
   - [API Service](#43-api-service)
   - [MeetingView Component](#44-meetingview-component)
   - [ParticipantTile Component](#45-participanttile-component)
   - [Controls Component](#46-controls-component)
   - [Full App.js](#47-full-appjs)
5. [Webhook Events Reference](#5-webhook-events-reference)
6. [Tutor-Left Session Timer Logic](#6-tutor-left-session-timer-logic)
7. [Flow Diagram](#7-flow-diagram)
8. [Running the Project](#8-running-the-project)

---

## 1. Project Structure

```
videosdk-project/
├── backend/
│   ├── .env
│   ├── package.json
│   └── server.js
└── frontend/
    ├── .env
    ├── package.json
    └── src/
        ├── index.js
        ├── App.js
        ├── api.js
        ├── components/
        │   ├── MeetingView.js
        │   ├── ParticipantTile.js
        │   └── Controls.js
        └── index.css
```

---

## 2. Environment Variables

### `backend/.env`

```env
# VideoSDK credentials — get from https://app.videosdk.live/api-keys
VIDEOSDK_API_KEY=your_api_key_here
VIDEOSDK_SECRET=your_secret_here

# Your publicly accessible webhook URL (use ngrok in dev)
WEBHOOK_URL=https://your-domain.com/webhook

# Server config
PORT=8000
```

### `frontend/.env`

```env
# Backend base URL
REACT_APP_BACKEND_URL=http://localhost:8000
```

> **Security Note:** The VideoSDK token is generated server-side only. Never expose `VIDEOSDK_SECRET` to the frontend.

---

## 3. Backend — Node.js + Express

### 3.1 Dependencies

```bash
cd backend
npm init -y
npm install express jsonwebtoken cors dotenv node-fetch
```

`package.json` scripts:

```json
{
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js"
  }
}
```

---

### 3.2 Token Generation

VideoSDK uses JWT tokens signed with your API key and secret.

```js
const jwt = require('jsonwebtoken');

function generateToken() {
  const payload = {
    apikey: process.env.VIDEOSDK_API_KEY,
    permissions: ['allow_join', 'allow_mod'],
    version: 2,
    roles: ['rtc'],
  };

  return jwt.sign(payload, process.env.VIDEOSDK_SECRET, {
    expiresIn: '120m',
    algorithm: 'HS256',
  });
}
```

---

### 3.3 Create Room Endpoint

`POST /create-meeting`

Calls VideoSDK's `/v2/rooms` API with:
- `customRoomId` — human-readable room name
- `autoStartConfig.hls` — auto-start HLS streaming
- `webhook` — subscribe to participant and session events
- `keepSessionAliveOnEmpty: true` — keep session alive when all participants leave

```js
app.post('/create-meeting', async (req, res) => {
  try {
    const token = generateToken();
    const { customRoomId } = req.body; // optional custom room id from frontend

    const payload = {
      // Custom room ID (optional — VideoSDK generates one if omitted)
      ...(customRoomId && { customRoomId }),

      // Auto-start HLS when session begins
      autoStartConfig: {
        hls: {
          config: {
            layout: {
              type: 'SPOTLIGHT',
              priority: 'SPEAKER',
              gridSize: 4,
            },
            theme: 'DARK',
            quality: 'high',
          },
        },
      },

      // Webhook: receive participant and session events
      webhook: {
        endPoint: process.env.WEBHOOK_URL,
        events: ['participant-joined', 'participant-left', 'session-started', 'session-ended'],
      },

      // Keep the session alive even when room is empty
      keepSessionAliveOnEmpty: true,
    };

    const response = await fetch('https://api.videosdk.live/v2/rooms', {
      method: 'POST',
      headers: {
        Authorization: token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({ error: data });
    }

    // Send roomId and a fresh token to the frontend
    res.json({
      roomId: data.roomId,
      token: generateToken(), // short-lived token for the client to join
    });
  } catch (err) {
    console.error('Create room error:', err);
    res.status(500).json({ error: 'Failed to create room' });
  }
});
```

---

### 3.4 Webhook Endpoint

`POST /webhook`

Receives real-time events from VideoSDK. Implements the **Tutor-Left 10-minute timer**:
- When a participant named `"tutor"` (case-insensitive) fires `participant-left`, start a 10-minute countdown.
- If the tutor rejoins before the timer expires, clear the timer.
- If the timer expires, call VideoSDK's End Session API.

```js
// In-memory timer store: roomId -> timer reference
const tutorTimers = {};

app.post('/webhook', express.json(), async (req, res) => {
  const event = req.body;
  console.log('[Webhook]', JSON.stringify(event, null, 2));

  // Always respond 200 immediately so VideoSDK doesn't retry
  res.sendStatus(200);

  const { type, data } = event;

  // participant-left: check if it was the tutor
  if (type === 'participant-left') {
    const participantName = data?.participant?.displayName || '';
    const roomId = data?.roomId;

    if (isTutor(participantName) && roomId) {
      console.log(`[Webhook] Tutor left room ${roomId}. Starting 10-min timer.`);

      // Clear any existing timer for this room
      clearTutorTimer(roomId);

      // Start 10-minute countdown
      tutorTimers[roomId] = setTimeout(async () => {
        console.log(`[Webhook] Tutor did not rejoin room ${roomId}. Ending session.`);
        await endSession(roomId);
        delete tutorTimers[roomId];
      }, 10 * 60 * 1000); // 10 minutes
    }
  }

  // participant-joined: cancel timer if tutor rejoined
  if (type === 'participant-joined') {
    const participantName = data?.participant?.displayName || '';
    const roomId = data?.roomId;

    if (isTutor(participantName) && roomId && tutorTimers[roomId]) {
      console.log(`[Webhook] Tutor rejoined room ${roomId}. Cancelling timer.`);
      clearTutorTimer(roomId);
    }
  }

  // session-ended: clean up any pending timer
  if (type === 'session-ended') {
    const roomId = data?.roomId;
    if (roomId) clearTutorTimer(roomId);
  }
});

function isTutor(name) {
  return name.toLowerCase().includes('tutor');
}

function clearTutorTimer(roomId) {
  if (tutorTimers[roomId]) {
    clearTimeout(tutorTimers[roomId]);
    delete tutorTimers[roomId];
  }
}
```

---

### 3.5 End Session Endpoint

Calls VideoSDK's End Session REST API.

```js
async function endSession(roomId) {
  try {
    const token = generateToken();
    const response = await fetch(`https://api.videosdk.live/v2/sessions/end`, {
      method: 'POST',
      headers: {
        Authorization: token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ roomId }),
    });
    const data = await response.json();
    console.log('[EndSession] Response:', data);
  } catch (err) {
    console.error('[EndSession] Error:', err);
  }
}

// Also expose as a REST endpoint so the frontend "End Meeting" button can call it
app.post('/end-meeting', async (req, res) => {
  const { roomId } = req.body;
  if (!roomId) return res.status(400).json({ error: 'roomId required' });

  await endSession(roomId);
  res.json({ success: true });
});
```

---

### 3.6 Full `server.js`

```js
require('dotenv').config();
const express = require('express');
const jwt = require('jsonwebtoken');
const cors = require('cors');

// node-fetch v2 is CommonJS compatible
const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 8000;

// ─── Token Generation ────────────────────────────────────────────────────────

function generateToken() {
  const payload = {
    apikey: process.env.VIDEOSDK_API_KEY,
    permissions: ['allow_join', 'allow_mod'],
    version: 2,
    roles: ['rtc'],
  };
  return jwt.sign(payload, process.env.VIDEOSDK_SECRET, {
    expiresIn: '120m',
    algorithm: 'HS256',
  });
}

// ─── Create Meeting ───────────────────────────────────────────────────────────

app.post('/create-meeting', async (req, res) => {
  try {
    const token = generateToken();
    const { customRoomId } = req.body;

    const payload = {
      ...(customRoomId && { customRoomId }),
      autoStartConfig: {
        hls: {
          config: {
            layout: { type: 'SPOTLIGHT', priority: 'SPEAKER', gridSize: 4 },
            theme: 'DARK',
            quality: 'high',
            recording: { enabled: true },
          },
        },
      },
      webhook: {
        endPoint: process.env.WEBHOOK_URL,
        events: ['participant-joined', 'participant-left', 'session-started', 'session-ended'],
      },
      keepSessionAliveOnEmpty: true,
    };

    const response = await fetch('https://api.videosdk.live/v2/rooms', {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = await response.json();
    if (!response.ok) return res.status(response.status).json({ error: data });

    res.json({ roomId: data.roomId, token: generateToken() });
  } catch (err) {
    console.error('Create room error:', err);
    res.status(500).json({ error: 'Failed to create room' });
  }
});

// ─── End Meeting ──────────────────────────────────────────────────────────────

async function endSession(roomId) {
  try {
    const token = generateToken();
    const response = await fetch('https://api.videosdk.live/v2/sessions/end', {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId }),
    });
    const data = await response.json();
    console.log('[EndSession]', data);
  } catch (err) {
    console.error('[EndSession] Error:', err);
  }
}

app.post('/end-meeting', async (req, res) => {
  const { roomId } = req.body;
  if (!roomId) return res.status(400).json({ error: 'roomId required' });
  await endSession(roomId);
  res.json({ success: true });
});

// ─── Webhook ──────────────────────────────────────────────────────────────────

const tutorTimers = {};

function isTutor(name = '') {
  return name.toLowerCase().includes('tutor');
}

function clearTutorTimer(roomId) {
  if (tutorTimers[roomId]) {
    clearTimeout(tutorTimers[roomId]);
    delete tutorTimers[roomId];
  }
}

app.post('/webhook', async (req, res) => {
  const event = req.body;
  console.log('[Webhook Event]', event.type, JSON.stringify(event.data));

  // Respond immediately — VideoSDK requires fast 200 response
  res.sendStatus(200);

  const { type, data } = event;
  const participantName = data?.participant?.displayName || '';
  const roomId = data?.roomId;

  if (type === 'participant-left' && isTutor(participantName) && roomId) {
    console.log(`Tutor left ${roomId} — starting 10-min timer`);
    clearTutorTimer(roomId);

    tutorTimers[roomId] = setTimeout(async () => {
      console.log(`Timer expired for ${roomId} — ending session`);
      await endSession(roomId);
      delete tutorTimers[roomId];
    }, 10 * 60 * 1000);
  }

  if (type === 'participant-joined' && isTutor(participantName) && roomId) {
    console.log(`Tutor rejoined ${roomId} — cancelling timer`);
    clearTutorTimer(roomId);
  }

  if (type === 'session-ended' && roomId) {
    clearTutorTimer(roomId);
  }
});

// ─── Health Check ─────────────────────────────────────────────────────────────

app.get('/health', (_, res) => res.json({ status: 'ok' }));

app.listen(PORT, () => console.log(`Backend running on http://localhost:${PORT}`));
```

---

## 4. Frontend — React JS (CRA)

### 4.1 Dependencies

```bash
npx create-react-app frontend
cd frontend
npm install @videosdk.live/react-sdk
```

---

### 4.2 App Entry Point

`src/index.js`

```jsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);
```

---

### 4.3 API Service

`src/api.js`

```js
const BACKEND_URL = process.env.REACT_APP_BACKEND_URL || 'http://localhost:8000';

export async function createMeeting(customRoomId = '') {
  const res = await fetch(`${BACKEND_URL}/create-meeting`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customRoomId }),
  });
  if (!res.ok) throw new Error('Failed to create meeting');
  return res.json(); // { roomId, token }
}

export async function endMeetingApi(roomId) {
  const res = await fetch(`${BACKEND_URL}/end-meeting`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId }),
  });
  return res.json();
}
```

---

### 4.4 MeetingView Component

`src/components/MeetingView.js`

Wraps the `MeetingProvider` from VideoSDK and renders participants + controls.

```jsx
import React, { useEffect, useState } from 'react';
import { MeetingProvider } from '@videosdk.live/react-sdk';
import ParticipantTile from './ParticipantTile';
import Controls from './Controls';

function MeetingRoom({ roomId, token, displayName, onMeetingEnd }) {
  const [participantIds, setParticipantIds] = useState([]);

  return (
    <MeetingProvider
      config={{
        meetingId: roomId,
        micEnabled: true,
        webcamEnabled: true,
        name: displayName,
        multiStream: true,
      }}
      token={token}
      joinWithoutUserInteraction={false}
      onMeetingJoined={() => console.log('Joined meeting:', roomId)}
      onMeetingLeft={() => {
        console.log('Left meeting');
        onMeetingEnd();
      }}
      onParticipantJoined={(p) =>
        setParticipantIds((ids) => [...new Set([...ids, p.id])])
      }
      onParticipantLeft={(p) =>
        setParticipantIds((ids) => ids.filter((id) => id !== p.id))
      }
    >
      <MeetingView
        roomId={roomId}
        participantIds={participantIds}
        onMeetingEnd={onMeetingEnd}
      />
    </MeetingProvider>
  );
}

function MeetingView({ roomId, participantIds, onMeetingEnd }) {
  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <span style={styles.roomLabel}>Room: {roomId}</span>
      </div>

      <div style={styles.grid}>
        {/* Local participant is always shown */}
        <ParticipantTile isLocal />

        {/* Remote participants */}
        {participantIds.map((id) => (
          <ParticipantTile key={id} participantId={id} />
        ))}
      </div>

      <Controls roomId={roomId} onMeetingEnd={onMeetingEnd} />
    </div>
  );
}

const styles = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    height: '100vh',
    background: '#1a1a2e',
    color: '#fff',
  },
  header: {
    padding: '12px 20px',
    background: '#16213e',
    borderBottom: '1px solid #0f3460',
  },
  roomLabel: {
    fontFamily: 'monospace',
    fontSize: 14,
    color: '#a0a0c0',
  },
  grid: {
    flex: 1,
    display: 'flex',
    flexWrap: 'wrap',
    gap: 12,
    padding: 16,
    alignContent: 'flex-start',
    overflowY: 'auto',
  },
};

export default MeetingRoom;
```

---

### 4.5 ParticipantTile Component

`src/components/ParticipantTile.js`

Renders a single participant's webcam feed using `useParticipant` and `useMeeting` hooks.

```jsx
import React, { useEffect, useRef } from 'react';
import { useParticipant, useMeeting } from '@videosdk.live/react-sdk';

function ParticipantTile({ participantId, isLocal }) {
  const videoRef = useRef(null);
  const { localParticipant } = useMeeting();

  const id = isLocal ? localParticipant?.id : participantId;
  const { webcamStream, webcamOn, micOn, displayName } = useParticipant(id || '');

  useEffect(() => {
    if (videoRef.current && webcamStream) {
      const mediaStream = new MediaStream();
      mediaStream.addTrack(webcamStream.track);
      videoRef.current.srcObject = mediaStream;
      videoRef.current.play().catch(() => {});
    }
  }, [webcamStream]);

  return (
    <div style={styles.tile}>
      {webcamOn ? (
        <video ref={videoRef} autoPlay muted={isLocal} style={styles.video} />
      ) : (
        <div style={styles.avatar}>
          {displayName?.charAt(0).toUpperCase() || '?'}
        </div>
      )}
      <div style={styles.nameBar}>
        <span>{isLocal ? `${displayName} (You)` : displayName}</span>
        <span style={styles.icons}>
          {micOn ? '🎤' : '🔇'} {webcamOn ? '📷' : '📵'}
        </span>
      </div>
    </div>
  );
}

const styles = {
  tile: {
    width: 280,
    height: 200,
    borderRadius: 10,
    overflow: 'hidden',
    background: '#0f3460',
    display: 'flex',
    flexDirection: 'column',
    position: 'relative',
  },
  video: {
    width: '100%',
    flex: 1,
    objectFit: 'cover',
    background: '#000',
  },
  avatar: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 48,
    color: '#fff',
    background: '#16213e',
  },
  nameBar: {
    padding: '6px 10px',
    background: 'rgba(0,0,0,0.6)',
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: 13,
    color: '#fff',
  },
  icons: { fontSize: 14 },
};

export default ParticipantTile;
```

---

### 4.6 Controls Component

`src/components/Controls.js`

Uses `useMeeting` to toggle mic, webcam, leave, and end the session.

```jsx
import React from 'react';
import { useMeeting } from '@videosdk.live/react-sdk';
import { endMeetingApi } from '../api';

function Controls({ roomId, onMeetingEnd }) {
  const {
    localMicOn,
    localWebcamOn,
    toggleMic,
    toggleWebcam,
    leave,           // leaves for local participant only
    end,             // ends meeting for all participants (host only)
  } = useMeeting();

  const handleLeave = () => {
    leave();          // triggers onMeetingLeft callback in MeetingProvider
  };

  const handleEndMeeting = async () => {
    // End via SDK (kicks everyone) and also call backend to trigger cleanup
    end();
    await endMeetingApi(roomId);
    onMeetingEnd();
  };

  return (
    <div style={styles.bar}>
      <button
        style={{ ...styles.btn, background: localMicOn ? '#2d6a4f' : '#c1121f' }}
        onClick={toggleMic}
        title={localMicOn ? 'Mute Mic' : 'Unmute Mic'}
      >
        {localMicOn ? '🎤 Mute' : '🔇 Unmute'}
      </button>

      <button
        style={{ ...styles.btn, background: localWebcamOn ? '#2d6a4f' : '#c1121f' }}
        onClick={toggleWebcam}
        title={localWebcamOn ? 'Turn Off Camera' : 'Turn On Camera'}
      >
        {localWebcamOn ? '📷 Cam Off' : '📵 Cam On'}
      </button>

      <button
        style={{ ...styles.btn, background: '#e76f51' }}
        onClick={handleLeave}
        title="Leave Meeting"
      >
        🚪 Leave
      </button>

      <button
        style={{ ...styles.btn, background: '#c1121f' }}
        onClick={handleEndMeeting}
        title="End Meeting for Everyone"
      >
        🔴 End Meeting
      </button>
    </div>
  );
}

const styles = {
  bar: {
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
    padding: '14px 20px',
    background: '#16213e',
    borderTop: '1px solid #0f3460',
  },
  btn: {
    padding: '10px 18px',
    border: 'none',
    borderRadius: 8,
    color: '#fff',
    fontSize: 14,
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'opacity 0.2s',
  },
};

export default Controls;
```

---

### 4.7 Full `App.js`

Manages the lobby screen (create meeting + enter name) and the in-meeting screen.

```jsx
import React, { useState } from 'react';
import { createMeeting } from './api';
import MeetingRoom from './components/MeetingView';

export default function App() {
  const [screen, setScreen] = useState('lobby');  // 'lobby' | 'meeting'
  const [meetingData, setMeetingData] = useState(null); // { roomId, token }
  const [displayName, setDisplayName] = useState('');
  const [customRoomId, setCustomRoomId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleCreateMeeting = async () => {
    if (!displayName.trim()) {
      setError('Please enter your display name.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const data = await createMeeting(customRoomId.trim());
      setMeetingData(data);
      setScreen('meeting');
    } catch (err) {
      setError('Could not create meeting. Is the backend running?');
    } finally {
      setLoading(false);
    }
  };

  const handleMeetingEnd = () => {
    setMeetingData(null);
    setScreen('lobby');
  };

  if (screen === 'meeting' && meetingData) {
    return (
      <MeetingRoom
        roomId={meetingData.roomId}
        token={meetingData.token}
        displayName={displayName}
        onMeetingEnd={handleMeetingEnd}
      />
    );
  }

  return (
    <div style={styles.lobby}>
      <div style={styles.card}>
        <h1 style={styles.title}>📹 VideoSDK Meeting</h1>
        <p style={styles.subtitle}>Create a new meeting room</p>

        <input
          style={styles.input}
          type="text"
          placeholder="Your Name (required)"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
        />

        <input
          style={styles.input}
          type="text"
          placeholder="Custom Room ID (optional)"
          value={customRoomId}
          onChange={(e) => setCustomRoomId(e.target.value)}
        />

        {error && <p style={styles.error}>{error}</p>}

        <button
          style={{ ...styles.btn, opacity: loading ? 0.7 : 1 }}
          onClick={handleCreateMeeting}
          disabled={loading}
        >
          {loading ? 'Creating...' : '+ Create Meeting'}
        </button>
      </div>
    </div>
  );
}

const styles = {
  lobby: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: '#1a1a2e',
  },
  card: {
    background: '#16213e',
    borderRadius: 16,
    padding: '40px 32px',
    width: 380,
    boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  title: {
    color: '#fff',
    margin: 0,
    fontSize: 24,
    fontWeight: 700,
    textAlign: 'center',
  },
  subtitle: {
    color: '#a0a0c0',
    margin: 0,
    fontSize: 14,
    textAlign: 'center',
  },
  input: {
    padding: '12px 14px',
    borderRadius: 8,
    border: '1px solid #0f3460',
    background: '#0f3460',
    color: '#fff',
    fontSize: 15,
    outline: 'none',
  },
  btn: {
    padding: '13px',
    borderRadius: 8,
    border: 'none',
    background: '#e94560',
    color: '#fff',
    fontSize: 16,
    fontWeight: 700,
    cursor: 'pointer',
    marginTop: 4,
  },
  error: {
    color: '#ff6b6b',
    fontSize: 13,
    margin: 0,
  },
};
```

---

## 5. Webhook Events Reference

VideoSDK sends `POST` requests to your `WEBHOOK_URL` with this shape:

```json
{
  "type": "participant-left",
  "data": {
    "roomId": "abc-xyzw-lmno",
    "sessionId": "...",
    "participant": {
      "id": "participant_id",
      "displayName": "Tutor John",
      "mode": "CONFERENCE"
    }
  }
}
```

| Event | When Triggered |
|---|---|
| `session-started` | First participant joins |
| `session-ended` | All participants have left or session is ended via API |
| `participant-joined` | A participant joins the room |
| `participant-left` | A participant leaves the room |
| `hls-started` | HLS stream goes live |
| `hls-stopped` | HLS stream ends |

> **Dev tip:** Use [ngrok](https://ngrok.com/) to expose your local backend — `ngrok http 8000` — and set the resulting URL as `WEBHOOK_URL` in `.env`.

---

## 6. Tutor-Left Session Timer Logic

```
participant-left event arrives
         │
         ▼
  Is displayName == "tutor"?
         │
    Yes  │   No → ignore
         ▼
  Start 10-minute setTimeout
         │
         ├─── participant-joined event arrives
         │         │
         │    Is displayName == "tutor"?
         │         │
         │    Yes  → clearTimeout → session continues
         │    No   → ignore
         │
         ▼ (10 min elapsed — tutor never returned)
  Call POST /v2/sessions/end { roomId }
         │
         ▼
   Session terminated
```

**Key implementation details:**
- Timers are stored in a `Map`/object keyed by `roomId` so multiple rooms work independently.
- The backend always sends `200` to the webhook immediately before processing, preventing VideoSDK retry floods.
- Tutor detection uses `name.toLowerCase().includes('tutor')` — adjust to match your exact naming convention.

---

## 7. Flow Diagram

```
Frontend                    Backend                  VideoSDK API
   │                           │                          │
   │  POST /create-meeting     │                          │
   │──────────────────────────►│                          │
   │                           │  POST /v2/rooms          │
   │                           │  (customRoomId,          │
   │                           │   autoStartConfig.hls,   │
   │                           │   webhook,               │
   │                           │   keepSessionAliveOnEmpty)│
   │                           │─────────────────────────►│
   │                           │◄─────────────────────────│
   │                           │   { roomId }             │
   │◄──────────────────────────│                          │
   │  { roomId, token }        │                          │
   │                           │                          │
   │  Join via React SDK       │                          │
   │  (MeetingProvider)        │                          │
   │──────────────────────────────────────────────────────►
   │                           │                          │
   │  [Meeting in progress]    │                          │
   │                           │                          │
   │                      ◄────┤ Webhook: participant-left│
   │                           │ (tutor left)             │
   │                           │ Start 10-min timer       │
   │                           │                          │
   │                    [10 min passes]                   │
   │                           │                          │
   │                           │  POST /v2/sessions/end   │
   │                           │─────────────────────────►│
   │                           │                          │
   │  onMeetingLeft callback   │◄── Webhook: session-ended│
   │◄──────────────────────────┤                          │
```

---

## 8. Running the Project

### Start the Backend

```bash
cd backend
cp .env.example .env   # fill in VIDEOSDK_API_KEY, VIDEOSDK_SECRET, WEBHOOK_URL
npm install
npm run dev
```

### Expose Webhook (local dev)

```bash
# In a separate terminal
ngrok http 8000
# Copy the https URL → paste into backend/.env as WEBHOOK_URL
# Restart the backend after updating .env
```

### Start the Frontend

```bash
cd frontend
cp .env.example .env   # set REACT_APP_BACKEND_URL=http://localhost:8000
npm install
npm start
```

### Test the Full Flow

1. Open `http://localhost:3000` in two browser tabs.
2. Tab 1: Enter name `Tutor John`, click **Create Meeting** — note the `roomId` in the console.
3. Tab 2: Use the same room by adjusting `App.js` to support joining (or open with a different name).
4. Leave from the "tutor" tab and watch backend logs — you'll see the 10-minute timer start.
5. Rejoin within 10 minutes to see the timer cancel.

---

## Notes & Next Steps

- **Token refresh:** The frontend token expires in 120 minutes. For long sessions, implement a token refresh endpoint and pass a `getToken` callback to `MeetingProvider`.
- **Role-based end meeting:** Only the host/tutor should be able to call `end()`. Enforce this via a role check on the frontend or a protected backend route.
- **Webhook verification:** VideoSDK supports webhook signature verification — see [Webhook Verification](https://docs.videosdk.live/api-reference/realtime-communication/webhook-verification) to add HMAC validation.
- **Production:** Replace `keepSessionAliveOnEmpty: true` with `autoCloseConfig` if you want automatic cleanup after a timeout.
- **HLS viewer:** To let students watch without joining as a participant, use the HLS playback URL returned by the `hls-started` webhook event with a player like `hls.js`.
