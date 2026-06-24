import { Loader2, LogIn, Plus, ShieldCheck, UserRound } from "lucide-react";
import { useMemo, useState } from "react";
import { createMeeting, joinMeeting } from "./api";
import MeetingRoom from "./components/MeetingRoom";
import { MODES } from "./constants";

const modes = {
  create: "create",
  join: "join",
};

// How a student watches the class before being promoted.
const joinTypes = {
  hls: "hls", // SIGNALLING_ONLY — watch the (delayed) HLS broadcast
  zeroLag: "zero-lag", // RECV_ONLY — watch the tutor's live WebRTC (low latency)
};

// A tutor's display name always starts with "Tutor " so the backend can detect
// the tutor from the webhook participantName (used by the tutor-left timer).
function normalizeDisplayName(name, role) {
  const trimmed = name.trim();

  if (role === "tutor" && !trimmed.toLowerCase().startsWith("tutor")) {
    return `Tutor ${trimmed}`;
  }

  return trimmed;
}

// Participant id format: <5 digits>_<roleCode>, where roleCode is 3 for a tutor
// and 1 for a student (e.g. 48217_3, 90432_1). The backend infers the role from
// this suffix, so keep it in sync with ROLE_CODES on the server.
const ROLE_CODES = { tutor: "3", student: "1" };

function createParticipantId(role) {
  const fiveDigits = Math.floor(10000 + Math.random() * 90000);
  const roleCode = ROLE_CODES[role] || ROLE_CODES.student;

  return `${fiveDigits}_${roleCode}`;
}

export default function App() {
  const [mode, setMode] = useState(modes.create);
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState("student");
  const [studentJoinType, setStudentJoinType] = useState(joinTypes.hls);
  const [customRoomId, setCustomRoomId] = useState("");
  const [joinRoomId, setJoinRoomId] = useState("");
  const [meetingData, setMeetingData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Only a tutor can create a meeting; the Create tab forces the tutor role.
  const effectiveRole = mode === modes.create ? "tutor" : role;

  // Students choose their pre-promotion mode; tutors always send and receive.
  const audienceMode =
    effectiveRole === "tutor"
      ? MODES.SEND_AND_RECV
      : studentJoinType === joinTypes.zeroLag
      ? MODES.RECV_ONLY
      : MODES.SIGNALLING_ONLY;

  const meetingDisplayName = useMemo(
    () => normalizeDisplayName(displayName, effectiveRole),
    [displayName, effectiveRole]
  );
  const participantId = useMemo(
    () => createParticipantId(effectiveRole),
    [effectiveRole]
  );

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (!displayName.trim()) {
      setError("Enter a display name.");
      return;
    }

    if (mode === modes.join && !joinRoomId.trim()) {
      setError("Enter a room ID.");
      return;
    }

    setLoading(true);
    setError("");

    try {
      const data =
        mode === modes.create
          ? await createMeeting(customRoomId.trim())
          : await joinMeeting(joinRoomId.trim());

      setMeetingData(data);
    } catch (requestError) {
      setError(requestError.message || "Meeting request failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleMeetingEnd = () => {
    setMeetingData(null);
  };

  if (meetingData) {
    return (
      <MeetingRoom
        roomId={meetingData.roomId}
        token={meetingData.token}
        displayName={meetingDisplayName}
        participantId={participantId}
        role={effectiveRole}
        audienceMode={audienceMode}
        onMeetingEnd={handleMeetingEnd}
      />
    );
  }

  return (
    <main className="lobby-shell">
      <section className="lobby-panel" aria-labelledby="meeting-title">
        <div className="lobby-heading">
          <span className="brand-mark" aria-hidden="true">
            <ShieldCheck size={24} />
          </span>
          <div>
            <h1 id="meeting-title">ClassPlus</h1>
            <p>Live class room</p>
          </div>
        </div>

        <div className="mode-tabs" role="tablist" aria-label="Meeting mode">
          <button
            type="button"
            className={mode === modes.create ? "active" : ""}
            onClick={() => setMode(modes.create)}
          >
            <Plus size={16} />
            Create
          </button>
          <button
            type="button"
            className={mode === modes.join ? "active" : ""}
            onClick={() => setMode(modes.join)}
          >
            <LogIn size={16} />
            Join
          </button>
        </div>

        <form className="lobby-form" onSubmit={handleSubmit}>
          <label>
            <span>{effectiveRole === "tutor" ? "Tutor name" : "Student name"}</span>
            <div className="input-with-icon gap">
              <UserRound size={18} aria-hidden="true" />
              <input
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder={effectiveRole === "tutor" ? "John" : "Ava Patel"}
                autoComplete="name"
              />
            </div>
            {displayName.trim() && effectiveRole === "tutor" ? (
              <small className="field-hint">Joining as {meetingDisplayName}</small>
            ) : null}
          </label>

          {mode === modes.create ? (
            <p className="field-hint">Meetings are created by the tutor.</p>
          ) : (
            <fieldset className="role-fieldset">
              <legend>Role</legend>
              <div className="role-options">
                <label>
                  <input
                    type="radio"
                    name="role"
                    value="student"
                    checked={role === "student"}
                    onChange={(event) => setRole(event.target.value)}
                  />
                  Student
                </label>
                <label>
                  <input
                    type="radio"
                    name="role"
                    value="tutor"
                    checked={role === "tutor"}
                    onChange={(event) => setRole(event.target.value)}
                  />
                  Tutor
                </label>
              </div>
            </fieldset>
          )}

          {mode === modes.join && role === "student" ? (
            <fieldset className="role-fieldset">
              <legend>Watch mode</legend>
              <div className="role-options">
                <label>
                  <input
                    type="radio"
                    name="joinType"
                    value={joinTypes.hls}
                    checked={studentJoinType === joinTypes.hls}
                    onChange={(event) => setStudentJoinType(event.target.value)}
                  />
                  Join as HLS
                </label>
                <label>
                  <input
                    type="radio"
                    name="joinType"
                    value={joinTypes.zeroLag}
                    checked={studentJoinType === joinTypes.zeroLag}
                    onChange={(event) => setStudentJoinType(event.target.value)}
                  />
                  Join as zero lag
                </label>
              </div>
            </fieldset>
          ) : null}

          {mode === modes.create ? (
            <label>
              <span>Custom room ID</span>
              <input
                type="text"
                value={customRoomId}
                onChange={(event) => setCustomRoomId(event.target.value)}
                placeholder="class-plus-demo"
              />
            </label>
          ) : (
            <label>
              <span>Room ID</span>
              <input
                type="text"
                value={joinRoomId}
                onChange={(event) => setJoinRoomId(event.target.value)}
                placeholder="abc-xyzw-lmno"
              />
            </label>
          )}

          {error ? (
            <div className="form-error" role="alert">
              {error}
            </div>
          ) : null}

          <button className="primary-action" type="submit" disabled={loading}>
            {loading ? (
              <Loader2 className="spin" size={18} />
            ) : mode === modes.create ? (
              <Plus size={18} />
            ) : (
              <LogIn size={18} />
            )}
            {loading ? "Working" : mode === modes.create ? "Create meeting" : "Join meeting"}
          </button>
        </form>
      </section>
    </main>
  );
}
