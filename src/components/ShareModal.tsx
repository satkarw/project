"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Link2, Loader2, Search, Share2, X } from "lucide-react";
import { useApp } from "./AppProvider";
import { Avatar } from "./Avatar";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { sendPushEvent } from "@/lib/push";
import type { Profile } from "@/lib/supabase/types";

interface ShareModalProps {
  open: boolean;
  postId?: string;
  postPreview?: string;
  forwardMessage?: { body: string; imageUrl?: string | null };
  onClose: () => void;
}

export function ShareModal({
  open,
  postId = "",
  postPreview = "",
  forwardMessage,
  onClose,
}: ShareModalProps) {
  const { user, openAuthModal, toast } = useApp();
  const [contacts, setContacts] = useState<Profile[]>([]);
  const [search, setSearch] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<Set<string>>(new Set());

  const isForward = Boolean(forwardMessage);
  const shareUrl =
    typeof window === "undefined" ? `/post/${postId}` : `${window.location.origin}/post/${postId}`;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !user) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    const load = async () => {
      setLoading(true);
      const { data: msgRows } = await supabase
        .from("messages")
        .select("sender_id, recipient_id")
        .or(`sender_id.eq.${user.id},recipient_id.eq.${user.id}`)
        .order("created_at", { ascending: false })
        .limit(50);

      const ids = new Set<string>();
      (msgRows ?? []).forEach((m) =>
        ids.add(m.sender_id === user.id ? m.recipient_id : m.sender_id),
      );

      let query = supabase
        .from("profiles")
        .select("id, ghost_name, bio, avatar_url, created_at")
        .neq("id", user.id)
        .limit(12);

      if (search.trim()) {
        query = query.ilike("ghost_name", `%${search.trim().replace(/^@/, "")}%`);
      } else if (ids.size > 0) {
        query = query.in("id", Array.from(ids));
      }

      const { data } = await query;
      setContacts((data ?? []) as Profile[]);
      setLoading(false);
    };

    const t = setTimeout(() => void load(), search ? 200 : 0);
    return () => clearTimeout(t);
  }, [open, user, search]);

  const handleSendToUser = async (target: Profile) => {
    if (!user) {
      openAuthModal();
      return;
    }
    if (sendingTo || sentTo.has(target.id)) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setSendingTo(target.id);
    const payload: {
      sender_id: string;
      recipient_id: string;
      body: string;
      image_url?: string;
    } = isForward && forwardMessage
      ? {
          sender_id: user.id,
          recipient_id: target.id,
          body: note.trim()
            ? forwardMessage.body
              ? `${note.trim()}\n${forwardMessage.body}`
              : note.trim()
            : forwardMessage.body,
          ...(forwardMessage.imageUrl ? { image_url: forwardMessage.imageUrl } : {}),
        }
      : {
          sender_id: user.id,
          recipient_id: target.id,
          body: note.trim() ? `${note.trim()}\n${shareUrl}` : shareUrl,
        };
    const { data, error } = await supabase
      .from("messages")
      .insert(payload)
      .select("id")
      .single();
    setSendingTo(null);

    if (error) {
      toast(isForward ? "Could not forward message" : "Could not send post", "error");
      return;
    }
    if (data?.id) sendPushEvent("message", data.id);
    setSentTo((prev) => new Set(prev).add(target.id));
    toast(isForward ? `Forwarded to @${target.ghost_name}` : `Sent to @${target.ghost_name}`);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast("Link copied");
    } catch {
      toast("Could not copy link", "error");
    }
  };

  const handleNativeShare = async () => {
    if (!navigator.share) {
      await handleCopy();
      return;
    }
    try {
      await navigator.share({
        title: "GhostPost",
        text: postPreview.slice(0, 120),
        url: shareUrl,
      });
    } catch {
      // User cancelled share sheet
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm sm:p-4"
        >
          <motion.div
            initial={{ y: 24, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 16, opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl border border-neutral-800 bg-neutral-950 overflow-hidden shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
              <h2 className="font-semibold text-sm">{isForward ? "Forward message" : "Share post"}</h2>
              <button
                onClick={onClose}
                aria-label="Close"
                className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-900 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Search & optional DM note */}
            {user && (
              <div className="px-4 pt-3 space-y-2">
                <div className="flex items-center gap-2 rounded-xl border border-neutral-800 bg-black px-3 py-2">
                  <Search className="h-4 w-4 text-neutral-500 shrink-0" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Send to @ghost..."
                    className="w-full bg-transparent text-sm text-white placeholder-neutral-500 focus:outline-none"
                  />
                </div>
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={200}
                  placeholder="Write a message (optional)..."
                  className="w-full rounded-xl border border-neutral-900 bg-black/60 px-3 py-1.5 text-xs text-white placeholder-neutral-600 focus:border-neutral-700 focus:outline-none"
                />
              </div>
            )}

            {/* Recipients grid */}
            {user && (
              <div className="max-h-56 overflow-y-auto no-scrollbar px-3 py-3">
                {loading ? (
                  <div className="flex justify-center py-6 text-neutral-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                  </div>
                ) : contacts.length === 0 ? (
                  <p className="py-6 text-center text-xs text-neutral-500">
                    No matching ghosts found.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {contacts.map((c) => {
                      const sent = sentTo.has(c.id);
                      const busy = sendingTo === c.id;
                      return (
                        <div
                          key={c.id}
                          className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-neutral-900/60 transition"
                        >
                          <Avatar src={c.avatar_url} alt={c.ghost_name} size="sm" />
                          <span className="flex-1 min-w-0 text-sm font-medium text-white truncate">
                            @{c.ghost_name}
                          </span>
                          <button
                            onClick={() => void handleSendToUser(c)}
                            disabled={busy || sent}
                            className={
                              sent
                                ? "flex items-center gap-1.5 rounded-lg border border-neutral-800 px-3 py-1 text-xs text-neutral-200"
                                : "flex items-center gap-1 rounded-lg bg-white px-3 py-1 text-xs font-semibold text-black hover:bg-neutral-200 disabled:opacity-50 cursor-pointer"
                            }
                          >
                            {busy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : sent ? (
                              <>
                                <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-emerald-500">
                                  <Check className="h-2.5 w-2.5 text-white" strokeWidth={3.5} />
                                </span>
                                Sent
                              </>
                            ) : (
                              "Send"
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Action row (post share only) */}
            {!isForward && (
              <div className="grid grid-cols-2 gap-2 border-t border-neutral-800 p-3 bg-black/50">
                <button
                  onClick={() => void handleCopy()}
                  className="flex items-center justify-center gap-2 rounded-xl border border-neutral-800 bg-neutral-950 py-2.5 text-xs font-medium text-white hover:bg-neutral-900 transition cursor-pointer"
                >
                  <Link2 className="h-4 w-4" />
                  Copy link
                </button>
                <button
                  onClick={() => void handleNativeShare()}
                  className="flex items-center justify-center gap-2 rounded-xl border border-neutral-800 bg-neutral-950 py-2.5 text-xs font-medium text-white hover:bg-neutral-900 transition cursor-pointer"
                >
                  <Share2 className="h-4 w-4" />
                  Share via...
                </button>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
