import {
  createMicrophoneAudioTrack,
  MeetingProvider,
  useMeeting,
  useParticipant,
  usePubSub,
} from "@videosdk.live/react-sdk";
import { Check, Copy, Hand, Radio, UserMinus, UsersRound, X } from "lucide-react";
import { useState } from "react";
import {
  AUDIENCE_MODE,
  MODES,
  RAISE_HAND_TOPIC,
  changeModeTopic,
  parseMessage,
} from "../constants";
import ChatPanel from "./ChatPanel";
import Controls from "./Controls";
import HlsPlayer from "./HlsPlayer";
import ParticipantTile from "./ParticipantTile";
import PresenterView from "./PresenterView";
import TutorTimerBanner from "./TutorTimerBanner";
// Webhook events panel hidden for now — re-enable the import + usages below to restore it.
// import WebhookFeed from "./WebhookFeed";

// Only participants actively sending media (the tutor + promoted students)
// belong on the stage. Audience members (RECV_ONLY / SIGNALLING_ONLY) still
// appear in meeting.participants, so filter them out here.
function StageTile({ participantId }) {
  const { mode } = useParticipant(participantId);

  if (mode && mode !== MODES.SEND_AND_RECV) {
    return null;
  }

  return <ParticipantTile participantId={participantId} />;
}

// One row in the tutor's panel. Binds a publisher to the student's personal
// change-mode topic so the tutor can promote (SEND_AND_RECV) or demote
// (SIGNALLING_ONLY) that specific participant.
function StudentModeRow({ participantId, name, variant, onResolve }) {
  const { publish } = usePubSub(changeModeTopic(participantId));

  const promote = () => {
    publish(JSON.stringify({ mode: MODES.SEND_AND_RECV }), { persist: false });
    onResolve(participantId, "active");
  };

  const demote = () => {
    publish(JSON.stringify({ mode: AUDIENCE_MODE }), { persist: false });
    onResolve(participantId, "removed");
  };

  return (
    <li className="request-row">
      <span className="request-name">{name || "Student"}</span>
      {variant === "pending" ? (
        <div className="request-actions">
          <button type="button" className="request-accept" onClick={promote}>
            <Check size={16} /> Accept
          </button>
          <button
            type="button"
            className="request-dismiss"
            onClick={() => onResolve(participantId, "dismissed")}
          >
            <X size={16} />
          </button>
        </div>
      ) : (
        <button type="button" className="request-remove" onClick={demote}>
          <UserMinus size={16} /> Remove
        </button>
      )}
    </li>
  );
}

