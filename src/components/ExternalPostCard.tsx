"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Heart, Loader2, MessageSquare, X } from "lucide-react";
import { SpotlightCard } from "./SpotlightCard";
import { Avatar } from "./Avatar";
import { ImageLightbox } from "./ImageLightbox";
import { LazyImage } from "./LazyImage";
import type { ExternalPost } from "@/app/api/for-you/route";
import type { ExternalReply } from "@/app/api/for-you/thread/route";
import { cn, formatRelativeTime } from "@/lib/utils";

interface ExternalPostCardProps {
  post: ExternalPost;
}

// Renders external public posts in GhostPost's native style with zero outgoing links.
export function ExternalPostCard({ post }: ExternalPostCardProps) {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [loadingReplies, setLoadingReplies] = useState(false);
  const [replies, setReplies] = useState<ExternalReply[] | null>(null);
  const [liked, setLiked] = useState(false);

  const openComments = async () => {
    setCommentsOpen(true);
    if (replies !== null) return;
    setLoadingReplies(true);
    try {
      const res = await fetch(`/api/for-you/thread?uri=${encodeURIComponent(post.id)}`);
      const data = (await res.json()) as { replies?: ExternalReply[] };
      setReplies(data.replies ?? []);
    } catch {
      setReplies([]);
    } finally {
      setLoadingReplies(false);
    }
  };

  useEffect(() => {
    if (!commentsOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCommentsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [commentsOpen]);

  return (
    <>
      <SpotlightCard className="p-4 sm:p-5">
        <div className="flex gap-3">
          <Avatar src={post.authorAvatar} alt={post.authorName} size="md" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold text-sm text-white truncate">
                {post.authorName}
              </span>
              <span className="text-xs text-neutral-500 shrink-0">
                {formatRelativeTime(post.createdAt)}
              </span>
            </div>

            {post.text && (
              <p className="mt-1.5 text-[15px] leading-relaxed text-neutral-200 whitespace-pre-wrap break-words">
                {post.text}
              </p>
            )}

            {post.images.length > 0 && (
              <div
                className={cn(
                  "mt-3 grid gap-1.5 overflow-hidden rounded-xl border border-neutral-800",
                  post.images.length === 1 ? "grid-cols-1" : "grid-cols-2",
                )}
              >
                {post.images.map((src, i) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setLightboxSrc(src)}
                    className={cn(
                      "flex justify-center overflow-hidden bg-neutral-950 cursor-zoom-in",
                      post.images.length === 3 && i === 0 && "col-span-2",
                    )}
                  >
                    <LazyImage
                      src={src}
                      alt=""
                      className={cn(
                        post.images.length === 1
                          ? "max-h-[460px] w-auto max-w-full object-contain"
                          : "h-52 w-full object-cover",
                      )}
                    />
                  </button>
                ))}
              </div>
            )}

            {/* Actions (stay in GhostPost — zero outgoing links) */}
            <div className="mt-3 flex items-center gap-6 text-neutral-500 text-xs">
              <button
                type="button"
                onClick={() => setLiked((v) => !v)}
                className={cn(
                  "flex items-center gap-1.5 transition cursor-pointer",
                  liked ? "text-rose-400" : "hover:text-rose-400",
                )}
              >
                <Heart className={cn("h-4 w-4", liked && "fill-current")} />
                <span className="tabular-nums">{post.likeCount + (liked ? 1 : 0)}</span>
              </button>

              <button
                type="button"
                onClick={() => void openComments()}
                className="flex items-center gap-1.5 hover:text-white transition cursor-pointer"
              >
                <MessageSquare className="h-4 w-4" />
                <span className="tabular-nums">{post.replyCount}</span>
              </button>
            </div>
          </div>
        </div>
      </SpotlightCard>

      {/* Instagram-style comments drawer (bottom sheet on mobile, modal on desktop) */}
      <AnimatePresence>
        {commentsOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setCommentsOpen(false)}
            role="dialog"
            aria-modal="true"
            aria-label="Comments"
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm sm:p-4"
          >
            <motion.div
              initial={{ y: 32, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 24, opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-lg max-h-[82dvh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-neutral-800 bg-neutral-950 overflow-hidden shadow-2xl"
            >
              {/* Drag handle (mobile) + header */}
              <div className="shrink-0 border-b border-neutral-800">
                <div className="sm:hidden mx-auto mt-2 h-1 w-9 rounded-full bg-neutral-700" />
                <div className="flex items-center justify-between px-4 py-3">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-white">Comments</h2>
                    <span className="text-xs text-neutral-500 tabular-nums">
                      {post.replyCount}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCommentsOpen(false)}
                    aria-label="Close comments"
                    className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-900 hover:text-white cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Scrollable comments list */}
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
                {/* Original post context */}
                <div className="flex gap-3 px-4 py-3.5 border-b border-neutral-900 bg-black/40">
                  <Avatar src={post.authorAvatar} alt={post.authorName} size="sm" className="h-8 w-8" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-white truncate">
                        {post.authorName}
                      </span>
                      <span className="text-[11px] text-neutral-500 shrink-0">
                        {formatRelativeTime(post.createdAt)}
                      </span>
                    </div>
                    {post.text && (
                      <p className="mt-1 text-sm leading-relaxed text-neutral-300 line-clamp-3 break-words">
                        {post.text}
                      </p>
                    )}
                  </div>
                </div>

                {loadingReplies ? (
                  <div className="flex justify-center py-12 text-neutral-500">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : !replies || replies.length === 0 ? (
                  <p className="py-12 text-center text-sm text-neutral-500">
                    No comments yet.
                  </p>
                ) : (
                  <div className="divide-y divide-neutral-900">
                    {replies.map((r) => (
                      <div key={r.id} className="flex gap-3 px-4 py-3.5">
                        <Avatar src={r.authorAvatar} alt={r.authorName} size="sm" className="h-8 w-8" />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-white truncate">
                              {r.authorName}
                            </span>
                            <span className="text-[11px] text-neutral-500 shrink-0">
                              {formatRelativeTime(r.createdAt)}
                            </span>
                          </div>
                          <p className="mt-1 text-sm leading-relaxed text-neutral-200 whitespace-pre-wrap break-words">
                            {r.text}
                          </p>
                          {r.likeCount > 0 && (
                            <div className="mt-1.5 flex items-center gap-1 text-[11px] text-neutral-500">
                              <Heart className="h-3 w-3" />
                              <span className="tabular-nums">{r.likeCount}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
    </>
  );
}
