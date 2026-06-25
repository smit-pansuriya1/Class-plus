require("dotenv").config();

const cors = require("cors");
const express = require("express");
const jwt = require("jsonwebtoken");

const app = express();
const PORT = process.env.PORT || 8000;
// const VIDEOSDK_API_BASE_URL = "https://api.videosdk.live";
// const VIDEOSDK_API_BASE_URL = "https://api.classplus-dev.videosdk.live"; // dev
const VIDEOSDK_API_BASE_URL = "https://api.classplus-prod.videosdk.live";
const TUTOR_LEFT_TIMEOUT_MS = Number(process.env.TUTOR_LEFT_TIMEOUT_MS || 10 * 60 * 1000);
const TUTOR_TIMER_INTERVAL_MS = 1000;
const LOGGED_WEBHOOK_TYPES = new Set([
  "participant-joined",
  "participant-left",
  "session-started",
  "session-ended",
  "transcoding-*"
]);

// add here multiple 
const allowedOrigins = [
  process.env.FRONTEND_ORIGIN || "http://localhost:3000",
  "http://10.0.1.16:3000"
];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. Postman, mobile apps)
      if (!origin) return callback(null, true);

      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      return callback(new Error("Not allowed by CORS"));
    },
  })
);
app.use(express.json({ limit: "1mb" }));

const tutorTimers = {};
const endedSessions = new Set();

function assertVideoSdkEnv() {
  const missing = ["VIDEOSDK_API_KEY", "VIDEOSDK_SECRET"].filter((key) => !process.env[key]);

  if (missing.length) {
    const message = `Missing required environment variable${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`;
    const error = new Error(message);
    error.statusCode = 500;
    throw error;
  }
}

function generateToken(roles = ["rtc", "crawler"]) {
  assertVideoSdkEnv();

  const payload = {
    apikey: process.env.VIDEOSDK_API_KEY,
    permissions: ["allow_join", "allow_mod"],
    version: 2,
    // roles,
  };

  return jwt.sign(payload, process.env.VIDEOSDK_SECRET, {
    algorithm: "HS256",
    expiresIn: "120m",
  });
}

function buildCreateRoomPayload(customRoomId) {
  const payload = {
    ...(customRoomId && { customRoomId }),
    autoStartConfig: {
      hls: {
        config: {
          layout: {
            type: "GRID",
            priority: "SPEAKER",
            gridSize: 4,
          },
          theme: "DARK",
          mode: "video-and-audio",
          quality: "high",
          orientation: "landscape",
        },
      },
    },
    keepSessionAliveOnEmpty: true,
    autoCloseConfig: {
      type: "session-ends",
      duration: 10
    },
  };

  if (process.env.WEBHOOK_URL) {
    payload.webhook = {
      endPoint: normalizeWebhookEndpoint(process.env.WEBHOOK_URL),
      events: [
        "participant-joined",
        "participant-left",
        "session-started",
        "session-ended",
        "hls-*",
      ],
    };
  }

  return payload;
}

function normalizeWebhookEndpoint(webhookUrl) {
  const trimmedUrl = String(webhookUrl || "").trim();

  if (!trimmedUrl) {
    return "";
  }

  try {
    const url = new URL(trimmedUrl);

    if (!url.pathname || url.pathname === "/") {
      url.pathname = "/webhook";
    }

    return url.toString();
  } catch (error) {
    return trimmedUrl.endsWith("/webhook") ? trimmedUrl : `${trimmedUrl.replace(/\/$/, "")}/webhook`;
  }
}

async function readVideoSdkResponse(response) {
  const text = await response.text();

  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    return { message: text };
  }
}

async function createVideoSdkRoom(customRoomId) {
  const token = generateToken();
  const response = await fetch(`${VIDEOSDK_API_BASE_URL}/v2/rooms`, {
    method: "POST",
    headers: {
      Authorization: token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(buildCreateRoomPayload(customRoomId)),
  });

  const data = await readVideoSdkResponse(response);

  if (!response.ok) {
    const error = new Error("VideoSDK room creation failed");
    error.statusCode = response.status;
    error.details = data;
    throw error;
  }

  return data;
}

async function endSession(roomId) {
  try {
    const token = generateToken(["crawler"]);
    const response = await fetch(`${VIDEOSDK_API_BASE_URL}/v2/sessions/end`, {
      method: "POST",
      headers: {
        Authorization: token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ roomId }),
    });

    const data = await readVideoSdkResponse(response);

    if (!response.ok) {
      const error = new Error("VideoSDK session end failed");
      error.statusCode = response.status;
      error.details = data;
      throw error;
    }

    return data;
  } catch (error) {
    console.error("[EndSession] ❌", error.details || error.message);
    throw error;
  }
}

