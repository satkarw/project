"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, BellRing, Loader2 } from "lucide-react";
import { useApp } from "./AppProvider";
import {
  getPushSubscription,
  isIosWithoutStandalone,
  isPushSupported,
  subscribeToPush,
  unsubscribeFromPush,
} from "@/lib/push";
import { cn } from "@/lib/utils";

type PushState = "loading" | "unsupported" | "ios-install" | "denied" | "off" | "on";

export function PushNotificationsControl() {
  const { user, toast } = useApp();
  const [state, setState] = useState<PushState>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    const check = async () => {
      if (isIosWithoutStandalone()) {
        if (!cancelled) setState("ios-install");
        return;
      }
      if (!isPushSupported()) {
        if (!cancelled) setState("unsupported");
        return;
      }
      if (Notification.permission === "denied") {
        if (!cancelled) setState("denied");
        return;
      }
      const sub = await getPushSubscription();
      if (!cancelled) setState(sub ? "on" : "off");
    };

    void check();
    return () => {
      cancelled = true;
    };
  }, [user]);

  if (!user || state === "loading" || state === "unsupported") return null;

  const handleToggle = async () => {
    if (busy) return;
    if (state === "ios-install") {
      toast("Tap Share → Add to Home Screen to enable push alerts on iPhone.", "info");
      return;
    }
    if (state === "denied") {
      toast("Enable notifications for this site in your browser settings.", "info");
      return;
    }

    setBusy(true);
    try {
      if (state === "on") {
        await unsubscribeFromPush();
        setState("off");
        toast("Push notifications turned off", "info");
      } else {
        const res = await subscribeToPush(user.id);
        if (res.ok) {
          setState("on");
          toast("Push notifications enabled");
        } else {
          if (typeof Notification !== "undefined" && Notification.permission === "denied") {
            setState("denied");
          }
          toast(res.error, "error");
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      onClick={() => void handleToggle()}
      disabled={busy}
      title={
        state === "on"
          ? "Background push alerts are on (click to turn off)"
          : state === "denied"
            ? "Notifications blocked in browser settings"
            : state === "ios-install"
              ? "Add to Home Screen to enable push alerts"
              : "Get notified even when GhostPost is closed"
      }
      aria-label={state === "on" ? "Push notifications on (click to turn off)" : undefined}
      className={cn(
        "flex items-center justify-center gap-1.5 rounded-lg border py-1 text-xs font-medium transition cursor-pointer disabled:opacity-60",
        state === "on" ? "px-2" : "px-2.5",
        state === "denied"
          ? "border-neutral-800 bg-neutral-950 text-neutral-500"
          : "border-neutral-700 bg-neutral-900 text-neutral-200 hover:border-neutral-500 hover:text-white",
      )}
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : state === "on" ? (
        <BellRing className="h-3.5 w-3.5" />
      ) : state === "denied" ? (
        <BellOff className="h-3.5 w-3.5" />
      ) : (
        <Bell className="h-3.5 w-3.5" />
      )}
      {state !== "on" && (
        <span>
          {state === "denied"
            ? "Blocked"
            : state === "ios-install"
              ? "Install for push"
              : "Enable push"}
        </span>
      )}
    </button>
  );
}
