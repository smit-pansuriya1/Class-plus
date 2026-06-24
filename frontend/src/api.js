export const BACKEND_URL = process.env.REACT_APP_BACKEND_URL || "http://localhost:8000";

async function readResponse(response) {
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

async function request(path, body) {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const data = await readResponse(response);

  if (!response.ok) {
    const message = data.error || data.message || "Request failed";
    const error = new Error(message);
    error.details = data.details;
    throw error;
  }

  return data;
}

export function createMeeting(customRoomId = "") {
  return request("/create-meeting", { customRoomId });
}

export function joinMeeting(roomId = "") {
  return request("/join-meeting", { roomId });
}

export function endMeetingApi(roomId) {
  return request("/end-meeting", { roomId });
}