function normalizeWebhookValue(value = "") {
  return String(value || "").trim().toLowerCase();
}

// Participant id format: <5 digits>_<roleCode>, roleCode 3 = tutor, 1 = student.
// Keep in sync with ROLE_CODES on the frontend.
const TUTOR_ROLE_CODE = "3";

function getWebhookParticipantId(data = {}) {
  return String(
    data.participantId || data.participant?.id || data.id || ""
  ).trim();
}

function getWebhookParticipantName(data = {}) {
  return normalizeWebhookValue(
    data.participantName ||
    data.name ||
    data.participant?.displayName ||
    data.participant?.name ||
    data.displayName
  );
}

function getWebhookIsTutorFlag(data = {}) {
  return (
    data.isTutor === true ||
    data.metaData?.isTutor === true ||
    data.participant?.metaData?.isTutor === true
  );
}

function isTutorWebhookData(data = {}) {
  const participantId = getWebhookParticipantId(data);
  const participantName = getWebhookParticipantName(data);

  // Tutor is identified by (in order): the isTutor metaData flag, the role code
  // segment after the last underscore in the participant id, or the name prefix.
  const roleCode = participantId.includes("_")
    ? participantId.slice(participantId.lastIndexOf("_") + 1)
    : "";
  return (
    getWebhookIsTutorFlag(data) ||
    roleCode === TUTOR_ROLE_CODE ||
    participantName.startsWith("tutor")
  );
}

// --- Tutor-left countdown feed (Server-Sent Events) -------------------------
// The same countdown the backend logs is streamed to participants so the
// student side can show "class ends in MM:SS" while the tutor is away.
const TUTOR_LEFT_TIMEOUT_SECONDS = Math.ceil(TUTOR_LEFT_TIMEOUT_MS / 1000);
const tutorTimerClients = new Set();

function broadcastTutorTimer(payload) {
  const message = `data: ${JSON.stringify(payload)}\n\n`;
  for (const client of tutorTimerClients) {
    client.write(message);
  }
}

function clearTutorTimer(meetingId) {
  const timerState = tutorTimers[meetingId];
  if (timerState) {
    clearInterval(timerState.interval);
    delete tutorTimers[meetingId];
    broadcastTutorTimer({ status: "cleared", meetingId });
  }
}

function getWebhookMeetingId(data = {}) {
  return data.meetingId || data.roomId || data.room?.roomId || data.session?.roomId;
}

function startTutorTimer(meetingId) {
  clearTutorTimer(meetingId);

  let remainingSeconds = TUTOR_LEFT_TIMEOUT_SECONDS;
  const state = { interval: null, startedAt: Date.now(), remainingSeconds };

  const broadcastRunning = () => {
    broadcastTutorTimer({
      status: "running",
      meetingId,
      remainingSeconds,
      totalSeconds: TUTOR_LEFT_TIMEOUT_SECONDS,
    });
  };

  broadcastRunning();

  const interval = setInterval(async () => {
    remainingSeconds -= 1;
    state.remainingSeconds = remainingSeconds;

    if (remainingSeconds <= 0) {
      clearInterval(interval);
      delete tutorTimers[meetingId];
      broadcastTutorTimer({ status: "expired", meetingId, remainingSeconds: 0 });

      try {
        await endSession(meetingId);
      } catch (error) {
        // endSession surfaces the failure to its caller.
      }

      return;
    }

    broadcastRunning();
  }, TUTOR_TIMER_INTERVAL_MS);

  state.interval = interval;
  interval.unref?.();
  tutorTimers[meetingId] = state;
}

function handleWebhookEvent(event) {
  const webhookType = event?.webhookType || event?.type;
  const data = event?.data || {};

  if (!LOGGED_WEBHOOK_TYPES.has(webhookType)) {
    return;
  }

  const meetingId = getWebhookMeetingId(data);

  if (!meetingId) {
    return;
  }

  if (webhookType === "participant-left" && isTutorWebhookData(data)) {
    if (endedSessions.has(meetingId)) {
      return;
    }
    startTutorTimer(meetingId);
    return;
  }

  if (webhookType === "participant-joined" && isTutorWebhookData(data)) {
    clearTutorTimer(meetingId);
    return;
  }

  if (webhookType === "session-ended") {
    endedSessions.add(meetingId);
    setTimeout(() => {
      endedSessions.delete(meetingId);
    }, 15 * 60 * 1000);
    clearTutorTimer(meetingId);
  }
}

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    timers: Object.keys(tutorTimers).length,
  });
});

