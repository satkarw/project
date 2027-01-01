"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { User } from "@supabase/supabase-js";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, Check, Ghost, Info, X } from "lucide-react";
import { getSupabaseBrowser, isSupabaseConfigured } from "@/lib/supabase/client";
import { isPushSupported, registerServiceWorker, subscribeToPush } from "@/lib/push";
import type { Profile } from "@/lib/supabase/types";
import { cn, validateGhostName } from "@/lib/utils";

export type ToastKind = "success" | "error" | "info";

interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

interface AppContextValue {
  user: User | null;
  profile: Profile | null;
  loading: boolean;
  configured: boolean;
  hasUnreadNotif: boolean;
  hasUnreadDm: boolean;
  openAuthModal: () => void;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  markNotifsSeen: () => void;
  markDmsSeen: () => void;
  toast: (message: string, kind?: ToastKind) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [hasUnreadNotif, setHasUnreadNotif] = useState(false);
  const [hasUnreadDm, setHasUnreadDm] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [ghostInput, setGhostInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastId = useRef(0);

  const toast = useCallback((message: string, kind: ToastKind = "success") => {
    const id = ++toastId.current;
    setToasts((prev) => [...prev.slice(-2), { id, message, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3000);
  }, []);

  const fetchProfile = useCallback(async (uid: string) => {
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    const { data } = await supabase
      .from("profiles")
      .select("id, ghost_name, bio, avatar_url, created_at")
      .eq("id", uid)
      .maybeSingle();
    setProfile(data ?? null);
  }, []);

  // shortcut: per-device seen timestamps in localStorage; move to profiles columns if cross-device sync is needed.
  const getSeenAt = (key: string, uid: string) =>
    typeof window === "undefined" ? null : localStorage.getItem(`gp_seen_${key}_${uid}`);

  const markNotifsSeen = useCallback(() => {
    if (!user) return;
    localStorage.setItem(`gp_seen_notifs_${user.id}`, new Date().toISOString());
    setHasUnreadNotif(false);
  }, [user]);

  const markDmsSeen = useCallback(() => {
    if (!user) return;
    localStorage.setItem(`gp_seen_dms_${user.id}`, new Date().toISOString());
    setHasUnreadDm(false);
  }, [user]);

  const fetchBadges = useCallback(async (uid: string) => {
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    const [{ data: latestNotif }, { data: latestDm }] = await Promise.all([
      supabase
        .from("notifications")
        .select("created_at")
        .eq("user_id", uid)
        .neq("type", "message")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from("messages")
        .select("created_at")
        .eq("recipient_id", uid)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const seenNotifs = getSeenAt("notifs", uid);
    const seenDms = getSeenAt("dms", uid);

    setHasUnreadNotif(
      Boolean(latestNotif && (!seenNotifs || latestNotif.created_at > seenNotifs)),
    );
    setHasUnreadDm(
      Boolean(latestDm && (!seenDms || latestDm.created_at > seenDms)),
    );
  }, []);

  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    supabase.auth.getSession().then(async ({ data }) => {
      const nextUser = data.session?.user ?? null;
      setUser(nextUser);
      if (nextUser) {
        await Promise.all([fetchProfile(nextUser.id), fetchBadges(nextUser.id)]);
      }
      setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange(async (_event, session) => {
      const nextUser = session?.user ?? null;
      setUser(nextUser);
      if (nextUser) {
        await Promise.all([fetchProfile(nextUser.id), fetchBadges(nextUser.id)]);
      } else {
        setProfile(null);
        setHasUnreadNotif(false);
        setHasUnreadDm(false);
      }
      setLoading(false);
    });

    return () => {
      sub.subscription.unsubscribe();
    };
  }, [fetchProfile, fetchBadges]);

  // Live red-dot updates for notifications & DMs
  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !user) return;
    void registerServiceWorker();
    if (
      isPushSupported() &&
      Notification.permission === "default" &&
      !sessionStorage.getItem("gp_push_auto_asked")
    ) {
      sessionStorage.setItem("gp_push_auto_asked", "1");
      void subscribeToPush(user.id);
    }
    const channel = supabase
      .channel(`badges:${user.id}`)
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
          if (row.type !== "message" && window.location.pathname !== "/notifications") {
            setHasUnreadNotif(true);
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `recipient_id=eq.${user.id}`,
        },
        () => {
          if (window.location.pathname !== "/messages") {
            setHasUnreadDm(true);
          }
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [user]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    const supabase = getSupabaseBrowser();
    if (!supabase) {
      setAuthError("Supabase keys are missing. Copy .env.example to .env.local first.");
      return;
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin },
    });
    if (error) setAuthError(error.message);
  };

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const validationErr = validateGhostName(ghostInput);
    if (validationErr) {
      setAuthError(validationErr);
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    setSaving(true);
    setAuthError(null);

    const { error } = await supabase.from("profiles").insert({
      id: user.id,
      ghost_name: ghostInput.trim(),
      bio: "",
    });
    setSaving(false);

    if (error) {
      setAuthError(
        error.code === "23505" ? "That ghost name is already taken." : error.message,
      );
      return;
    }
    toast(`Welcome, ${ghostInput.trim()}!`);
    setGhostInput("");
    await fetchProfile(user.id);
  };

  const signOut = async () => {
    const supabase = getSupabaseBrowser();
    if (supabase) await supabase.auth.signOut();
    setUser(null);
    setProfile(null);
    setHasUnreadNotif(false);
    setHasUnreadDm(false);
    toast("Signed out", "info");
  };

  const refreshProfile = async () => {
    if (user) await fetchProfile(user.id);
  };

  const needsOnboarding = Boolean(user && !loading && !profile);

  return (
    <AppContext.Provider
      value={{
        user,
        profile,
        loading,
        configured: isSupabaseConfigured,
        hasUnreadNotif,
        hasUnreadDm,
        openAuthModal: () => setAuthOpen(true),
        signOut,
        refreshProfile,
        markNotifsSeen,
        markDmsSeen,
        toast,
      }}
    >
      {children}

      {/* Floating toast stack */}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-20 md:bottom-6 inset-x-0 z-50 flex flex-col items-center gap-2 px-4"
      >
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.18 }}
              className={cn(
                "pointer-events-auto flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium shadow-2xl backdrop-blur-md",
                t.kind === "success" &&
                  "border-neutral-700 bg-neutral-950/95 text-neutral-100",
                t.kind === "error" &&
                  "border-red-500/30 bg-neutral-950/95 text-red-200",
                t.kind === "info" &&
                  "border-neutral-700 bg-neutral-950/95 text-neutral-200",
              )}
            >
              {t.kind === "success" && (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500">
                  <Check className="h-2.5 w-2.5 text-white" strokeWidth={3.5} />
                </span>
              )}
              {t.kind === "error" && <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />}
              {t.kind === "info" && <Info className="h-4 w-4 text-neutral-400 shrink-0" />}
              <span>{t.message}</span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Sign-in modal */}
      {authOpen && !user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="relative w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-950 p-6 shadow-2xl">
            <button
              onClick={() => {
                setAuthOpen(false);
                setAuthError(null);
              }}
              aria-label="Close"
              className="absolute right-4 top-4 rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-900 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-xl font-semibold">
              <Ghost className="h-5 w-5" />
              Enter GhostPost
            </div>
            <p className="mt-2 text-sm text-neutral-400">
              Sign in with Google. Your email stays private — others only see your ghost name (or Anonymous).
            </p>
            <button
              onClick={handleGoogleSignIn}
              className="mt-5 w-full rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-black transition hover:bg-neutral-200 cursor-pointer"
            >
              Continue with Google
            </button>
            {authError && <p className="mt-3 text-xs text-red-400">{authError}</p>}
          </div>
        </div>
      )}

      {/* First-time ghost name onboarding */}
      {needsOnboarding && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4">
          <form
            onSubmit={handleCreateProfile}
            className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-950 p-6 shadow-2xl"
          >
            <div className="flex items-center gap-2 text-xl font-semibold">
              <Ghost className="h-5 w-5" />
              Pick your Ghost Name
            </div>
            <p className="mt-2 text-sm text-neutral-400">
              Your public handle. 3–24 characters (letters, numbers, underscore).
            </p>
            <input
              type="text"
              value={ghostInput}
              onChange={(e) => setGhostInput(e.target.value)}
              placeholder="night_owl"
              autoFocus
              className="mt-4 w-full rounded-xl border border-neutral-700 bg-black px-3.5 py-2.5 text-sm text-white placeholder-neutral-500 focus:border-white focus:outline-none"
            />
            {authError && <p className="mt-2 text-xs text-red-400">{authError}</p>}
            <button
              type="submit"
              disabled={saving}
              className="mt-4 w-full rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-black transition hover:bg-neutral-200 disabled:opacity-60 cursor-pointer"
            >
              {saving ? "Saving..." : "Claim Ghost Name"}
            </button>
          </form>
        </div>
      )}
    </AppContext.Provider>
  );
}
