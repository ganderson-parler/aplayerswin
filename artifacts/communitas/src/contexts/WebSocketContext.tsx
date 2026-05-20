import { createContext, useContext, useEffect, useRef, useState, useCallback, type ReactNode } from "react";
import { isNativePlatform, getApiBaseUrl } from "@/lib/capacitor";

type MessageHandler = (data: any) => void;

export type WebSocketConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "disconnected"
  | "reconnecting"
  | "auth-rejected";

interface WebSocketContextType {
  addHandler: (type: string, callback: MessageHandler) => () => void;
  send: (message: { type: string; data?: any }) => void;
  subscribe: (conversationId: string) => void;
  unsubscribe: (conversationId: string) => void;
  sendTyping: (conversationId: string) => void;
  subscribePresence: (userIds: number[]) => void;
  unsubscribePresence: (userIds: number[]) => void;
  connectionStatus: WebSocketConnectionStatus;
  lastConnectedAt: number | null;
  reconnectCount: number;
}

const WebSocketContext = createContext<WebSocketContextType | null>(null);

const TOKEN_KEY = "lns_auth_token";
const RECONNECT_DELAY = 3000;

// Module-level diagnostic state — read by the App Diagnostics modal
// without taking a React subscription. Mirrors the React state in the
// WebSocketProvider but is also useful for code paths that don't have
// access to the context (the diagnostic modal is rendered above the
// WebSocketProvider on some routes, e.g. /admin).
let _wsDiagnostics: {
  status: WebSocketConnectionStatus;
  lastConnectedAt: number | null;
  lastDisconnectedAt: number | null;
  lastCloseCode: number | null;
  reconnectCount: number;
  endpoint: string | null;
} = {
  status: "idle",
  lastConnectedAt: null,
  lastDisconnectedAt: null,
  lastCloseCode: null,
  reconnectCount: 0,
  endpoint: null,
};

export function getWebSocketDiagnostics(): typeof _wsDiagnostics {
  return { ..._wsDiagnostics };
}

