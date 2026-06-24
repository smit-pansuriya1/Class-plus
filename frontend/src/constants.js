import { Constants } from "@videosdk.live/react-sdk";

// VideoSDK participant modes. Fall back to the string literals so this keeps
// working even if the SDK build does not expose the Constants enum at runtime.
const sdkModes = Constants?.modes || {};

export const MODES = {
  SEND_AND_RECV: sdkModes.SEND_AND_RECV || "SEND_AND_RECV",
  SIGNALLING_ONLY: sdkModes.SIGNALLING_ONLY || "SIGNALLING_ONLY",
  RECV_ONLY: sdkModes.RECV_ONLY || "RECV_ONLY",
};

// Audience members watch the HLS broadcast (components/HlsPlayer.js) and publish
// no WebRTC media until a tutor promotes them. Demoting returns them here.
// (Use MODES.RECV_ONLY instead for low-latency live WebRTC viewing that scales
// to ~hundreds rather than the HLS broadcast that scales to thousands.)
export const AUDIENCE_MODE = MODES.SIGNALLING_ONLY;

// Students join as audience; tutors send and receive media.
export function modeForRole(role) {
  return role === "tutor" ? MODES.SEND_AND_RECV : AUDIENCE_MODE;
}

// PubSub topics used for the raise-hand / change-mode handshake.
export const RAISE_HAND_TOPIC = "RAISE_HAND";
export const changeModeTopic = (participantId) => `CHANGE_MODE_${participantId}`;

// PubSub messages must be strings. Payloads are JSON-encoded on publish; this
// decodes them safely on receipt (tolerating already-parsed objects).
export function parseMessage(message) {
  if (message == null) {
    return null;
  }

  if (typeof message === "object") {
    return message;
  }

  try {
    return JSON.parse(message);
  } catch (error) {
    return null;
  }
}
