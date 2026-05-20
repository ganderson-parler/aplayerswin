import { useEffect } from "react";
import { Bell, Check, CheckCheck } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import {
  useGetNotifications,
  useMarkNotificationRead,
  useMarkAllNotificationsRead,
  type Notification,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useWS } from "@/contexts/WebSocketContext";
import { assertArray } from "@/lib/api-shape";

export function NotificationDropdown() {
  const queryClient = useQueryClient();
  const ws = useWS();
  const { data: notifData } = useGetNotifications(
    { limit: 15 },
    { query: { queryKey: ["/api/notifications"], refetchInterval: 30000 } }
  );
  const markReadMutation = useMarkNotificationRead();
  const markAllReadMutation = useMarkAllNotificationsRead();

  useEffect(() => {
    return ws.addHandler("notification", () => {
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
    });
  }, [ws, queryClient]);

  const notifications = assertArray<Notification>(
    notifData?.data?.notifications,
    "/api/notifications",
  );
  const unreadCount = notifData?.data?.unreadCount || 0;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
  };

  const handleMarkRead = (id: number) => {
    markReadMutation.mutate({ id }, { onSuccess: invalidate });
  };

  const handleMarkAllRead = () => {
    markAllReadMutation.mutate(undefined, { onSuccess: invalidate });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Notifications"
          className="relative h-11 w-11 text-muted-foreground hover:text-foreground"
        >
          <Bell className="w-5 h-5" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] bg-primary text-primary-foreground text-[10px] font-bold rounded-full flex items-center justify-center px-1 shadow-[0_0_8px_rgba(220,38,38,0.5)] animate-pulse">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-h-96 overflow-y-auto">
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-sm font-semibold">Notifications</span>
          {unreadCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="text-xs h-auto py-1 px-2 text-muted-foreground"
              onClick={handleMarkAllRead}
            >
              <CheckCheck className="w-3 h-3 mr-1" />
              Mark all read
            </Button>
          )}
        </div>
        <DropdownMenuSeparator />
        {notifications.length === 0 ? (
          <EmptyState
            variant="bare"
            icon={Bell}
            title="No notifications yet"
            description="We'll let you know when something needs your attention."
            className="py-6"
          />
        ) : (
          notifications.map((notif: Notification) => (
            <DropdownMenuItem
              key={notif.id}
              className={`flex flex-col items-start gap-1 px-3 py-3 cursor-pointer ${
                !notif.isRead ? "bg-primary/5" : ""
              }`}
              onClick={() => {
                if (!notif.isRead) handleMarkRead(notif.id);
              }}
            >
              <div className="flex items-start gap-2 w-full">
                {!notif.isRead && (
                  <div className="w-2 h-2 bg-primary rounded-full mt-1.5 shrink-0" />
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium leading-snug">{notif.title}</p>
                  {notif.body && (
                    <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{notif.body}</p>
                  )}
                  <p className="text-xs text-muted-foreground/60 mt-1">
                    {formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true })}
                  </p>
                </div>
                {!notif.isRead && (
                  <Check className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                )}
              </div>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