export function WebSocketProvider({ children }: { children: ReactNode }) {
  const wsRef = useRef<WebSocket | null>(null);
  const handlersRef = useRef<Map<string, Set<MessageHandler>>>(new Map());
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const subscribedConvsRef = useRef<Set<string>>(new Set());
  // Ref-counted set of userIds whose presence we want pushed to us
  const presenceCountsRef = useRef<Map<number, number>>(new Map());
  const reconnectCountRef = useRef(0);
  const [connectionStatus, setConnectionStatus] = useState<WebSocketConnectionStatus>("idle");
  const [lastConnectedAt, setLastConnectedAt] = useState<number | null>(null);
  const [reconnectCount, setReconnectCount] = useState(0);

  const updateStatus = useCallback((next: WebSocketConnectionStatus) => {
    setConnectionStatus(next);
    _wsDiagnostics.status = next;
  }, []);

  const connect = useCallback(() => {
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return;

    if (wsRef.current?.readyState === WebSocket.OPEN || wsRef.current?.readyState === WebSocket.CONNECTING) {
      return;
    }

    let wsUrl: string;
    if (isNativePlatform) {
      const base = getApiBaseUrl();
      const wsBase = base.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://");
      wsUrl = `${wsBase}api/ws?token=${token}`;
    } else {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      wsUrl = `${protocol}//${window.location.host}${import.meta.env.BASE_URL}api/ws?token=${token}`;
    }

    // Strip the token from the diagnostic endpoint so a copied report
    // never carries a usable JWT in plaintext. The path + protocol is
    // what's diagnostically useful.
    const safeEndpoint = wsUrl.replace(/[?&]token=[^&]*/g, (m) => m[0] + "token=<redacted>");
    _wsDiagnostics.endpoint = safeEndpoint;
    updateStatus(reconnectCountRef.current === 0 ? "connecting" : "reconnecting");

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      const now = Date.now();
      setLastConnectedAt(now);
      _wsDiagnostics.lastConnectedAt = now;
      updateStatus("connected");
      // Resubscribe to any conversations we were tracking
      for (const convId of subscribedConvsRef.current) {
        ws.send(JSON.stringify({ type: "subscribe", data: { conversationId: convId } }));
      }
      // Re-subscribe to presence for all tracked users
      const presenceIds = Array.from(presenceCountsRef.current.keys());
      if (presenceIds.length > 0) {
        ws.send(JSON.stringify({ type: "presence_subscribe", data: { userIds: presenceIds } }));
      }
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        const handlers = handlersRef.current.get(msg.type);
        if (handlers) {
          for (const handler of handlers) {
            handler(msg.data);
          }
        }
      } catch {
        // ignore malformed messages
      }
    };

    ws.onclose = (event) => {
      wsRef.current = null;
      const now = Date.now();
      _wsDiagnostics.lastDisconnectedAt = now;
      _wsDiagnostics.lastCloseCode = event.code;
      // Reconnect unless intentional close (code 4001 = auth failure)
      if (event.code === 4001) {
        updateStatus("auth-rejected");
        return;
      }
      updateStatus("disconnected");
      reconnectCountRef.current += 1;
      setReconnectCount(reconnectCountRef.current);
      _wsDiagnostics.reconnectCount = reconnectCountRef.current;
      reconnectTimerRef.current = setTimeout(connect, RECONNECT_DELAY);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, [updateStatus]);

  useEffect(() => {
    connect();
    return () => {
      clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [connect]);

  const addHandler = useCallback((type: string, callback: MessageHandler) => {
    if (!handlersRef.current.has(type)) {
      handlersRef.current.set(type, new Set());
    }
    handlersRef.current.get(type)!.add(callback);

    return () => {
      const handlers = handlersRef.current.get(type);
      if (handlers) {
        handlers.delete(callback);
        if (handlers.size === 0) handlersRef.current.delete(type);
      }
    };
  }, []);

  const send = useCallback((message: { type: string; data?: any }) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(message));
    }
  }, []);

  const subscribe = useCallback((conversationId: string) => {
    subscribedConvsRef.current.add(conversationId);
    send({ type: "subscribe", data: { conversationId } });
  }, [send]);

  const unsubscribe = useCallback((conversationId: string) => {
    subscribedConvsRef.current.delete(conversationId);
    send({ type: "unsubscribe", data: { conversationId } });
  }, [send]);

  const sendTyping = useCallback((conversationId: string) => {
    send({ type: "typing", data: { conversationId } });
  }, [send]);

  const subscribePresence = useCallback(
    (userIds: number[]) => {
      const newlyTracked: number[] = [];
      for (const id of userIds) {
        const prev = presenceCountsRef.current.get(id) || 0;
        presenceCountsRef.current.set(id, prev + 1);
        if (prev === 0) newlyTracked.push(id);
      }
      if (newlyTracked.length > 0) {
        send({ type: "presence_subscribe", data: { userIds: newlyTracked } });
      }
    },
    [send],
  );

  const unsubscribePresence = useCallback(
    (userIds: number[]) => {
      const released: number[] = [];
      for (const id of userIds) {
        const prev = presenceCountsRef.current.get(id) || 0;
        if (prev <= 1) {
          presenceCountsRef.current.delete(id);
          released.push(id);
        } else {
          presenceCountsRef.current.set(id, prev - 1);
        }
      }
      if (released.length > 0) {
        send({ type: "presence_unsubscribe", data: { userIds: released } });
      }
    },
    [send],
  );

  return (
    <WebSocketContext.Provider value={{ addHandler, send, subscribe, unsubscribe, sendTyping, subscribePresence, unsubscribePresence, connectionStatus, lastConnectedAt, reconnectCount }}>
      {children}
    </WebSocketContext.Provider>
  );
}

export function useWS() {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error("useWS must be used within a WebSocketProvider");
  }
  return context;
}
