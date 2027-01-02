"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  CornerUpLeft,
  Forward,
  ImagePlus,
  Loader2,
  Phone,
  PhoneMissed,
  Search,
  Send,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { useApp } from "@/components/AppProvider";
import { useCall } from "@/components/CallProvider";
import { Avatar } from "@/components/Avatar";
import { ImageLightbox } from "@/components/ImageLightbox";
import { LazyImage } from "@/components/LazyImage";
import { PushNotificationsControl } from "@/components/PushNotificationsControl";
import { ShareModal } from "@/components/ShareModal";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { compressImageToWebp, validateImageFile } from "@/lib/media";
import {
  describeCallLogPreview,
  formatCallLogDuration,
  parseCallLog,
} from "@/lib/call-log";
import { sendPushEvent } from "@/lib/push";
import type { DirectMessage, MessageReaction, Profile } from "@/lib/supabase/types";
import { cn, formatChatDivider, formatRelativeTime } from "@/lib/utils";

type LocalMessage = DirectMessage & { status?: "sending" | "sent" | "failed" };
type ContactMeta = { lastAt: string; lastSenderId: string };

const CHAT_GAP_MS = 60 * 60 * 1000;
const REACTION_EMOJIS = ["😭", "🤣", "😑", "😢", "❤️", "😙"] as const;
const EMOJI_RE = /\p{Extended_Pictographic}/u;

const isEmojiOnly = (text: string): boolean => {
  const compact = text.replace(/\s+/g, "");
  if (!compact) return false;
  const segs =
    typeof Intl !== "undefined" && "Segmenter" in Intl
      ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(compact), (s) => s.segment)
      : Array.from(compact);
  return segs.length >= 1 && segs.length <= 4 && segs.every((g) => EMOJI_RE.test(g));
};

const sortByLatest = (list: Profile[], meta: Record<string, ContactMeta>) =>
  [...list].sort((a, b) => (meta[b.id]?.lastAt ?? "").localeCompare(meta[a.id]?.lastAt ?? ""));

const readCache = <T,>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

const writeCache = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota / private-browsing storage errors
  }
};

const cacheThread = (uid: string, peerId: string, list: LocalMessage[]) => {
  const clean = list
    .filter((m) => m.status !== "sending" && m.status !== "failed")
    .slice(-100)
    .map(({ status: _s, ...row }) => row);
  writeCache(`gp_dm_thread_${uid}_${peerId}`, clean);
};

