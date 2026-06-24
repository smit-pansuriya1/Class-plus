require("dotenv").config();

const express = require("express");

const app = express();
const PORT = process.env.WEBHOOK_PORT || 9000;
const BACKEND_WEBHOOK_FORWARD_URL =
  process.env.BACKEND_WEBHOOK_FORWARD_URL || "http://localhost:8000/webhook";
const FORWARDED_WEBHOOK_TYPES = new Set([
  "participant-joined",
  "participant-left",
  "session-started",
  "session-ended",
]);

app.use(express.json({ limit: "2mb" }));

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "basic-webhook-server",
  });
});

async function receiveWebhook(req, res) {
  const webhookType = req.body?.webhookType || req.body?.type;

  res.status(200).json({ received: true });

  if (!FORWARDED_WEBHOOK_TYPES.has(webhookType)) {
    return;
  }

  console.log("[Webhook]", new Date().toISOString(), webhookType, JSON.stringify(req.body?.data || {}));

  try {
    const response = await fetch(BACKEND_WEBHOOK_FORWARD_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(req.body),
    });

    if (!response.ok) {
      console.error(
        `[WebhookForward] Backend returned ${response.status} for ${BACKEND_WEBHOOK_FORWARD_URL}`
      );
      return;
    }

    console.log(`[WebhookForward] Forwarded to ${BACKEND_WEBHOOK_FORWARD_URL}`);
  } catch (error) {
    console.error("[WebhookForward] Failed:", error.message);
  }
}

app.post("/webhook", receiveWebhook);
app.post("/", receiveWebhook);

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Basic webhook server running on http://localhost:${PORT}`);
  console.log(`Webhook endpoint: http://localhost:${PORT}/webhook`);
  console.log(`Forwarding webhook events to: ${BACKEND_WEBHOOK_FORWARD_URL}`);
});
