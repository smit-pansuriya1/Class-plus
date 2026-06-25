import { usePubSub } from "@videosdk.live/react-sdk";
import { createContext, useContext, useState } from "react";

// Chat lives in its own provider, mounted once for the whole meeting, so:
//  - the CHAT topic is subscribed the entire time (not only when the panel is
//    open), and
//  - incoming messages re-render only chat consumers (ChatPanel), NOT the video
//    grid. The grid is passed as `children` (a stable element), so this
//    provider re-rendering on each message does not re-render it.
const ChatContext = createContext({ messages: [], publish: () => {} });

export function useChat() {
  return useContext(ChatContext);
}

export default function ChatProvider({ children }) {
  const [messages, setMessages] = useState([]);

  const { publish } = usePubSub("CHAT", {
    onMessageReceived: (message) => setMessages((prev) => [...prev, message]),
    onOldMessagesReceived: (oldMessages) => setMessages(oldMessages),
  });

  return (
    <ChatContext.Provider value={{ messages, publish }}>
      {children}
    </ChatContext.Provider>
  );
}