function MeetingSurface({ roomId, role, audienceMode, onMeetingEnd }) {
  const [status, setStatus] = useState("joining");
  const [copied, setCopied] = useState(false);
  const [localMode, setLocalMode] = useState(
    role === "tutor" ? MODES.SEND_AND_RECV : audienceMode
  );
  const [handRaised, setHandRaised] = useState(false);
  const [requests, setRequests] = useState([]); // tutor: pending raise-hands
  const [active, setActive] = useState([]); // tutor: promoted students
  const [activePanel, setActivePanel] = useState(null); // "chat" | "webhooks" | null

  const isTutor = role === "tutor";

  const togglePanel = (panel) =>
    setActivePanel((current) => (current === panel ? null : panel));

  const meeting = useMeeting({
    onMeetingJoined: async () => {
      setStatus("live");

      // Everyone joins with mic + camera off. The tutor then starts both:
      // the webcam with the default camera (no custom track) and the mic with
      // a custom audio track.
      if (isTutor) {
        try {
          meeting.enableWebcam();
          const audioTrack = await createMicrophoneAudioTrack({
            encoderConfig: "high_quality",
            noiseConfig: {
              noiseSuppression: true,
              echoCancellation: true,
              autoGainControl: true,
            },
          });
          meeting.unmuteMic(audioTrack);
        } catch (error) {
          console.error("[Tutor] failed to start media", error);
        }
      }
    },
    onMeetingLeft: onMeetingEnd,
    onError: (error) => {
      console.error("[VideoSDK]", error);
      setStatus("error");
    },
  });

  const localParticipantId = meeting.localParticipant?.id;
  const localName = meeting.localParticipant?.displayName;

  // Shared raise-hand topic: students publish, the tutor listens.
  // PubSub messages must be strings, so payloads are JSON-encoded.
  const { publish: publishRaiseHand } = usePubSub(RAISE_HAND_TOPIC, {
    onMessageReceived: ({ message }) => {
      const payload = parseMessage(message);

      if (!isTutor || !payload?.participantId) {
        return;
      }

      setRequests((prev) =>
        prev.some((req) => req.participantId === payload.participantId) ||
        active.some((stu) => stu.participantId === payload.participantId)
          ? prev
          : [...prev, { participantId: payload.participantId, name: payload.name }]
      );
    },
  });

  // Each participant listens on its own topic for tutor-issued mode changes.
  // Note: don't gate on the current mode here — the usePubSub callback closes
  // over a stale localMode, which would make a demote back to the audience mode
  // (after a promote) look like a no-op. changeMode is safe to call idempotently.
  usePubSub(changeModeTopic(localParticipantId), {
    onMessageReceived: ({ message }) => {
      const requested = parseMessage(message)?.mode;

      if (!requested) {
        return;
      }

      // Promote → SEND_AND_RECV; any demote returns this participant to its own
      // audience mode (HLS = SIGNALLING_ONLY, zero-lag = RECV_ONLY).
      const nextMode =
        requested === MODES.SEND_AND_RECV ? MODES.SEND_AND_RECV : audienceMode;

      meeting.changeMode(nextMode);
      setLocalMode(nextMode);
      setHandRaised(false);

      if (nextMode !== MODES.SEND_AND_RECV) {
        meeting.disableWebcam?.();
        meeting.muteMic?.();
        meeting.disableScreenShare?.();
      }
    },
  });

  const handleRaiseHand = () => {
    if (!localParticipantId) {
      return;
    }

    publishRaiseHand(
      JSON.stringify({ participantId: localParticipantId, name: localName }),
      { persist: false }
    );
    setHandRaised(true);
  };

  const resolveRequest = (participantId, outcome) => {
    setRequests((prev) => {
      const target = prev.find((req) => req.participantId === participantId);

      if (outcome === "active" && target) {
        setActive((current) =>
          current.some((stu) => stu.participantId === participantId)
            ? current
            : [...current, target]
        );
      }

      return prev.filter((req) => req.participantId !== participantId);
    });

    if (outcome === "removed") {
      setActive((current) =>
        current.filter((stu) => stu.participantId !== participantId)
      );
    }
  };

  const copyRoomId = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (error) {
      console.error("Unable to copy room ID", error);
    }
  };

  const presenterId = meeting.presenterId;
  const isOnStage = localMode === MODES.SEND_AND_RECV;
  // HLS audience (SIGNALLING_ONLY) watches the broadcast; everyone else
  // (tutor, promoted students, zero-lag RECV_ONLY audience) uses the live grid.
  const showGrid = localMode !== MODES.SIGNALLING_ONLY;
  const participantIds = Array.from(meeting.participants?.keys?.() || []).filter(
    (id) => id !== localParticipantId
  );
  const totalParticipants = participantIds.length + (localParticipantId ? 1 : 0);

  return (
    <div className="meeting-shell">
      <header className="meeting-header">
        <div className="meeting-brand">
          <span className="brand-logo" aria-hidden="true">CP</span>
          <span className="brand-name">ClassPlus</span>
        </div>

        <div className="meeting-meta">
          <span className={`status-pill ${status}`}>
            <Radio size={14} />
            {status}
          </span>
          <button className="room-copy" type="button" onClick={copyRoomId} title="Copy room ID">
            <span>{roomId}</span>
            <Copy size={16} />
          </button>
        </div>

        <div className="participant-count">
          <UsersRound size={18} />
          <span>{totalParticipants}</span>
        </div>
      </header>

      <TutorTimerBanner roomId={roomId} />

      {showGrid && presenterId ? <PresenterView presenterId={presenterId} /> : null}

      {isTutor && (requests.length > 0 || active.length > 0) ? (
        <aside className="request-panel" aria-label="Raise-hand requests">
          {requests.length > 0 ? (
            <div className="request-group">
              <h2>
                <Hand size={16} /> Requests
              </h2>
              <ul>
                {requests.map((req) => (
                  <StudentModeRow
                    key={req.participantId}
                    participantId={req.participantId}
                    name={req.name}
                    variant="pending"
                    onResolve={resolveRequest}
                  />
                ))}
              </ul>
            </div>
          ) : null}

          {active.length > 0 ? (
            <div className="request-group">
              <h2>On stage</h2>
              <ul>
                {active.map((stu) => (
                  <StudentModeRow
                    key={stu.participantId}
                    participantId={stu.participantId}
                    name={stu.name}
                    variant="active"
                    onResolve={resolveRequest}
                  />
                ))}
              </ul>
            </div>
          ) : null}
        </aside>
      ) : null}

      {showGrid ? (
        <section className="participant-grid" aria-label="Participants">
          {isOnStage && localParticipantId ? (
            <ParticipantTile participantId={localParticipantId} />
          ) : null}

          {participantIds.map((participantId) => (
            <StageTile key={participantId} participantId={participantId} />
          ))}
        </section>
      ) : (
        <HlsPlayer />
      )}

      {activePanel === "chat" ? <ChatPanel onClose={() => setActivePanel(null)} /> : null}
      {/* Webhook events panel hidden for now.
      {activePanel === "webhooks" && isTutor ? (
        <WebhookFeed onClose={() => setActivePanel(null)} />
      ) : null} */}

      {copied ? <div className="toast">Room ID copied</div> : null}

      <Controls
        roomId={roomId}
        role={role}
        localMode={localMode}
        handRaised={handRaised}
        onRaiseHand={handleRaiseHand}
        canEndMeeting={isTutor}
        onMeetingEnd={onMeetingEnd}
        activePanel={activePanel}
        onToggleChat={() => togglePanel("chat")}
        onToggleWebhooks={null}
      />
    </div>
  );
}

export default function MeetingRoom({
  roomId,
  token,
  displayName,
  participantId,
  role,
  audienceMode = AUDIENCE_MODE,
  onMeetingEnd,
}) {
  const joinMode = role === "tutor" ? MODES.SEND_AND_RECV : audienceMode;

  return (
    <MeetingProvider
      config={{
        meetingId: roomId,
        participantId,
        micEnabled: false,
        webcamEnabled: false,
        name: displayName,
        mode: joinMode,
        isTutor: role === "tutor",
        metaData: {
          role,
          isTutor: role === "tutor",
        },
        multiStream: true,
        debugMode: true,
        signalingBaseUrl: "api.classplus-prod.videosdk.live",
      }}
      token={token}
      joinWithoutUserInteraction
    >
      <MeetingSurface
        roomId={roomId}
        role={role}
        audienceMode={audienceMode}
        onMeetingEnd={onMeetingEnd}
      />
    </MeetingProvider>
  );
}
