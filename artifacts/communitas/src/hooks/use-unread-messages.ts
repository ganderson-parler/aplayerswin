import { useState, useEffect, useCallback } from "react";
import { useWS } from "@/contexts/WebSocketContext";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch } from "@/components/messaging/types";

export function useUnreadMessages() {
  const [unreadCount, setUnreadCount] = useState(0);
  const { user } = useAuth();
  const ws = useWS();

  const refetch = useCallback(() => {
    apiFetch("/messaging/unread-count")
      .then((json) => setUnreadCount(json.data?.unreadCount ?? json.unreadCount ?? 0))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!user) return;
    refetch();
  }, [user, refetch]);

  useEffect(() => {
    if (!user) return;

    const removeUnreadUpdate = ws.addHandler("unread_count_update", (data: { unreadCount: number }) => {
      setUnreadCount(data.unreadCount);
    });

    return () => {
      removeUnreadUpdate();
    };
  }, [ws, user]);

  return { unreadCount, refetch };
}