function MessagesInner() {
  const { user, openAuthModal, markDmsSeen, toast } = useApp();
  const {
    activeCallId,
    status: callStatus,
    peer: callPeer,
    statusText: callStatusText,
    startCall,
    answerCall,
    setMinimized: setCallMinimized,
  } = useCall();
  const params = useSearchParams();
  const toParam = params.get("to");

  const [contacts, setContacts] = useState<Profile[]>([]);
  const [contactMeta, setContactMeta] = useState<Record<string, ContactMeta>>({});
  const [seenByPeer, setSeenByPeer] = useState<Record<string, string>>({});
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const [loadingContacts, setLoadingContacts] = useState(true);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState<Profile | null>(null);
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [reactions, setReactions] = useState<Record<string, Record<string, string>>>({});
  const [loadingThread, setLoadingThread] = useState(false);
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [menuMsg, setMenuMsg] = useState<LocalMessage | null>(null);
  const [replyingTo, setReplyingTo] = useState<LocalMessage | null>(null);
  const [forwardingMsg, setForwardingMsg] = useState<LocalMessage | null>(null);
  const [unsendingId, setUnsendingId] = useState<string | null>(null);
  const [pressingId, setPressingId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [swipe, setSwipe] = useState<{ id: string; dx: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdFiredRef = useRef(false);
  const dragRef = useRef<{
    id: string;
    mine: boolean;
    startX: number;
    startY: number;
    locked: boolean;
    buzzed: boolean;
  } | null>(null);

  // shortcut: per-device read state in localStorage; move to a messages.read_at column for cross-device sync.
  const markPeerSeen = useCallback(
    (peerId: string, at = new Date().toISOString()) => {
      if (!user) return;
      localStorage.setItem(`gp_seen_dm_${user.id}_${peerId}`, at);
      setSeenByPeer((prev) => ({ ...prev, [peerId]: at }));
    },
    [user],
  );

  const loadContacts = useCallback(async () => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !user) {
      setLoadingContacts(false);
      return;
    }

    // Hydrate instantly from cache, then revalidate silently in the background.
    const cached = readCache<{ contacts: Profile[]; meta: Record<string, ContactMeta> }>(
      `gp_dm_inbox_${user.id}`,
    );
    if (cached && cached.contacts.length > 0) {
      const seenCached: Record<string, string> = {};
      for (const c of cached.contacts) {
        const stored = localStorage.getItem(`gp_seen_dm_${user.id}_${c.id}`);
        if (stored) seenCached[c.id] = stored;
      }
      setContactMeta(cached.meta);
      setSeenByPeer(seenCached);
      setContacts(cached.contacts);
      setLoadingContacts(false);
    }

    const { data: msgRows } = await supabase
      .from("messages")
      .select("sender_id, recipient_id, created_at")
      .or(`sender_id.eq.${user.id},recipient_id.eq.${user.id}`)
      .order("created_at", { ascending: false })
      .limit(200);

    const meta: Record<string, ContactMeta> = {};
    const seen: Record<string, string> = {};
    (msgRows ?? []).forEach((m) => {
      const peerId = m.sender_id === user.id ? m.recipient_id : m.sender_id;
      if (!meta[peerId]) {
        meta[peerId] = { lastAt: m.created_at, lastSenderId: m.sender_id };
        const stored = localStorage.getItem(`gp_seen_dm_${user.id}_${peerId}`);
        if (stored) seen[peerId] = stored;
      }
    });

    const ids = Object.keys(meta);
    if (ids.length > 0) {
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, ghost_name, bio, avatar_url, created_at")
        .in("id", ids);
      const sorted = sortByLatest((profs ?? []) as Profile[], meta);
      setContactMeta(meta);
      setSeenByPeer(seen);
      setContacts(sorted);
      writeCache(`gp_dm_inbox_${user.id}`, { contacts: sorted, meta });
    }
    setLoadingContacts(false);
  }, [user]);

  useEffect(() => {
    // Opening Messages clears the DMs red dot immediately.
    const t = setTimeout(() => {
      markDmsSeen();
      void loadContacts();
    }, 0);
    return () => clearTimeout(t);
  }, [loadContacts, markDmsSeen]);

  // Open ?to=<ghost_name> automatically if provided
  useEffect(() => {
    if (!toParam || !user) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    supabase
      .from("profiles")
      .select("id, ghost_name, bio, avatar_url, created_at")
      .eq("ghost_name", toParam)
      .maybeSingle()
      .then(({ data }) => {
        if (data && data.id !== user.id) {
          setActive(data as Profile);
          markPeerSeen(data.id);
          setContacts((prev) =>
            prev.some((c) => c.id === data.id) ? prev : [data as Profile, ...prev],
          );
        }
      });
  }, [toParam, user, markPeerSeen]);

  // Keep sender list sorted + unread dots fresh when messages arrive outside the active thread
  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !user) return;

    const channel = supabase
      .channel(`dm-inbox:${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `recipient_id=eq.${user.id}`,
        },
        (payload) => {
          const msg = payload.new as DirectMessage;
          const peerId = msg.sender_id;
          setContactMeta((prev) => {
            const next = {
              ...prev,
              [peerId]: { lastAt: msg.created_at, lastSenderId: peerId },
            };
            setContacts((list) => {
              if (!list.some((c) => c.id === peerId)) {
                void loadContacts();
                return list;
              }
              return sortByLatest(list, next);
            });
            return next;
          });
          if (active?.id === peerId) {
            markPeerSeen(peerId, msg.created_at);
          }
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [user, active?.id, loadContacts, markPeerSeen]);

  // Load thread (cache-first) + subscribe to live Realtime inserts/deletes
  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !user || !active) return;

    const loadThread = async () => {
      const cached = readCache<DirectMessage[]>(`gp_dm_thread_${user.id}_${active.id}`);
      if (cached) {
        setMessages(cached);
        setLoadingThread(false);
      } else {
        setLoadingThread(true);
      }

      const { data } = await supabase
        .from("messages")
        .select("*")
        .or(
          `and(sender_id.eq.${user.id},recipient_id.eq.${active.id}),and(sender_id.eq.${active.id},recipient_id.eq.${user.id})`,
        )
        .order("created_at", { ascending: false })
        .limit(100);
      if (data) {
        const rows = (data as DirectMessage[]).reverse();
        setMessages(rows);
        cacheThread(user.id, active.id, rows);
        const ids = rows.map((r) => r.id);
        if (ids.length > 0) {
          const { data: rxRows } = await supabase
            .from("message_reactions")
            .select("message_id, user_id, emoji")
            .in("message_id", ids);
          const map: Record<string, Record<string, string>> = {};
          for (const rx of (rxRows ?? []) as MessageReaction[]) {
            if (!map[rx.message_id]) map[rx.message_id] = {};
            map[rx.message_id][rx.user_id] = rx.emoji;
          }
          setReactions(map);
        } else {
          setReactions({});
        }
      }
      setLoadingThread(false);
    };
    const t = setTimeout(() => void loadThread(), 0);

    const channel = supabase
      .channel(`dm:${user.id}:${active.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages" },
        (payload) => {
          const msg = payload.new as DirectMessage;
          const belongs =
            (msg.sender_id === user.id && msg.recipient_id === active.id) ||
            (msg.sender_id === active.id && msg.recipient_id === user.id);
          if (belongs) {
            markDmsSeen();
            setMessages((prev) => {
              if (prev.some((m) => m.id === msg.id)) return prev;
              const next = [...prev, msg];
              cacheThread(user.id, active.id, next);
              return next;
            });
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "messages" },
        (payload) => {
          const oldId = (payload.old as { id?: string } | null)?.id;
          if (oldId) {
            setMessages((prev) => {
              const next = prev.filter((m) => m.id !== oldId);
              cacheThread(user.id, active.id, next);
              return next;
            });
            setMenuMsg((cur) => (cur?.id === oldId ? null : cur));
            setReplyingTo((cur) => (cur?.id === oldId ? null : cur));
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "message_reactions" },
        (payload) => {
          if (payload.eventType === "DELETE") {
            const oldRow = payload.old as Partial<MessageReaction> | null;
            if (!oldRow?.message_id || !oldRow.user_id) return;
            const { message_id, user_id } = oldRow;
            setReactions((prev) => {
              if (!prev[message_id]?.[user_id]) return prev;
              const nextMsg = { ...prev[message_id] };
              delete nextMsg[user_id];
              return { ...prev, [message_id]: nextMsg };
            });
          } else {
            const row = payload.new as MessageReaction;
            if (!row?.message_id || !row.user_id || !row.emoji) return;
            setReactions((prev) => ({
              ...prev,
              [row.message_id]: { ...prev[row.message_id], [row.user_id]: row.emoji },
            }));
          }
        },
      )
      .subscribe();

    return () => {
      clearTimeout(t);
      void supabase.removeChannel(channel);
    };
  }, [user, active, markDmsSeen]);

  // Snap back to bottom (scrollTop = 0 in flex-col-reverse) when new messages arrive
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || loadingThread) return;
    el.scrollTo({ top: 0, behavior: "smooth" });
  }, [messages.length, loadingThread]);

  const clearImage = () => {
    if (preview) URL.revokeObjectURL(preview);
    setFile(null);
    setPreview(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleFile = (next: File | undefined) => {
    if (!next) return;
    const err = validateImageFile(next);
    if (err) {
      toast(err, "error");
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setFile(next);
    setPreview(URL.createObjectURL(next));
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = search.trim();
    if (!q || !user) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    const { data } = await supabase
      .from("profiles")
      .select("id, ghost_name, bio, avatar_url, created_at")
      .ilike("ghost_name", `%${q}%`)
      .neq("id", user.id)
      .limit(10);
    if (data && data.length > 0) {
      setContacts((prev) => {
        const merged = [...(data as Profile[]), ...prev];
        return merged.filter((p, idx) => merged.findIndex((x) => x.id === p.id) === idx);
      });
    } else {
      toast("No matching ghosts found", "info");
    }
  };

  const SWIPE_TRIGGER = 52;
  const SWIPE_MAX = 72;

  const cancelHold = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setPressingId(null);
  };

  const startHold = (e: React.PointerEvent, msg: LocalMessage, mine: boolean) => {
    if (msg.status === "sending" || e.button !== 0) return;
    cancelHold();
    holdFiredRef.current = false;
    dragRef.current = {
      id: msg.id,
      mine,
      startX: e.clientX,
      startY: e.clientY,
      locked: false,
      buzzed: false,
    };
    setPressingId(msg.id);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events
    }
    holdTimerRef.current = setTimeout(() => {
      holdFiredRef.current = true;
      dragRef.current = null;
      setPressingId(null);
      setSwipe(null);
      setMenuMsg(msg);
      if (typeof navigator !== "undefined" && "vibrate" in navigator) {
        navigator.vibrate?.(12);
      }
    }, 380);
  };

  const moveHold = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rawDx = e.clientX - drag.startX;
    const rawDy = e.clientY - drag.startY;

    // Abort drag if scrolling vertically
    if (!drag.locked && Math.abs(rawDy) > 10 && Math.abs(rawDy) > Math.abs(rawDx)) {
      cancelHold();
      dragRef.current = null;
      setSwipe(null);
      return;
    }

    // Incoming drags right (> 0); own message drags left (< 0)
    const directional = drag.mine ? Math.min(0, rawDx) : Math.max(0, rawDx);
    if (!drag.locked && Math.abs(directional) > 8) {
      drag.locked = true;
      cancelHold();
      holdFiredRef.current = true;
    }
    if (drag.locked) {
      const clamped = Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, directional));
      setSwipe({ id: drag.id, dx: clamped });
      if (!drag.buzzed && Math.abs(clamped) >= SWIPE_TRIGGER) {
        drag.buzzed = true;
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
          navigator.vibrate?.(10);
        }
      }
    }
  };

  const endHold = (msg: LocalMessage) => {
    cancelHold();
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && swipe?.id === msg.id && Math.abs(swipe.dx) >= SWIPE_TRIGGER) {
      setReplyingTo(msg);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
    setSwipe(null);
  };

  const openContextMenu = (e: React.MouseEvent, msg: LocalMessage) => {
    e.preventDefault();
    if (msg.status === "sending") return;
    cancelHold();
    holdFiredRef.current = true;
    setMenuMsg(msg);
  };

  const toggleReaction = async (msg: LocalMessage, emoji: string) => {
    if (!user || msg.status === "sending") return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setMenuMsg(null);
    const current = reactions[msg.id]?.[user.id];
    const removing = current === emoji;

    // Optimistic update
    setReactions((prev) => {
      const nextMsg = { ...prev[msg.id] };
      if (removing) delete nextMsg[user.id];
      else nextMsg[user.id] = emoji;
      return { ...prev, [msg.id]: nextMsg };
    });

    const { error } = removing
      ? await supabase
          .from("message_reactions")
          .delete()
          .eq("message_id", msg.id)
          .eq("user_id", user.id)
      : await supabase.from("message_reactions").upsert(
          { message_id: msg.id, user_id: user.id, emoji },
          { onConflict: "message_id,user_id" },
        );

    if (error) {
      // Roll back on failure
      setReactions((prev) => {
        const nextMsg = { ...prev[msg.id] };
        if (current) nextMsg[user.id] = current;
        else delete nextMsg[user.id];
        return { ...prev, [msg.id]: nextMsg };
      });
      toast("Could not react to message", "error");
    }
  };

  const handleCopyMessage = async (msg: LocalMessage) => {
    setMenuMsg(null);
    if (!msg.body) return;
    try {
      await navigator.clipboard.writeText(msg.body);
      toast("Message copied");
    } catch {
      toast("Could not copy message", "error");
    }
  };

  const handleUnsend = async (msg: LocalMessage) => {
    if (!user || msg.sender_id !== user.id || unsendingId) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setUnsendingId(msg.id);
    setMenuMsg(null);

    const { error } = await supabase
      .from("messages")
      .delete()
      .eq("id", msg.id)
      .eq("sender_id", user.id);

    if (error) {
      setUnsendingId(null);
      toast("Could not unsend message", "error");
      return;
    }

    // Remove the storage object permanently if no other message (e.g. a forward) references it.
    if (msg.image_url?.includes("/storage/v1/object/public/media/")) {
      const storagePath = msg.image_url.split("/storage/v1/object/public/media/")[1];
      if (storagePath) {
        const { count } = await supabase
          .from("messages")
          .select("id", { count: "exact", head: true })
          .eq("image_url", msg.image_url);
        if ((count ?? 0) === 0) {
          await supabase.storage.from("media").remove([storagePath]);
        }
      }
    }

    setMessages((prev) => {
      const next = prev.filter((m) => m.id !== msg.id);
      if (active) cacheThread(user.id, active.id, next);
      return next;
    });
    setReplyingTo((cur) => (cur?.id === msg.id ? null : cur));
    setUnsendingId(null);
    toast("Message unsent");
  };

  const jumpToMessage = (id: string) => {
    const el = document.getElementById(`dm-msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlashId(id);
    setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 900);
  };

  useEffect(() => {
    if (!menuMsg) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuMsg(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuMsg]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if ((!text && !file) || !user || !active || sending) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setSending(true);
    const replyTarget = replyingTo;
    const tempId = `temp-${crypto.randomUUID()}`;
    const optimistic: LocalMessage = {
      id: tempId,
      sender_id: user.id,
      recipient_id: active.id,
      body: text,
      image_url: preview,
      reply_to_id: replyTarget?.id ?? null,
      created_at: new Date().toISOString(),
      status: "sending",
    };
    setMessages((prev) => [...prev, optimistic]);
    setDraft("");
    setReplyingTo(null);
    const fileToUpload = file;
    const previewToRevoke = preview;
    setFile(null);
    setPreview(null);
    if (fileRef.current) fileRef.current.value = "";

    try {
      let imageUrl: string | null = null;
      if (fileToUpload) {
        const compressed = await compressImageToWebp(fileToUpload);
        const path = `${user.id}/dm-${crypto.randomUUID()}.${compressed.ext}`;
        const { error: uploadErr } = await supabase.storage
          .from("media")
          .upload(path, compressed.blob, { contentType: compressed.contentType, cacheControl: "31536000" });
        if (uploadErr) throw uploadErr;
        imageUrl = supabase.storage.from("media").getPublicUrl(path).data.publicUrl;
      }

      const payload: {
        sender_id: string;
        recipient_id: string;
        body: string;
        image_url?: string;
        reply_to_id?: string;
      } = { sender_id: user.id, recipient_id: active.id, body: text };
      if (imageUrl) payload.image_url = imageUrl;
      if (replyTarget?.id && !replyTarget.id.startsWith("temp-")) {
        payload.reply_to_id = replyTarget.id;
      }

      const { data, error } = await supabase
        .from("messages")
        .insert(payload)
        .select("*")
        .single();
      if (error) throw error;

      if (previewToRevoke) URL.revokeObjectURL(previewToRevoke);
      if (data) {
        sendPushEvent("message", data.id);
        markPeerSeen(active.id, data.created_at);
        setContactMeta((prev) => {
          const next = {
            ...prev,
            [active.id]: { lastAt: data.created_at, lastSenderId: user.id },
          };
          setContacts((list) => sortByLatest(list, next));
          return next;
        });
        setMessages((prev) => {
          const withoutTemp = prev.filter((m) => m.id !== tempId);
          const next = withoutTemp.some((m) => m.id === data.id)
            ? withoutTemp
            : [...withoutTemp, { ...(data as DirectMessage), status: "sent" as const }];
          cacheThread(user.id, active.id, next);
          return next;
        });
      }
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, status: "failed" } : m)),
      );
      const msg = err instanceof Error ? err.message : "Could not send message.";
      if (msg.includes("image_url")) {
        toast("Run supabase/migrations/20261222_dm_images.sql in Supabase first.", "error");
      }
    } finally {
      setSending(false);
    }
  };

  if (!user) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-10 text-center">
        <p className="text-sm text-neutral-400">Sign in to use live 1:1 DMs.</p>
        <button
          onClick={openAuthModal}
          className="mt-4 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-black cursor-pointer"
        >
          Sign in
        </button>
      </div>
    );
  }

  const seenCallEvents = new Set<string>();
  const visibleMessages = messages.filter((item) => {
    const log = parseCallLog(item.body);
    if (!log) return true;
    const key = `${log.callId}:${log.event}`;
    if (seenCallEvents.has(key)) return false;
    seenCallEvents.add(key);
    return true;
  });

  return (
    <div className="flex flex-col flex-1 min-h-0 h-full">
      <header className="shrink-0 border-b border-neutral-800 px-4 py-3 flex items-center justify-between bg-black">
        <div className="flex items-center gap-2 min-w-0">
          {active && (
            <button
              onClick={() => setActive(null)}
              aria-label="Back to conversations"
              className="sm:hidden rounded-lg p-1 text-neutral-400 hover:bg-neutral-900 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <h1 className="font-semibold text-base sm:text-lg truncate">
            {active ? (
              <Link
                href={`/profile/${active.ghost_name}`}
                className="flex items-center gap-2 hover:underline min-w-0"
              >
                <Avatar src={active.avatar_url} alt={active.ghost_name} size="sm" className="h-7 w-7" />
                <span className="truncate">{active.ghost_name}</span>
              </Link>
            ) : (
              "Messages"
            )}
          </h1>
        </div>
        {active ? (
          callStatus !== "idle" && callPeer?.id === active.id ? (
            <button
              type="button"
              onClick={() => setCallMinimized(false)}
              className="flex h-9 items-center gap-1.5 rounded-xl border border-neutral-700 bg-neutral-900 px-3 text-xs font-mono tabular-nums font-medium text-neutral-100 transition hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer shrink-0"
            >
              <span>{callStatusText}</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  void startCall(
                    {
                      id: active.id,
                      ghost_name: active.ghost_name,
                      avatar_url: active.avatar_url,
                    },
                    "audio",
                  )
                }
                aria-label={`Voice call ${active.ghost_name}`}
                className="flex h-10 w-10 items-center justify-center rounded-xl border border-neutral-800 bg-neutral-950 text-neutral-300 transition hover:border-neutral-700 hover:bg-neutral-900 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
              >
                <Phone className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() =>
                  void startCall(
                    {
                      id: active.id,
                      ghost_name: active.ghost_name,
                      avatar_url: active.avatar_url,
                    },
                    "video",
                  )
                }
                aria-label={`Video call ${active.ghost_name}`}
                className="flex h-10 w-10 items-center justify-center rounded-xl border border-neutral-800 bg-neutral-950 text-neutral-300 transition hover:border-neutral-700 hover:bg-neutral-900 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
              >
                <Video className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )
        ) : (
          <PushNotificationsControl />
        )}
      </header>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Contacts sidebar (full width on mobile when no active chat) */}
        <aside
          className={cn(
            "border-r border-neutral-800 flex-col min-h-0 w-full sm:w-56 md:w-60 shrink-0",
            active ? "hidden sm:flex" : "flex",
          )}
        >
          <form onSubmit={(e) => void handleSearch(e)} className="p-2.5 border-b border-neutral-900">
            <div className="flex items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-950 px-2.5 py-1.5">
              <Search className="h-3.5 w-3.5 text-neutral-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Find ghost..."
                className="w-full bg-transparent text-xs text-white placeholder-neutral-500 focus:outline-none"
              />
            </div>
          </form>

          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar">
            {loadingContacts ? (
              <div className="flex items-center justify-center py-8 text-neutral-500">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : contacts.length === 0 ? (
              <p className="p-4 text-xs text-neutral-500">
                Search a ghost name to start a chat.
              </p>
            ) : (
              contacts.map((c) => {
                const meta = contactMeta[c.id];
                const isActive = active?.id === c.id;
                const isUnread = Boolean(
                  meta &&
                    meta.lastSenderId !== user.id &&
                    !isActive &&
                    (!seenByPeer[c.id] || meta.lastAt > seenByPeer[c.id]),
                );
                return (
                  <button
                    key={c.id}
                    onClick={() => {
                      setActive(c);
                      setRevealedId(null);
                      setMenuMsg(null);
                      setReplyingTo(null);
                      markPeerSeen(c.id);
                    }}
                    className={cn(
                      "w-full flex items-center gap-2.5 px-3 py-2.5 text-left transition hover:bg-neutral-950 cursor-pointer",
                      isActive && "bg-neutral-900",
                      isUnread && "bg-neutral-900/70",
                    )}
                  >
                    <Avatar src={c.avatar_url} alt={c.ghost_name} size="sm" />
                    <span
                      className={cn(
                        "flex-1 text-sm truncate",
                        isUnread
                          ? "font-semibold text-white"
                          : isActive
                            ? "font-medium text-white"
                            : "font-normal text-neutral-400",
                      )}
                    >
                      {c.ghost_name}
                    </span>
                    {isUnread && (
                      <span
                        className="h-2 w-2 rounded-full bg-rose-500 shrink-0"
                        aria-label="Unread message"
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Conversation pane */}
        <section
          data-chat-open={active ? "true" : undefined}
          className={cn(
            "flex-1 flex-col min-w-0 min-h-0",
            active ? "flex" : "hidden sm:flex",
          )}
        >
          {!active ? (
            <div className="flex-1 flex items-center justify-center p-6 text-center text-sm text-neutral-500">
              Select a ghost to start chatting in real time.
            </div>
          ) : (
            <>
              {/* flex-col-reverse anchors scroll to the latest message on first paint with zero JS flash */}
              <div
                ref={scrollRef}
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar p-4 flex flex-col-reverse"
              >
                <div className="space-y-2.5">
                {loadingThread ? (
                  <div className="flex items-center justify-center py-10 text-neutral-500">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : messages.length === 0 ? (
                  <p className="text-center text-xs text-neutral-500 py-10">
                    Say hi to {active.ghost_name}.
                  </p>
                ) : (
                  visibleMessages.map((m, idx) => {
                    const callLog = parseCallLog(m.body);
                    const prev = visibleMessages[idx - 1];
                    const showDivider =
                      !prev ||
                      new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() >=
                        CHAT_GAP_MS;

                    if (callLog) {
                      const isCaller = callLog.callerId === user.id;
                      const callerLabel = isCaller ? "You" : active.ghost_name;
                      const isVideo = callLog.mode === "video";
                      const CallIcon = isVideo ? Video : Phone;
                      const isLiveIncoming =
                        callLog.event === "started" &&
                        callStatus === "incoming" &&
                        activeCallId === callLog.callId;

                      return (
                        <div key={m.id} id={`dm-msg-${m.id}`} className="relative">
                          {showDivider && (
                            <div className="my-4 text-center text-[11px] font-medium text-neutral-500">
                              {formatChatDivider(m.created_at)}
                            </div>
                          )}

                          {callLog.event === "started" ? (
                            <div className="my-2 flex flex-col items-center justify-center gap-1.5 text-center">
                              <div className="inline-flex items-center gap-2 rounded-full border border-neutral-800/80 bg-neutral-950/80 px-3 py-1 text-xs text-neutral-400">
                                <CallIcon className="h-3.5 w-3.5 text-neutral-400 shrink-0" aria-hidden="true" />
                                <span>
                                  {callerLabel} started {isVideo ? "a video call" : "an audio call"}
                                </span>
                                <span className="text-[10px] text-neutral-500">
                                  {formatRelativeTime(m.created_at)}
                                </span>
                                {isLiveIncoming && (
                                  <button
                                    type="button"
                                    onClick={() => void answerCall(false)}
                                    className="ml-1 rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-black hover:bg-neutral-200 transition cursor-pointer"
                                  >
                                    Join
                                  </button>
                                )}
                              </div>
                            </div>
                          ) : callLog.event === "ended" ? (
                            <div className="my-2 flex justify-center">
                              <div className="flex w-full max-w-[18.5rem] items-center justify-between gap-3 rounded-2xl border border-neutral-800/90 bg-neutral-950 px-3.5 py-2.5">
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <span
                                    aria-hidden="true"
                                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-800 bg-neutral-900 text-neutral-200"
                                  >
                                    <CallIcon className="h-4 w-4" />
                                  </span>
                                  <div className="min-w-0 text-left">
                                    <p className="truncate text-xs sm:text-[13px] font-medium text-neutral-100">
                                      {isVideo ? "Video call ended" : "Audio call ended"}
                                    </p>
                                    <p className="text-[11px] font-mono tabular-nums text-neutral-400">
                                      {formatCallLogDuration(callLog.durationSec)}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  disabled={callStatus !== "idle"}
                                  onClick={() =>
                                    void startCall(
                                      {
                                        id: active.id,
                                        ghost_name: active.ghost_name,
                                        avatar_url: active.avatar_url,
                                      },
                                      callLog.mode,
                                    )
                                  }
                                  className="shrink-0 rounded-xl border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-200 transition hover:border-neutral-700 hover:bg-neutral-800 hover:text-white disabled:opacity-40 cursor-pointer"
                                >
                                  Call
                                </button>
                              </div>
                            </div>
                          ) : (
                            /* Missed call card */
                            <div className="my-2 flex justify-center">
                              <div
                                className={cn(
                                  "flex w-full max-w-[18.5rem] items-center justify-between gap-3 rounded-2xl border bg-neutral-950 px-3.5 py-2.5",
                                  !isCaller ? "border-rose-500/25" : "border-neutral-800/90",
                                )}
                              >
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <span
                                    aria-hidden="true"
                                    className={cn(
                                      "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border",
                                      !isCaller
                                        ? "border-rose-500/30 bg-rose-500/15 text-rose-400"
                                        : "border-neutral-800 bg-neutral-900 text-neutral-400",
                                    )}
                                  >
                                    <PhoneMissed className="h-4 w-4" />
                                  </span>
                                  <div className="min-w-0 text-left">
                                    <p
                                      className={cn(
                                        "truncate text-xs sm:text-[13px]",
                                        !isCaller
                                          ? "font-semibold text-rose-100"
                                          : "font-medium text-neutral-200",
                                      )}
                                    >
                                      {isVideo ? "Missed video call" : "Missed audio call"}
                                    </p>
                                    <p className="text-[11px] text-neutral-500">
                                      {isCaller
                                        ? `No answer · ${formatRelativeTime(m.created_at)}`
                                        : formatRelativeTime(m.created_at)}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  disabled={callStatus !== "idle"}
                                  onClick={() =>
                                    void startCall(
                                      {
                                        id: active.id,
                                        ghost_name: active.ghost_name,
                                        avatar_url: active.avatar_url,
                                      },
                                      callLog.mode,
                                    )
                                  }
                                  className={cn(
                                    "shrink-0 rounded-xl px-3 py-1.5 text-xs transition disabled:opacity-40 cursor-pointer",
                                    !isCaller
                                      ? "bg-white font-semibold text-black hover:bg-neutral-200"
                                      : "border border-neutral-800 bg-neutral-900 font-medium text-neutral-200 hover:border-neutral-700 hover:bg-neutral-800 hover:text-white",
                                  )}
                                >
                                  {!isCaller ? "Call back" : "Call"}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    }

                    const mine = m.sender_id === user.id;
                    const isLatest = idx === visibleMessages.length - 1;
                    const isLatestMine =
                      mine &&
                      !visibleMessages
                        .slice(idx + 1)
                        .some((next) => next.sender_id === user.id && !parseCallLog(next.body));
                    const status = m.status ?? (isLatestMine ? "sent" : undefined);
                    const showStatus =
                      mine && (isLatestMine || status === "sending" || status === "failed");
                    const showTime = isLatest || revealedId === m.id;
                    const replied = m.reply_to_id
                      ? messages.find((x) => x.id === m.reply_to_id)
                      : undefined;
                    const repliedLog = replied ? parseCallLog(replied.body) : null;
                    const isPressing = pressingId === m.id;
                    const isFlashing = flashId === m.id;
                    const swipeDx = swipe?.id === m.id ? swipe.dx : 0;
                    const swipeRatio = Math.min(1, Math.abs(swipeDx) / SWIPE_TRIGGER);
                    const bigEmoji = m.body ? isEmojiOnly(m.body) : false;
                    const rxValues = Object.values(reactions[m.id] ?? {});

                    return (
                      <div key={m.id} id={`dm-msg-${m.id}`} className="relative overflow-x-clip">
                        {swipeDx !== 0 && (
                          <div
                            aria-hidden="true"
                            style={{
                              opacity: swipeRatio,
                              transform: `translateY(-50%) scale(${0.6 + 0.4 * swipeRatio})`,
                            }}
                            className={cn(
                              "pointer-events-none absolute top-1/2 flex h-7 w-7 items-center justify-center rounded-full border border-neutral-700 bg-neutral-900 text-neutral-200",
                              mine ? "right-1" : "left-1",
                            )}
                          >
                            <CornerUpLeft className="h-3.5 w-3.5" />
                          </div>
                        )}
                        {showDivider && (
                          <div className="my-4 text-center text-[11px] font-medium text-neutral-500">
                            {formatChatDivider(m.created_at)}
                          </div>
                        )}
                        <div
                          style={{
                            transform: swipeDx ? `translateX(${swipeDx}px)` : undefined,
                          }}
                          className={cn(
                            "flex flex-col",
                            swipeDx === 0 && "transition-transform duration-150",
                            mine ? "items-end" : "items-start",
                            isPressing && swipeDx === 0 && "scale-[0.97]",
                          )}
                        >
                          {replied && (
                            <button
                              type="button"
                              onClick={() => jumpToMessage(replied.id)}
                              className={cn(
                                "mb-1 max-w-[70%] flex items-center gap-1.5 border-neutral-600 px-2 py-0.5 text-[11px] text-neutral-400 hover:text-neutral-200 transition cursor-pointer select-none",
                                mine ? "border-r-2 text-right" : "border-l-2 text-left",
                              )}
                            >
                              <span className="truncate">
                                {repliedLog
                                  ? describeCallLogPreview(repliedLog, user.id)
                                  : replied.body || (replied.image_url ? "Photo" : "Message")}
                              </span>
                            </button>
                          )}
                          {m.image_url && (
                            <button
                              type="button"
                              onPointerDown={(e) => startHold(e, m, mine)}
                              onPointerMove={moveHold}
                              onPointerUp={() => endHold(m)}
                              onPointerCancel={() => endHold(m)}
                              onContextMenu={(e) => openContextMenu(e, m)}
                              onClick={() => {
                                if (holdFiredRef.current) {
                                  holdFiredRef.current = false;
                                  return;
                                }
                                setLightboxSrc(m.image_url);
                              }}
                              style={{
                                WebkitTouchCallout: "none",
                                WebkitUserSelect: "none",
                                touchAction: "pan-y",
                              }}
                              className={cn(
                                "mb-1 overflow-hidden rounded-2xl border border-neutral-800 max-w-[75%] cursor-zoom-in select-none",
                                isFlashing && "ring-2 ring-white/60",
                              )}
                            >
                              <LazyImage
                                src={m.image_url}
                                alt="Shared photo"
                                draggable={false}
                                className={cn(
                                  "min-h-32 min-w-40 max-h-64 w-auto object-cover pointer-events-none",
                                  m.status === "sending" && "opacity-70",
                                )}
                              />
                            </button>
                          )}
                          {m.body && (
                              <button
                                type="button"
                                onPointerDown={(e) => startHold(e, m, mine)}
                                onPointerMove={moveHold}
                                onPointerUp={() => endHold(m)}
                                onPointerCancel={() => endHold(m)}
                                onContextMenu={(e) => openContextMenu(e, m)}
                                onClick={() => {
                                  if (holdFiredRef.current) {
                                    holdFiredRef.current = false;
                                    return;
                                  }
                                  setRevealedId((cur) => (cur === m.id ? null : m.id));
                                }}
                                style={{
                                  WebkitTouchCallout: "none",
                                  WebkitUserSelect: "none",
                                  touchAction: "pan-y",
                                }}
                                className={cn(
                                  "max-w-[78%] cursor-pointer select-none transition-shadow",
                                  bigEmoji
                                    ? "px-1 py-0.5 text-4xl leading-tight bg-transparent text-left"
                                    : cn(
                                        "rounded-2xl px-3.5 py-2 text-left text-sm break-words",
                                        mine
                                          ? m.status === "failed"
                                            ? "bg-red-950/70 border border-red-500/40 text-red-100"
                                            : "bg-white text-black"
                                          : "border border-neutral-800 bg-neutral-950 text-neutral-100",
                                      ),
                                  isFlashing && "rounded-2xl ring-2 ring-neutral-400",
                                )}
                              >
                                {m.body}
                              </button>
                          )}
                          {(showTime || showStatus || rxValues.length > 0) && (
                              <div
                                className={cn(
                                  "px-1 flex items-center gap-1.5 text-[10px] text-neutral-600",
                                  rxValues.length > 0 ? "-mt-2 mb-0.5 relative z-10" : "mt-1",
                                  mine ? "flex-row-reverse" : "flex-row",
                                )}
                              >
                                {rxValues.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const mineRx = reactions[m.id]?.[user.id];
                                      if (mineRx) void toggleReaction(m, mineRx);
                                    }}
                                    className={cn(
                                      "flex items-center justify-center rounded-full border border-neutral-800 bg-neutral-900 shadow-sm cursor-pointer leading-none",
                                      rxValues.length === 1 ? "h-6 w-6" : "h-6 gap-0.5 px-2",
                                    )}
                                    aria-label="Message reactions"
                                  >
                                    {rxValues.map((emoji, i) => (
                                      <span key={i} className="text-[13px] leading-none flex items-center justify-center">
                                        {emoji}
                                      </span>
                                    ))}
                                  </button>
                                )}
                              <div className="flex items-center gap-1">
                                {showTime && <span>{formatRelativeTime(m.created_at)}</span>}
                                {showStatus && (
                                  <>
                                    {status === "sending" && (
                                      <Clock className="h-3 w-3 text-neutral-500" aria-label="Sending" />
                                    )}
                                    {status === "sent" && (
                                      <Check className="h-3 w-3 text-neutral-400" aria-label="Sent" />
                                    )}
                                    {status === "failed" && (
                                      <span className="flex items-center gap-0.5 text-red-400">
                                        <AlertCircle className="h-3 w-3" aria-label="Failed" />
                                        Failed
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                </div>
              </div>

              {replyingTo && (
                <div className="shrink-0 border-t border-neutral-900 bg-neutral-950 px-3 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0 border-l-2 border-neutral-500 pl-2.5">
                    <p className="text-[11px] font-medium text-neutral-400">
                      Replying to {replyingTo.sender_id === user.id ? "yourself" : active.ghost_name}
                    </p>
                    <p className="text-xs text-neutral-200 truncate">
                      {replyingTo.body || (replyingTo.image_url ? "Photo" : "Message")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyingTo(null)}
                    aria-label="Cancel reply"
                    className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-900 hover:text-white cursor-pointer shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}

              {preview && (
                <div className="shrink-0 border-t border-neutral-900 bg-neutral-950/60 px-3 pt-2.5">
                  <div className="relative w-fit overflow-hidden rounded-xl border border-neutral-800">
                    <img src={preview} alt="Attachment preview" className="h-20 w-auto object-cover" />
                    <button
                      type="button"
                      onClick={clearImage}
                      aria-label="Remove attachment"
                      className="absolute right-1 top-1 rounded-full bg-black/80 p-0.5 text-white cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <form
                onSubmit={(e) => void handleSend(e)}
                className="shrink-0 border-t border-neutral-800 p-3 flex items-center gap-2 bg-black"
              >
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => handleFile(e.target.files?.[0])}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  title="Send photo"
                  aria-label="Send photo"
                  className="rounded-xl border border-neutral-800 bg-neutral-950 p-2 text-neutral-400 hover:text-white hover:border-neutral-600 transition cursor-pointer"
                >
                  <ImagePlus className="h-4 w-4" />
                </button>
                <input
                  ref={inputRef}
                  type="text"
                  autoComplete="off"
                  enterKeyHint="send"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  maxLength={1000}
                  placeholder={`Message ${active.ghost_name}...`}
                  className="flex-1 min-w-0 rounded-xl border border-neutral-800 bg-neutral-950 px-3.5 py-2 text-sm text-white placeholder-neutral-500 focus:border-neutral-600 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || (!draft.trim() && !file)}
                  aria-label="Send message"
                  className="rounded-xl bg-white px-3.5 py-2 text-black hover:bg-neutral-200 disabled:opacity-40 cursor-pointer flex items-center justify-center"
                >
                  {sending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </button>
              </form>
            </>
          )}
        </section>
      </div>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />

      {/* Long-press / right-click message action sheet */}
      <AnimatePresence>
        {menuMsg && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setMenuMsg(null)}
            role="dialog"
            aria-modal="true"
            aria-label="Message options"
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm sm:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-xs flex flex-col items-center gap-2.5 px-3 pb-3 sm:p-0"
            >
              {/* Fixed 6-emoji reaction pill (no + button) */}
              <motion.div
                initial={{ y: 12, opacity: 0, scale: 0.94 }}
                animate={{ y: 0, opacity: 1, scale: 1 }}
                exit={{ y: 8, opacity: 0, scale: 0.94 }}
                transition={{ duration: 0.14 }}
                className="flex items-center gap-1 rounded-full border border-neutral-800 bg-neutral-950 px-2 py-1.5 shadow-2xl"
              >
                {REACTION_EMOJIS.map((emoji) => {
                  const activeRx = reactions[menuMsg.id]?.[user.id] === emoji;
                  return (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => void toggleReaction(menuMsg, emoji)}
                      aria-label={`React with ${emoji}`}
                      className={cn(
                        "flex h-9 w-9 items-center justify-center rounded-full text-xl transition hover:scale-115 active:scale-95 cursor-pointer",
                        activeRx && "bg-neutral-800 ring-1 ring-neutral-600",
                      )}
                    >
                      {emoji}
                    </button>
                  );
                })}
              </motion.div>

              <motion.div
                initial={{ y: 20, opacity: 0, scale: 0.98 }}
                animate={{ y: 0, opacity: 1, scale: 1 }}
                exit={{ y: 12, opacity: 0, scale: 0.98 }}
                transition={{ duration: 0.16 }}
                className="w-full rounded-2xl border border-neutral-800 bg-neutral-950 overflow-hidden shadow-2xl"
              >
              {(menuMsg.body || menuMsg.image_url) && (
                <div className="border-b border-neutral-800/80 px-4 py-2.5 text-xs text-neutral-400 truncate">
                  {menuMsg.body || "Photo"}
                </div>
              )}
              <div className="divide-y divide-neutral-900">
                <button
                  type="button"
                  onClick={() => {
                    setReplyingTo(menuMsg);
                    setMenuMsg(null);
                    setTimeout(() => inputRef.current?.focus(), 0);
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 text-sm text-neutral-100 hover:bg-neutral-900 transition cursor-pointer"
                >
                  <CornerUpLeft className="h-4 w-4 text-neutral-400" />
                  Reply
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setForwardingMsg(menuMsg);
                    setMenuMsg(null);
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 text-sm text-neutral-100 hover:bg-neutral-900 transition cursor-pointer"
                >
                  <Forward className="h-4 w-4 text-neutral-400" />
                  Forward
                </button>
                {menuMsg.body && (
                  <button
                    type="button"
                    onClick={() => void handleCopyMessage(menuMsg)}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm text-neutral-100 hover:bg-neutral-900 transition cursor-pointer"
                  >
                    <Copy className="h-4 w-4 text-neutral-400" />
                    Copy
                  </button>
                )}
                {menuMsg.sender_id === user.id && (
                  <button
                    type="button"
                    onClick={() => void handleUnsend(menuMsg)}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm text-red-400 hover:bg-red-950/30 transition cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                    Unsend
                  </button>
                )}
              </div>
              </motion.div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <ShareModal
        open={Boolean(forwardingMsg)}
        forwardMessage={
          forwardingMsg
            ? { body: forwardingMsg.body, imageUrl: forwardingMsg.image_url }
            : undefined
        }
        onClose={() => setForwardingMsg(null)}
      />
    </div>
  );
}

export default function MessagesPage() {
  return (
    <Suspense
      fallback={
        <div className="flex-1 flex items-center justify-center text-neutral-500">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      }
    >
      <MessagesInner />
    </Suspense>
  );
}
