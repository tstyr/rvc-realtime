import { useCallback, useEffect, useRef, useState } from "react";
import type { DebugChannel, DebugContext, DebugMessage, DebugSample } from "../../api/debug";
import { client } from "../../store";
import { DebugHistory } from "./history";

type CaptureState =
  "idle" | "connecting" | "active" | "error" | "disconnected" | "stream_changed" | "session_limit";

export function useCapture(channel: DebugChannel, connected: boolean) {
  const socket = useRef<WebSocket | null>(null);
  const [history] = useState(() => new DebugHistory());
  const [state, setState] = useState<CaptureState>("idle");
  const [context, setContext] = useState<DebugContext | null>(null);
  const [sample, setSample] = useState<DebugSample | null>(null);

  const close = useCallback(() => {
    const current = socket.current;
    socket.current = null;
    current?.close();
  }, []);

  useEffect(() => close, [close]);
  useEffect(() => {
    if (!connected && socket.current) {
      close();
      setState("disconnected");
    }
  }, [close, connected]);

  const clear = () => {
    history.clear();
    setSample(null);
  };

  const start = () => {
    if (socket.current) return;
    clear();
    setContext(null);
    setState("connecting");
    let opened: WebSocket;
    try {
      opened = client.openDebugCapture(channel);
    } catch {
      setState("error");
      return;
    }
    socket.current = opened;
    let sessionId: number | null = null;
    opened.onmessage = (event) => {
      if (socket.current !== opened) return;
      try {
        const message = JSON.parse(String(event.data)) as DebugMessage;
        if (message.type === "started" && message.schema_version === 1 && message.channel === channel) {
          if (sessionId !== null) return;
          sessionId = message.session_id;
          setContext(message.context);
          setState("active");
        } else if (sessionId !== null && message.session_id === sessionId) {
          if (message.type === "sample" && message.snapshot.channel === channel) {
            if (message.snapshot.channel === "pitch" && !message.snapshot.pitch) return;
            history.push(message);
            setSample(message);
          } else if (message.type === "stopped") {
            close();
            setState(message.reason);
          }
        }
      } catch {
        close();
        setState("error");
      }
    };
    opened.onerror = () => {
      if (socket.current !== opened) return;
      close();
      setState("error");
    };
    opened.onclose = () => {
      if (socket.current !== opened) return;
      socket.current = null;
      setState(sessionId === null ? "error" : "disconnected");
    };
  };

  const stop = () => {
    close();
    setState("idle");
  };

  return { state, context, sample, history, start, stop, clear };
}