app.post("/create-meeting", async (req, res) => {
  try {
    const customRoomId = String(req.body?.customRoomId || "").trim();
    const room = await createVideoSdkRoom(customRoomId);

    res.json({
      roomId: room.roomId,
      token: generateToken(),
    });
  } catch (error) {
    console.error("[CreateMeeting] Error:", error.details || error.message);
    res.status(error.statusCode || 500).json({
      error: error.message || "Failed to create meeting",
      details: error.details,
    });
  }
});

app.post("/join-meeting", async (req, res) => {
  try {
    const roomId = String(req.body?.roomId || "").trim();

    if (!roomId) {
      return res.status(400).json({ error: "roomId required" });
    }

    res.json({
      roomId,
      token: generateToken(),
    });
  } catch (error) {
    console.error("[JoinMeeting] Error:", error.details || error.message);
    res.status(error.statusCode || 500).json({
      error: error.message || "Failed to create meeting token",
      details: error.details,
    });
  }
});

app.post("/end-meeting", async (req, res) => {
  try {
    const roomId = String(req.body?.roomId || "").trim();
    if (!roomId) {
      return res.status(400).json({ error: "roomId required" });
    }
    const result = await endSession(roomId);
    endedSessions.add(roomId);
    setTimeout(() => {
      endedSessions.delete(roomId);
    }, 15 * 60 * 1000);
    clearTutorTimer(roomId);
    res.json({
      success: true,
      result,
    });
  } catch (error) {
    if (error.details?.message === "Session not found or already ended.") {
      endedSessions.add(roomId);
      setTimeout(() => {
        endedSessions.delete(roomId);
      }, 15 * 60 * 1000);
      clearTutorTimer(roomId);
      return res.json({
        success: true,
        message: "Session already ended.",
      });
    }
    console.error("[EndMeeting] Error:", error.details || error.message);
    res.status(error.statusCode || 500).json({
      error: error.message || "Failed to end meeting",
      details: error.details,
    });
  }
});

// --- Live webhook event feed (Server-Sent Events) ---------------------------
// Every webhook the backend receives is buffered and pushed to any connected
// browser (the tutor's live "Webhook events" panel) over SSE.
const webhookEventClients = new Set();
const recentWebhookEvents = [];
const MAX_RECENT_WEBHOOK_EVENTS = 100;

function recordAndBroadcastWebhookEvent(event) {
  const entry = {
    type: event?.webhookType || event?.type || "unknown",
    data: event?.data || {},
    receivedAt: new Date().toISOString(),
  };

  recentWebhookEvents.push(entry);
  if (recentWebhookEvents.length > MAX_RECENT_WEBHOOK_EVENTS) {
    recentWebhookEvents.shift();
  }

  const payload = `data: ${JSON.stringify(entry)}\n\n`;
  for (const client of webhookEventClients) {
    client.write(payload);
  }
}

app.get("/webhook-events/stream", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write("retry: 3000\n\n");

  // Replay recent events so a tutor opening the panel sees existing history.
  for (const entry of recentWebhookEvents) {
    res.write(`data: ${JSON.stringify(entry)}\n\n`);
  }

  webhookEventClients.add(res);

  const keepAlive = setInterval(() => res.write(": ping\n\n"), 25000);
  keepAlive.unref?.();

  req.on("close", () => {
    clearInterval(keepAlive);
    webhookEventClients.delete(res);
  });
});

app.get("/tutor-timer/stream", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write("retry: 3000\n\n");

  // Replay any currently-running timers so a participant connecting mid-countdown
  // immediately sees the remaining time.
  for (const [meetingId, state] of Object.entries(tutorTimers)) {
    res.write(
      `data: ${JSON.stringify({
        status: "running",
        meetingId,
        remainingSeconds: state.remainingSeconds,
        totalSeconds: TUTOR_LEFT_TIMEOUT_SECONDS,
      })}\n\n`
    );
  }

  tutorTimerClients.add(res);

  const keepAlive = setInterval(() => res.write(": ping\n\n"), 25000);
  keepAlive.unref?.();

  req.on("close", () => {
    clearInterval(keepAlive);
    tutorTimerClients.delete(res);
  });
});

function receiveWebhook(req, res) {
  const event = req.body;

  res.sendStatus(200);

  recordAndBroadcastWebhookEvent(event);

  try {
    handleWebhookEvent(event);
  } catch (error) {
    console.error("[Webhook] Error:", error);
  }
}

app.post("/webhook", receiveWebhook);
app.post("/", receiveWebhook);

app.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);

  if (!process.env.WEBHOOK_URL) {
    console.warn("WEBHOOK_URL is not set. Tutor-left timers will not receive VideoSDK webhook events.");
  }
});
