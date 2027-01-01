"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertCircle, ArrowLeft, Check, Clock, ImagePlus, Loader2, Search, Send, X } from "lucide-react";
import { useApp } from "@/components/AppProvider";
import { Avatar } from "@/components/Avatar";
import { ImageLightbox } from "@/components/ImageLightbox";
import { PushNotificationsControl } from "@/components/PushNotificationsControl";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { compressImageToWebp, validateImageFile } from "@/lib/media";
import { sendPushEvent } from "@/lib/push";
import type { DirectMessage, Profile } from "@/lib/supabase/types";
import { cn, formatChatDivider, formatRelativeTime } from "@/lib/utils";

type LocalMessage = DirectMessage & { status?: "sending" | "sent" | "failed" };
type ContactMeta = { lastAt: string; lastSenderId: string };

const CHAT_GAP_MS = 60 * 60 * 1000;

const sortByLatest = (list: Profile[], meta: Record<string, ContactMeta>) =>
  [...list].sort((a, b) => (meta[b.id]?.lastAt ?? "").localeCompare(meta[a.id]?.lastAt ?? ""));

function MessagesInner() {
  const { user, openAuthModal, markDmsSeen, toast } = useApp();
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
  const [loadingThread, setLoadingThread] = useState(false);
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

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
      setContactMeta(meta);
      setSeenByPeer(seen);
      setContacts(sortByLatest((profs ?? []) as Profile[], meta));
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

  // Load thread + subscribe to live Realtime inserts
  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !user || !active) return;

    const loadThread = async () => {
      setLoadingThread(true);
      const { data } = await supabase
        .from("messages")
        .select("*")
        .or(
          `and(sender_id.eq.${user.id},recipient_id.eq.${active.id}),and(sender_id.eq.${active.id},recipient_id.eq.${user.id})`,
        )
        .order("created_at", { ascending: false })
        .limit(100);
      setMessages(((data ?? []) as DirectMessage[]).reverse());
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
            setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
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

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if ((!text && !file) || !user || !active || sending) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setSending(true);
    const tempId = `temp-${crypto.randomUUID()}`;
    const optimistic: LocalMessage = {
      id: tempId,
      sender_id: user.id,
      recipient_id: active.id,
      body: text,
      image_url: preview,
      created_at: new Date().toISOString(),
      status: "sending",
    };
    setMessages((prev) => [...prev, optimistic]);
    setDraft("");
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
      } = { sender_id: user.id, recipient_id: active.id, body: text };
      if (imageUrl) payload.image_url = imageUrl;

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
          return withoutTemp.some((m) => m.id === data.id)
            ? withoutTemp
            : [...withoutTemp, { ...(data as DirectMessage), status: "sent" }];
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
              <Link href={`/profile/${active.ghost_name}`} className="hover:underline">
                @{active.ghost_name}
              </Link>
            ) : (
              "Messages"
            )}
          </h1>
        </div>
        {active ? (
          <span className="hidden sm:inline text-xs text-neutral-500">Live 1:1</span>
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
                placeholder="Find @ghost..."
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
                      @{c.ghost_name}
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
                    Say hi to @{active.ghost_name}.
                  </p>
                ) : (
                  messages.map((m, idx) => {
                    const mine = m.sender_id === user.id;
                    const isLatest = idx === messages.length - 1;
                    const isLatestMine =
                      mine &&
                      !messages.slice(idx + 1).some((next) => next.sender_id === user.id);
                    const status = m.status ?? (isLatestMine ? "sent" : undefined);
                    const showStatus =
                      mine && (isLatestMine || status === "sending" || status === "failed");
                    const showTime = isLatest || revealedId === m.id;
                    const prev = messages[idx - 1];
                    const showDivider =
                      !prev ||
                      new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() >=
                        CHAT_GAP_MS;

                    return (
                      <div key={m.id}>
                        {showDivider && (
                          <div className="my-4 text-center text-[11px] font-medium text-neutral-500">
                            {formatChatDivider(m.created_at)}
                          </div>
                        )}
                        <div
                          className={cn("flex flex-col", mine ? "items-end" : "items-start")}
                        >
                          {m.image_url && (
                            <button
                              type="button"
                              onClick={() => setLightboxSrc(m.image_url)}
                              className="mb-1 overflow-hidden rounded-2xl border border-neutral-800 max-w-[75%] cursor-zoom-in"
                            >
                              <img
                                src={m.image_url}
                                alt="Shared photo"
                                loading="lazy"
                                className={cn(
                                  "max-h-64 w-auto object-cover",
                                  m.status === "sending" && "opacity-70",
                                )}
                              />
                            </button>
                          )}
                          {m.body && (
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedId((cur) => (cur === m.id ? null : m.id))
                              }
                              className={cn(
                                "max-w-[78%] rounded-2xl px-3.5 py-2 text-left text-sm break-words cursor-pointer",
                                mine
                                  ? m.status === "failed"
                                    ? "bg-red-950/70 border border-red-500/40 text-red-100"
                                    : "bg-white text-black"
                                  : "border border-neutral-800 bg-neutral-950 text-neutral-100",
                              )}
                            >
                              {m.body}
                            </button>
                          )}
                          {(showTime || showStatus) && (
                            <div className="mt-1 px-1 flex items-center gap-1 text-[10px] text-neutral-600">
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
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                </div>
              </div>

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
                  type="text"
                  autoComplete="off"
                  enterKeyHint="send"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  maxLength={1000}
                  placeholder={`Message @${active.ghost_name}...`}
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
