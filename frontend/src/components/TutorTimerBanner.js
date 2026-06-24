import { Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { BACKEND_URL } from "../api";

function formatCountdown(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

// Mirrors the backend tutor-left countdown over SSE so students see how long the
// tutor has to return before the class auto-ends.
export default function TutorTimerBanner({ roomId }) {
  const [remaining, setRemaining] = useState(null);

  useEffect(() => {
    const source = new EventSource(`${BACKEND_URL}/tutor-timer/stream`);

    source.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);

        // Only react to this room's timer.
        if (message.meetingId && roomId && message.meetingId !== roomId) {
          return;
        }

        if (message.status === "running") {
          setRemaining(message.remainingSeconds);
        } else {
          // "cleared" (tutor returned) or "expired" (session ending).
          setRemaining(null);
        }
      } catch (error) {
        console.error("[TutorTimerBanner] bad event", error);
      }
    };

    return () => source.close();
  }, [roomId]);

  if (remaining == null) {
    return null;
  }

  return (
    <div className="tutor-timer-banner" role="status" aria-live="polite">
      <Clock size={16} />
      <span>
        Tutor stepped away — class ends in <strong>{formatCountdown(remaining)}</strong> if they
        don&apos;t return.
      </span>
    </div>
  );
}
