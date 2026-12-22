"use client";

import { useRef, useState } from "react";
import { Ghost, ImagePlus, Loader2, X } from "lucide-react";
import { useApp } from "./AppProvider";
import { Avatar } from "./Avatar";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { compressImageToWebp, validateImageFile } from "@/lib/media";
import { cn } from "@/lib/utils";

interface PostComposerProps {
  parentId?: string;
  placeholder?: string;
  onPosted: () => void;
}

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
  const fileRef = useRef<HTMLInputElement>(null);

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

    try {
      let imageUrl: string | null = null;

      if (file) {
        setStatus("Compressing...");
        const compressed = await compressImageToWebp(file);
        setStatus("Uploading...");
        const path = `${user.id}/${crypto.randomUUID()}.${compressed.ext}`;
        const { error: uploadErr } = await supabase.storage
          .from("media")
          .upload(path, compressed.blob, { contentType: compressed.contentType });
        if (uploadErr) throw uploadErr;
        imageUrl = supabase.storage.from("media").getPublicUrl(path).data.publicUrl;
      }

      setStatus("Posting...");
      const { error: insertErr } = await supabase.from("posts").insert({
        author_id: user.id,
        body: trimmed,
        image_url: imageUrl,
        is_anonymous: isAnonymous,
        parent_id: parentId ?? null,
      });
      if (insertErr) throw insertErr;

      // Notify parent post author on reply (skip self and anonymous replies)
      if (parentId && !isAnonymous) {
        const { data: parentPost } = await supabase
          .from("posts")
          .select("author_id")
          .eq("id", parentId)
          .maybeSingle();
        if (parentPost && parentPost.author_id !== user.id) {
          await supabase.from("notifications").insert({
            user_id: parentPost.author_id,
            actor_id: user.id,
            type: "reply",
            post_id: parentId,
          });
        }
      }

      setBody("");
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
    <div className="border-b border-neutral-800 px-4 py-4">
      <div className="flex gap-3">
        <Avatar
          src={profile?.avatar_url}
          alt={profile?.ghost_name ?? "Guest"}
          anonymous={isAnonymous}
        />

        <div className="flex-1 min-w-0">
          <textarea
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              if (error) setError(null);
            }}
            rows={2}
            maxLength={1000}
            placeholder={placeholder}
            className="w-full resize-none bg-transparent text-[15px] leading-relaxed text-white placeholder-neutral-500 focus:outline-none"
          />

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

          <div className="mt-3 flex items-center justify-between gap-2 pt-2 border-t border-neutral-900">
            <div className="flex items-center gap-1.5">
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
                className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-neutral-400 hover:bg-neutral-900 hover:text-white transition cursor-pointer"
              >
                <ImagePlus className="h-4 w-4" />
                <span className="hidden sm:inline">Photo</span>
              </button>

              <button
                type="button"
                onClick={() => setIsAnonymous((v) => !v)}
                aria-pressed={isAnonymous}
                title="Hide your ghost name on this post"
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs border transition cursor-pointer",
                  isAnonymous
                    ? "border-neutral-500 bg-neutral-900 text-white"
                    : "border-transparent text-neutral-400 hover:bg-neutral-900 hover:text-white",
                )}
              >
                <Ghost className="h-4 w-4" />
                <span>{isAnonymous ? "Anonymous ON" : "Anonymous"}</span>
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
                className="flex items-center gap-1.5 rounded-xl bg-white px-4 py-1.5 text-sm font-semibold text-black transition hover:bg-neutral-200 disabled:opacity-60 cursor-pointer"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submitting ? status ?? "Working..." : parentId ? "Reply" : "Post"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
