"use client";

import { useEffect, useRef, useState } from "react";
import { Ghost, ImagePlus, Loader2, X } from "lucide-react";
import { useApp } from "./AppProvider";
import { Avatar } from "./Avatar";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { compressImageToWebp, validateImageFile } from "@/lib/media";
import { sendPushEvent } from "@/lib/push";
import type { Profile } from "@/lib/supabase/types";
import { cn, extractMentions } from "@/lib/utils";

interface PostComposerProps {
  parentId?: string;
  placeholder?: string;
  onPosted: () => void;
}

const ACTIVE_MENTION_RE = /(?:^|\s)@([a-zA-Z0-9_]{1,24})$/;

export function PostComposer({
  parentId,
  placeholder = "Drop a ghost thought...",
  onPosted,
}: PostComposerProps) {
  const { user, profile, openAuthModal, toast } = useApp();
  const [body, setBody] = useState("");
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionMatches, setMentionMatches] = useState<Profile[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!mentionQuery) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from("profiles")
        .select("id, ghost_name, bio, avatar_url, created_at")
        .ilike("ghost_name", `${mentionQuery}%`)
        .limit(5);
      setMentionMatches((data ?? []) as Profile[]);
    }, 120);
    return () => clearTimeout(t);
  }, [mentionQuery]);

  const updateMentionQuery = (text: string, cursor: number) => {
    const before = text.slice(0, cursor);
    const match = before.match(ACTIVE_MENTION_RE);
    if (match) {
      setMentionQuery(match[1]);
    } else {
      setMentionQuery(null);
      setMentionMatches([]);
    }
  };

  const insertMention = (handle: string) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? body.length;
    const before = body.slice(0, cursor).replace(/@([a-zA-Z0-9_]{1,24})$/, `@${handle} `);
    const after = body.slice(cursor);
    const next = `${before}${after}`;
    setBody(next);
    setMentionQuery(null);
    setMentionMatches([]);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(before.length, before.length);
      }
    });
  };

  const handleFile = (next: File | undefined) => {
    if (!next) return;
    const err = validateImageFile(next);
    if (err) {
      setError(err);
      toast(err, "error");
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setError(null);
    setFile(next);
    setPreview(URL.createObjectURL(next));
  };

  const clearImage = () => {
    if (preview) URL.revokeObjectURL(preview);
    setFile(null);
    setPreview(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleSubmit = async () => {
    if (!user || !profile) {
      openAuthModal();
      return;
    }
    const trimmed = body.trim();
    if (!trimmed) {
      setError("Write something before posting.");
      return;
    }

    const supabase = getSupabaseBrowser();
    if (!supabase) {
      setError("Supabase is not configured.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setMentionQuery(null);
    setMentionMatches([]);

    try {
      let imageUrl: string | null = null;

      if (file) {
        setStatus("Compressing...");
        const compressed = await compressImageToWebp(file);
        setStatus("Uploading...");
        const path = `${user.id}/${crypto.randomUUID()}.${compressed.ext}`;
        const { error: uploadErr } = await supabase.storage
          .from("media")
          .upload(path, compressed.blob, { contentType: compressed.contentType, cacheControl: "31536000" });
        if (uploadErr) throw uploadErr;
        imageUrl = supabase.storage.from("media").getPublicUrl(path).data.publicUrl;
      }

      setStatus("Posting...");
      const { data: inserted, error: insertErr } = await supabase
        .from("posts")
        .insert({
          author_id: user.id,
          body: trimmed,
          image_url: imageUrl,
          is_anonymous: isAnonymous,
          parent_id: parentId ?? null,
        })
        .select("id")
        .single();
      if (insertErr) throw insertErr;

      // Skip notifications when anonymous so authorship is never leaked.
      if (!isAnonymous && inserted) {
        const targetPostId = parentId ?? inserted.id;
        let repliedToUserId: string | null = null;
        if (parentId) {
          const { data: parentPost } = await supabase
            .from("posts")
            .select("author_id")
            .eq("id", parentId)
            .maybeSingle();
          if (parentPost && parentPost.author_id !== user.id) {
            repliedToUserId = parentPost.author_id;
            const { data: replyNotif, error: replyErr } = await supabase
              .from("notifications")
              .insert({
                user_id: parentPost.author_id,
                actor_id: user.id,
                type: "reply",
                post_id: parentId,
              })
              .select("id")
              .single();
            if (replyErr) console.error("reply notification failed:", replyErr.message);
            if (replyNotif?.id) sendPushEvent("notification", replyNotif.id);
          }
        }

        const mentioned = extractMentions(trimmed);
        if (mentioned.length > 0) {
          // Case-insensitive match because ghost_name preserves casing while extractMentions lowercases.
          const { data: mentionedProfs } = await supabase
            .from("profiles")
            .select("id")
            .or(mentioned.map((m) => `ghost_name.ilike.${m}`).join(","))
            .neq("id", user.id);
          const toNotify = (mentionedProfs ?? []).filter((p) => p.id !== repliedToUserId);
          if (toNotify.length > 0) {
            const { data: mentionNotifs, error: mentionErr } = await supabase
              .from("notifications")
              .insert(
                toNotify.map((p) => ({
                  user_id: p.id,
                  actor_id: user.id,
                  type: "mention",
                  post_id: targetPostId,
                })),
              )
              .select("id");
            if (mentionErr) console.error("mention notification failed:", mentionErr.message);
            for (const n of mentionNotifs ?? []) {
              sendPushEvent("notification", n.id);
            }
          }
        }
      }

      setBody("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";
      clearImage();
      setIsAnonymous(false);
      toast(parentId ? "Reply posted" : isAnonymous ? "Posted anonymously" : "Posted!");
      onPosted();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not publish post.";
      setError(msg);
      toast(msg, "error");
    } finally {
      setSubmitting(false);
      setStatus(null);
    }
  };

  const remaining = 1000 - body.length;

  return (
    <div className="mx-3 sm:mx-4 mt-4 mb-2 rounded-2xl border border-neutral-800 bg-neutral-900/70 px-4 py-4 shadow-sm focus-within:border-neutral-700 transition-colors">
      <div className="flex gap-3">
        <Avatar
          src={profile?.avatar_url}
          alt={profile?.ghost_name ?? "Guest"}
          anonymous={isAnonymous}
        />

        <div className="relative flex-1 min-w-0">
          <textarea
            ref={textareaRef}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${e.target.scrollHeight}px`;
              updateMentionQuery(e.target.value, e.target.selectionStart ?? e.target.value.length);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSubmit();
              } else if (e.key === "Escape" && mentionMatches.length > 0) {
                setMentionQuery(null);
                setMentionMatches([]);
              } else if (e.key === "Tab" && mentionMatches.length > 0) {
                e.preventDefault();
                insertMention(mentionMatches[0].ghost_name);
              }
            }}
            rows={2}
            maxLength={1000}
            placeholder={placeholder}
            className="w-full max-h-60 resize-none bg-transparent text-[15px] leading-relaxed text-white placeholder-neutral-500 focus:outline-none"
          />

          {/* Live @mention autocomplete */}
          {mentionQuery && mentionMatches.length > 0 && (
            <div className="absolute left-0 top-full z-30 mt-1 w-60 overflow-hidden rounded-xl border border-neutral-700 bg-neutral-950 shadow-2xl">
              {mentionMatches.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMention(m.ghost_name);
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-neutral-900 transition cursor-pointer"
                >
                  <Avatar src={m.avatar_url} alt={m.ghost_name} size="sm" />
                  <span className="font-medium text-white truncate">@{m.ghost_name}</span>
                </button>
              ))}
            </div>
          )}

          {preview && (
            <div className="relative mt-2 w-fit overflow-hidden rounded-xl border border-neutral-800">
              <img src={preview} alt="Preview" className="max-h-72 w-auto object-cover" />
              <button
                type="button"
                onClick={clearImage}
                aria-label="Remove image"
                className="absolute right-2 top-2 rounded-full bg-black/75 p-1 text-white hover:bg-black cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {error && <p className="mt-2 text-xs text-red-400">{error}</p>}

          <div className="mt-3 flex items-center justify-between gap-2 pt-2 border-t border-neutral-800/70 min-w-0">
            <div className="flex items-center gap-1 min-w-0">
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="hidden"
                onChange={(e) => handleFile(e.target.files?.[0])}
              />
              <button
                type="button"
                onClick={() => (user ? fileRef.current?.click() : openAuthModal())}
                title="Add photo"
                aria-label="Add photo"
                className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-white transition cursor-pointer"
              >
                <ImagePlus className="h-4 w-4" />
                <span className="hidden sm:inline">Photo</span>
              </button>

              <button
                type="button"
                onClick={() => setIsAnonymous((v) => !v)}
                aria-pressed={isAnonymous}
                aria-label="Toggle anonymous posting"
                title="Hide your ghost name on this post"
                className={cn(
                  "flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs border transition cursor-pointer",
                  isAnonymous
                    ? "border-neutral-500 bg-neutral-800 text-white"
                    : "border-transparent text-neutral-400 hover:bg-neutral-800 hover:text-white",
                )}
              >
                <Ghost className="h-4 w-4 shrink-0" />
                <span className="max-[380px]:hidden truncate">
                  {isAnonymous ? "Anonymous ON" : "Anonymous"}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-2.5">
              {body.length > 750 && (
                <span
                  className={cn(
                    "text-[11px] tabular-nums",
                    remaining < 50 ? "text-amber-400" : "text-neutral-500",
                  )}
                >
                  {remaining}
                </span>
              )}
              <button
                type="button"
                onClick={handleSubmit}
                disabled={submitting}
                aria-label={submitting ? (status ?? "Working...") : undefined}
                className="relative inline-flex shrink-0 items-center justify-center rounded-xl bg-white px-4 py-1.5 text-sm font-semibold text-black transition hover:bg-neutral-200 disabled:opacity-60 cursor-pointer"
              >
                <span className={cn(submitting && "invisible")}>
                  {parentId ? "Reply" : "Post"}
                </span>
                {submitting && (
                  <Loader2 className="absolute h-4 w-4 animate-spin" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
