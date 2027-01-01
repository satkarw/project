"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AtSign, CheckCheck, Heart, MessageSquare, Repeat2, UserPlus } from "lucide-react";
import { useApp } from "@/components/AppProvider";
import { Avatar } from "@/components/Avatar";
import { PushNotificationsControl } from "@/components/PushNotificationsControl";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { AppNotification } from "@/lib/supabase/types";
import { cn, formatRelativeTime } from "@/lib/utils";

const icons = {
  like: Heart,
  reply: MessageSquare,
  follow: UserPlus,
  repost: Repeat2,
  mention: AtSign,
};

const labels = {
  like: "liked your post.",
  reply: "replied to your post.",
  follow: "followed you.",
  repost: "reposted your post.",
  mention: "mentioned you in a post.",
};

function getDateGroup(iso: string, now = new Date()): string {
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(new Date(iso))) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 30) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`;
  }
  if (days < 365) {
    const months = Math.floor(days / 30);
    return months === 1 ? "1 month ago" : `${months} months ago`;
  }
  const years = Math.floor(days / 365);
  return years === 1 ? "1 year ago" : `${years} years ago`;
}

export default function NotificationsPage() {
  const { user, openAuthModal, markNotifsSeen, toast } = useApp();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);

  const loadNotifications = useCallback(async () => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !user) {
      setLoading(false);
      return;
    }

    const { data } = await supabase
      .from("notifications")
      .select("id, user_id, actor_id, type, post_id, read, created_at, actor:profiles!notifications_actor_id_fkey(ghost_name, avatar_url)")
      .eq("user_id", user.id)
      .neq("type", "message")
      .order("created_at", { ascending: false })
      .limit(50);

    setItems((data ?? []) as unknown as AppNotification[]);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    // Opening this page clears the Alerts red dot immediately, even without clicking items.
    const t = setTimeout(() => {
      markNotifsSeen();
      void loadNotifications();
    }, 0);
    const supabase = getSupabaseBrowser();
    if (!supabase || !user) return () => clearTimeout(t);

    const channel = supabase
      .channel(`notif:${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const row = payload.new as { type?: string };
          if (row.type !== "message") {
            markNotifsSeen();
            void loadNotifications();
          }
        },
      )
      .subscribe();

    return () => {
      clearTimeout(t);
      void supabase.removeChannel(channel);
    };
  }, [user, loadNotifications, markNotifsSeen]);

  const markOneRead = async (id: string, alreadyRead: boolean) => {
    if (alreadyRead) return;
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    const supabase = getSupabaseBrowser();
    if (supabase && user) {
      await supabase.from("notifications").update({ read: true }).eq("id", id);
    }
  };

  const markAllRead = async () => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !user) return;
    await supabase
      .from("notifications")
      .update({ read: true })
      .eq("user_id", user.id)
      .neq("type", "message")
      .eq("read", false);
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    toast("All caught up");
  };

  if (!user) {
    return (
      <div className="p-10 text-center">
        <p className="text-sm text-neutral-400">Sign in to view notifications.</p>
        <button
          onClick={openAuthModal}
          className="mt-4 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-black cursor-pointer"
        >
          Sign in
        </button>
      </div>
    );
  }

  return (
    <div>
      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-neutral-800 bg-black/85 px-4 py-3 backdrop-blur">
        <h1 className="font-semibold text-lg">Notifications</h1>
        <div className="flex items-center gap-2">
          <PushNotificationsControl />
          {items.some((i) => !i.read) && (
            <button
              onClick={() => void markAllRead()}
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs text-neutral-300 hover:bg-neutral-900 hover:text-white cursor-pointer"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Mark read
            </button>
          )}
        </div>
      </header>

      <div>
        {loading ? (
          <p className="p-8 text-center text-sm text-neutral-500">Loading...</p>
        ) : items.length === 0 ? (
          <p className="p-10 text-center text-sm text-neutral-500">No notifications yet.</p>
        ) : (
          items.map((n, idx) => {
            if (n.type === "message") return null;
            const Icon = icons[n.type];
            const actorName = n.actor?.ghost_name ?? "Someone";
            const href =
              n.type === "follow"
                ? `/profile/${actorName}`
                : n.post_id
                  ? `/post/${n.post_id}`
                  : "/";
            const group = getDateGroup(n.created_at);
            const prevGroup = idx > 0 ? getDateGroup(items[idx - 1].created_at) : null;
            const showGroup = group !== prevGroup;

            return (
              <div key={n.id}>
                {showGroup && (
                  <div className="px-4 py-2 text-xs font-medium text-neutral-500 bg-black border-b border-neutral-900">
                    {group}
                  </div>
                )}
                <Link
                  href={href}
                  onClick={() => void markOneRead(n.id, n.read)}
                  className={cn(
                    "flex items-center gap-3 px-4 py-3 text-sm border-b border-neutral-900 transition hover:bg-neutral-900/70",
                    n.read ? "bg-black text-neutral-500" : "bg-neutral-900/50 text-neutral-100",
                  )}
                >
                  <Avatar
                    src={n.actor?.avatar_url}
                    alt={actorName}
                    size="sm"
                    className={cn(n.read && "opacity-75")}
                  />
                  <div className="flex-1 min-w-0 leading-snug">
                    <span className={cn("font-semibold", n.read ? "text-neutral-400" : "text-white")}>
                      @{actorName}
                    </span>{" "}
                    <span className={n.read ? "text-neutral-500" : "text-neutral-300"}>
                      {labels[n.type]}
                    </span>{" "}
                    <span className="text-xs text-neutral-600">
                      {formatRelativeTime(n.created_at)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!n.read && (
                      <span className="h-2 w-2 rounded-full bg-white" aria-label="Unread" />
                    )}
                    <Icon
                      className={cn(
                        "h-4 w-4",
                        n.read ? "text-neutral-600" : "text-neutral-200",
                      )}
                    />
                  </div>
                </Link>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
