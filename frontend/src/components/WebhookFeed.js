import { Radio, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BACKEND_URL } from "../api";

const MAX_EVENTS = 100;

export default function WebhookFeed({ onClose }) {
  const [events, setEvents] = useState([]);
  const [connected, setConnected] = useState(false);
  const listRef = useRef(null);

  useEffect(() => {
    const source = new EventSource(`${BACKEND_URL}/webhook-events/stream`);

    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        setEvents((prev) => [...prev, parsed].slice(-MAX_EVENTS));
      } catch (error) {
        console.error("[WebhookFeed] bad event", error);
      }
    };

    return () => source.close();
  }, []);

  // Auto-scroll to the newest event.
  useEffect(() => {
    const node = listRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [events]);

  return (
    <aside className="side-panel" aria-label="Webhook events">
      <header className="side-panel-header">
        <h2>
          Webhook events
          <span className={`feed-status ${connected ? "on" : "off"}`}>
            <Radio size={12} /> {connected ? "live" : "offline"}
          </span>
        </h2>
        <button type="button" className="side-panel-close" onClick={onClose} aria-label="Close feed">
          <X size={18} />
        </button>
      </header>

      <div className="webhook-events" ref={listRef}>
        {events.length === 0 ? (
          <p className="chat-empty">Waiting for webhook events from VideoSDK...</p>
        ) : (
          events.map((event, index) => (
            <article className="webhook-event" key={`${event.receivedAt}-${index}`}>
              <div className="webhook-event-head">
                <span className="webhook-type">{event.type}</span>
                <time>{new Date(event.receivedAt).toLocaleTimeString()}</time>
              </div>
              <pre className="webhook-data">{JSON.stringify(event.data, null, 2)}</pre>
            </article>
          ))
        )}
      </div>
    </aside>
  );
}
