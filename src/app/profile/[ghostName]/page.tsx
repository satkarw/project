"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { Calendar, Camera, Loader2, LogOut, MessageCircle, X } from "lucide-react";
import { useApp } from "@/components/AppProvider";
import { Avatar } from "@/components/Avatar";
import { PostCard } from "@/components/PostCard";
import { PostComposer } from "@/components/PostComposer";
import { SkeletonCard } from "@/components/SkeletonCard";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { compressImageToWebp, validateImageFile } from "@/lib/media";
import { sendPushEvent } from "@/lib/push";
import type { FeedPost, Profile } from "@/lib/supabase/types";
import { cn, formatJoinDate, validateGhostName } from "@/lib/utils";

type ProfileTab = "posts" | "reposts" | "likes" | "saved";

export default function ProfilePage() {
  const { ghostName } = useParams<{ ghostName: string }>();
  const router = useRouter();
  const { user, openAuthModal, signOut, refreshProfile, toast } = useApp();
  const [target, setTarget] = useState<Profile | null>(null);
  const [tab, setTab] = useState<ProfileTab>("posts");
  const [items, setItems] = useState<FeedPost[]>([]);
  const [postCount, setPostCount] = useState(0);
  const [followers, setFollowers] = useState(0);
  const [following, setFollowing] = useState(0);
  const [isFollowing, setIsFollowing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingTab, setLoadingTab] = useState(false);
  const [bioDraft, setBioDraft] = useState("");
  const [handleDraft, setHandleDraft] = useState("");
  const [editingBio, setEditingBio] = useState(false);
  const [savingBio, setSavingBio] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [listModal, setListModal] = useState<"followers" | "following" | null>(null);
  const [listProfiles, setListProfiles] = useState<Profile[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const avatarRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLInputElement>(null);

  const isOwn = Boolean(user && target && user.id === target.id);

  const loadTab = useCallback(async (prof: Profile, nextTab: ProfileTab) => {
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    setLoadingTab(true);

    if (nextTab === "posts") {
      const { data } = await supabase
        .from("posts_public")
        .select("*")
        .eq("author_id", prof.id)
        .eq("is_anonymous", false)
        .is("parent_id", null)
        .order("created_at", { ascending: false });
      const rows = (data ?? []) as FeedPost[];
      setItems(rows);
      setPostCount(rows.length);
    } else if (nextTab === "reposts") {
      const { data: rpRows, error } = await supabase
        .from("reposts")
        .select("post_id")
        .eq("user_id", prof.id)
        .order("created_at", { ascending: false })
        .limit(40);
      if (error) {
        setItems([]);
      } else {
        const ids = (rpRows ?? []).map((r) => r.post_id);
        if (ids.length === 0) {
          setItems([]);
        } else {
          const { data } = await supabase.from("posts_public").select("*").in("id", ids);
          const byId = new Map(((data ?? []) as FeedPost[]).map((p) => [p.id, p]));
          setItems(ids.map((id) => byId.get(id)).filter(Boolean) as FeedPost[]);
        }
      }
    } else if (nextTab === "likes") {
      const { data: likeRows } = await supabase
        .from("likes")
        .select("post_id")
        .eq("user_id", prof.id)
        .order("created_at", { ascending: false })
        .limit(40);
      const ids = (likeRows ?? []).map((l) => l.post_id);
      if (ids.length === 0) {
        setItems([]);
      } else {
        const { data } = await supabase.from("posts_public").select("*").in("id", ids);
        const byId = new Map(((data ?? []) as FeedPost[]).map((p) => [p.id, p]));
        setItems(ids.map((id) => byId.get(id)).filter(Boolean) as FeedPost[]);
      }
    } else if (nextTab === "saved") {
      const { data: bmRows, error } = await supabase
        .from("bookmarks")
        .select("post_id")
        .eq("user_id", prof.id)
        .order("created_at", { ascending: false })
        .limit(40);
      if (error) {
        setItems([]);
        toast("Run PENDING_SQL.md migration to enable Saved bookmarks", "info");
      } else {
        const ids = (bmRows ?? []).map((b) => b.post_id);
        if (ids.length === 0) {
          setItems([]);
        } else {
          const { data } = await supabase.from("posts_public").select("*").in("id", ids);
          const byId = new Map(((data ?? []) as FeedPost[]).map((p) => [p.id, p]));
          setItems(ids.map((id) => byId.get(id)).filter(Boolean) as FeedPost[]);
        }
      }
    }
    setLoadingTab(false);
  }, [toast]);

  const loadProfile = useCallback(async () => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !ghostName) {
      setLoading(false);
      return;
    }

    const { data: prof } = await supabase
      .from("profiles")
      .select("*")
      .eq("ghost_name", decodeURIComponent(ghostName))
      .maybeSingle();

    if (!prof) {
      setTarget(null);
      setLoading(false);
      return;
    }

    const p = prof as Profile;
    setTarget(p);
    setBioDraft(p.bio ?? "");
    setHandleDraft(p.ghost_name);

    const [{ count: followerCount }, { count: followingCount }] = await Promise.all([
      supabase
        .from("follows")
        .select("*", { count: "exact", head: true })
        .eq("following_id", p.id),
      supabase
        .from("follows")
        .select("*", { count: "exact", head: true })
        .eq("follower_id", p.id),
    ]);

    setFollowers(followerCount ?? 0);
    setFollowing(followingCount ?? 0);

    if (user && user.id !== p.id) {
      const { data: f } = await supabase
        .from("follows")
        .select("follower_id")
        .eq("follower_id", user.id)
        .eq("following_id", p.id)
        .maybeSingle();
      setIsFollowing(Boolean(f));
    } else {
      setIsFollowing(false);
    }

    await loadTab(p, "posts");
    setLoading(false);
  }, [ghostName, user, loadTab]);

  useEffect(() => {
    const t = setTimeout(() => {
      setTab("posts");
      void loadProfile();
    }, 0);
    return () => clearTimeout(t);
  }, [loadProfile]);

  const handleTabChange = (next: ProfileTab) => {
    setTab(next);
    if (target) void loadTab(target, next);
  };

  const openFollowList = async (kind: "followers" | "following") => {
    if (!target) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    setListModal(kind);
    setLoadingList(true);

    const { data: rows } = await supabase
      .from("follows")
      .select(kind === "followers" ? "follower_id" : "following_id")
      .eq(kind === "followers" ? "following_id" : "follower_id", target.id)
      .limit(50);

    const ids = (rows ?? []).map((r) =>
      kind === "followers"
        ? (r as { follower_id: string }).follower_id
        : (r as { following_id: string }).following_id,
    );

    if (ids.length === 0) {
      setListProfiles([]);
    } else {
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, ghost_name, bio, avatar_url, created_at")
        .in("id", ids);
      setListProfiles((profs ?? []) as Profile[]);
    }
    setLoadingList(false);
  };

  const toggleFollow = async () => {
    if (!user) {
      openAuthModal();
      return;
    }
    if (!target || isOwn) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    const next = !isFollowing;
    setIsFollowing(next);
    setFollowers((c) => c + (next ? 1 : -1));

    if (next) {
      await supabase.from("follows").insert({ follower_id: user.id, following_id: target.id });
      const { data: notif } = await supabase
        .from("notifications")
        .insert({
          user_id: target.id,
          actor_id: user.id,
          type: "follow",
        })
        .select("id")
        .single();
      if (notif?.id) sendPushEvent("notification", notif.id);
      toast(`Following @${target.ghost_name}`);
    } else {
      await supabase
        .from("follows")
        .delete()
        .eq("follower_id", user.id)
        .eq("following_id", target.id);
      toast(`Unfollowed @${target.ghost_name}`, "info");
    }
  };

  const handleSaveBio = async () => {
    if (!isOwn || !target) return;
    const nextHandle = handleDraft.trim();
    const handleErr = validateGhostName(nextHandle);
    if (handleErr) {
      toast(handleErr, "error");
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    setSavingBio(true);
    const { error } = await supabase
      .from("profiles")
      .update({ bio: bioDraft.trim(), ghost_name: nextHandle })
      .eq("id", target.id);
    setSavingBio(false);
    if (error) {
      toast(
        error.code === "23505" ? "That ghost name is already taken." : "Could not save profile",
        "error",
      );
      return;
    }
    const renamed = nextHandle !== target.ghost_name;
    setTarget({ ...target, bio: bioDraft.trim(), ghost_name: nextHandle });
    setEditingBio(false);
    toast("Profile updated");
    await refreshProfile();
    if (renamed) router.replace(`/profile/${encodeURIComponent(nextHandle)}`);
  };

  const handleTogglePin = async (postId: string) => {
    if (!isOwn || !target) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    const nextPin = target.pinned_post_id === postId ? null : postId;
    const { error } = await supabase
      .from("profiles")
      .update({ pinned_post_id: nextPin })
      .eq("id", target.id);
    if (error) {
      toast("Run PENDING_SQL.md migration to enable pinned posts", "error");
      return;
    }
    setTarget({ ...target, pinned_post_id: nextPin });
    toast(nextPin ? "Post pinned" : "Post unpinned", "info");
  };

  const handleAvatarUpload = async (file: File | undefined) => {
    if (!file || !isOwn || !user || !target) return;
    const err = validateImageFile(file);
    if (err) {
      toast(err, "error");
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setUploadingAvatar(true);
    try {
      const compressed = await compressImageToWebp(file, 400, 0.8);
      const path = `${user.id}/avatar-${Date.now()}.${compressed.ext}`;
      const { error } = await supabase.storage
        .from("media")
        .upload(path, compressed.blob, { contentType: compressed.contentType, cacheControl: "31536000" });
      if (error) throw error;

      const avatarUrl = supabase.storage.from("media").getPublicUrl(path).data.publicUrl;
      await supabase.from("profiles").update({ avatar_url: avatarUrl }).eq("id", user.id);
      setTarget({ ...target, avatar_url: avatarUrl });
      toast("Avatar updated");
      await refreshProfile();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Avatar upload failed", "error");
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleBannerUpload = async (file: File | undefined) => {
    if (!file || !isOwn || !user || !target) return;
    const err = validateImageFile(file);
    if (err) {
      toast(err, "error");
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setUploadingBanner(true);
    try {
      const compressed = await compressImageToWebp(file, 1400, 0.8);
      const path = `${user.id}/banner-${Date.now()}.${compressed.ext}`;
      const { error } = await supabase.storage
        .from("media")
        .upload(path, compressed.blob, { contentType: compressed.contentType, cacheControl: "31536000" });
      if (error) throw error;

      const bannerUrl = supabase.storage.from("media").getPublicUrl(path).data.publicUrl;
      const { error: updErr } = await supabase
        .from("profiles")
        .update({ banner_url: bannerUrl })
        .eq("id", user.id);
      if (updErr) {
        toast("Run PENDING_SQL.md migration to enable banners", "error");
        return;
      }
      setTarget({ ...target, banner_url: bannerUrl });
      toast("Banner updated");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Banner upload failed", "error");
    } finally {
      setUploadingBanner(false);
    }
  };

  if (loading) {
    return (
      <div className="p-4 space-y-3">
        <SkeletonCard />
        <SkeletonCard />
      </div>
    );
  }

  if (!target) {
    return (
      <div className="p-10 text-center text-sm text-neutral-400">
        Ghost profile not found.
      </div>
    );
  }

  const tabs: Array<{ id: ProfileTab; label: string }> = isOwn
    ? [
        { id: "posts", label: "Posts" },
        { id: "reposts", label: "Reposts" },
        { id: "likes", label: "Likes" },
        { id: "saved", label: "Saved" },
      ]
    : [
        { id: "posts", label: "Posts" },
        { id: "reposts", label: "Reposts" },
        { id: "likes", label: "Likes" },
      ];

  return (
    <div>
      {/* Cover banner */}
      <div className="relative h-36 sm:h-40 bg-gradient-to-br from-neutral-900 via-neutral-950 to-black border-b border-neutral-800 overflow-hidden">
        {target.banner_url && (
          <img
            src={target.banner_url}
            alt="Profile banner"
            className="h-full w-full object-cover"
          />
        )}
        {isOwn && (
          <>
            <input
              ref={bannerRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => void handleBannerUpload(e.target.files?.[0])}
            />
            <button
              onClick={() => bannerRef.current?.click()}
              disabled={uploadingBanner}
              title="Change banner"
              aria-label="Change banner"
              className="absolute right-3 top-3 rounded-full border border-neutral-700/80 bg-black/65 p-2 text-white backdrop-blur hover:bg-black disabled:opacity-60 cursor-pointer"
            >
              {uploadingBanner ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
            </button>
          </>
        )}
      </div>

      <div className="px-4 pb-4 border-b border-neutral-800">
        <div className="-mt-10 flex items-end justify-between gap-3">
          <div className="relative z-10">
            <Avatar
              src={target.avatar_url}
              alt={target.ghost_name}
              size="lg"
              className="border-4 border-black"
            />
            {isOwn && (
              <>
                <input
                  ref={avatarRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => void handleAvatarUpload(e.target.files?.[0])}
                />
                <button
                  onClick={() => avatarRef.current?.click()}
                  disabled={uploadingAvatar}
                  title="Change avatar"
                  aria-label="Change avatar"
                  className="absolute bottom-0 right-0 rounded-full border border-neutral-700 bg-neutral-900 p-1.5 text-white hover:bg-neutral-800 disabled:opacity-60 cursor-pointer"
                >
                  {uploadingAvatar ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Camera className="h-3.5 w-3.5" />
                  )}
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isOwn ? (
              <button
                onClick={() => void signOut()}
                className="flex items-center gap-1.5 rounded-xl border border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-300 hover:bg-neutral-900 hover:text-white cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            ) : (
              <>
                <Link
                  href={`/messages?to=${target.ghost_name}`}
                  className="flex items-center gap-1.5 rounded-xl border border-neutral-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-900"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  Message
                </Link>
                <button
                  onClick={() => void toggleFollow()}
                  className={
                    isFollowing
                      ? "rounded-xl border border-neutral-700 px-4 py-1.5 text-xs font-semibold text-white hover:border-red-500/50 hover:text-red-300 cursor-pointer"
                      : "rounded-xl bg-white px-4 py-1.5 text-xs font-semibold text-black hover:bg-neutral-200 cursor-pointer"
                  }
                >
                  {isFollowing ? "Following" : "Follow"}
                </button>
              </>
            )}
          </div>
        </div>

        <h1 className="mt-3 text-xl font-bold">@{target.ghost_name}</h1>

        {editingBio ? (
          <div className="mt-2 flex flex-col gap-2">
            <input
              type="text"
              value={handleDraft}
              onChange={(e) => setHandleDraft(e.target.value)}
              maxLength={24}
              placeholder="ghost_name"
              className="w-full rounded-xl border border-neutral-700 bg-black px-3 py-2 text-sm text-white focus:border-white focus:outline-none"
            />
            <textarea
              value={bioDraft}
              onChange={(e) => setBioDraft(e.target.value)}
              maxLength={200}
              rows={2}
              placeholder="Write a short bio..."
              className="w-full rounded-xl border border-neutral-700 bg-black px-3 py-2 text-sm text-white focus:border-white focus:outline-none"
            />
            <div className="flex gap-2">
              <button
                onClick={() => void handleSaveBio()}
                disabled={savingBio}
                className="flex items-center gap-1 rounded-lg bg-white px-3 py-1 text-xs font-semibold text-black disabled:opacity-60 cursor-pointer"
              >
                {savingBio && <Loader2 className="h-3 w-3 animate-spin" />}
                Save
              </button>
              <button
                onClick={() => setEditingBio(false)}
                className="rounded-lg border border-neutral-700 px-3 py-1 text-xs text-neutral-300 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-1 flex items-center gap-2">
            <p className="text-sm text-neutral-300">
              {target.bio || (isOwn ? "No bio yet." : "")}
            </p>
            {isOwn && (
              <button
                onClick={() => setEditingBio(true)}
                className="text-xs text-neutral-500 hover:text-white cursor-pointer"
              >
                Edit
              </button>
            )}
          </div>
        )}

        <div className="mt-2.5 flex items-center gap-1.5 text-xs text-neutral-500">
          <Calendar className="h-3.5 w-3.5" />
          Joined {formatJoinDate(target.created_at)}
        </div>

        <div className="mt-3 flex gap-4 text-xs text-neutral-400">
          <button
            onClick={() => void openFollowList("following")}
            className="hover:underline cursor-pointer"
          >
            <strong className="text-white">{following}</strong> Following
          </button>
          <button
            onClick={() => void openFollowList("followers")}
            className="hover:underline cursor-pointer"
          >
            <strong className="text-white">{followers}</strong> Followers
          </button>
          <span>
            <strong className="text-white">{postCount}</strong> Posts
          </span>
        </div>
      </div>

      {/* Profile tabs */}
      <div className="flex border-b border-neutral-800 text-sm">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => handleTabChange(t.id)}
            className={cn(
              "flex-1 py-2.5 font-medium transition relative cursor-pointer",
              tab === t.id ? "text-white" : "text-neutral-500 hover:text-neutral-300",
            )}
          >
            {t.label}
            {tab === t.id && (
              <span className="absolute inset-x-4 sm:inset-x-8 bottom-0 h-0.5 rounded-full bg-white" />
            )}
          </button>
        ))}
      </div>

      {isOwn && tab === "posts" && (
        <PostComposer onPosted={() => void loadTab(target, "posts")} />
      )}

      <div className="p-3 sm:p-4 space-y-3">
        {loadingTab ? (
          <>
            <SkeletonCard />
            <SkeletonCard />
          </>
        ) : items.length === 0 ? (
          <p className="py-10 text-center text-sm text-neutral-500">
            {tab === "posts" && "No public posts yet."}
            {tab === "reposts" && "No reposts yet."}
            {tab === "likes" && "No liked posts yet."}
            {tab === "saved" && "No saved bookmarks yet."}
          </p>
        ) : (
          (tab === "posts" && target.pinned_post_id
            ? [
                ...items.filter((p) => p.id === target.pinned_post_id),
                ...items.filter((p) => p.id !== target.pinned_post_id),
              ]
            : items
          ).map((post) => (
            <PostCard
              key={post.id}
              post={post}
              isPinned={tab === "posts" && post.id === target.pinned_post_id}
              onTogglePin={isOwn && tab === "posts" ? (id) => void handleTogglePin(id) : undefined}
              onDeleted={(id) => {
                setItems((prev) => prev.filter((p) => p.id !== id));
                if (tab === "posts") setPostCount((c) => Math.max(0, c - 1));
              }}
            />
          ))
        )}
      </div>

      {/* Followers / Following modal */}
      <AnimatePresence>
        {listModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setListModal(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-950 overflow-hidden shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
                <h2 className="font-semibold capitalize">{listModal}</h2>
                <button
                  onClick={() => setListModal(null)}
                  aria-label="Close"
                  className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-900 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="max-h-80 overflow-y-auto no-scrollbar divide-y divide-neutral-900">
                {loadingList ? (
                  <div className="flex justify-center py-8 text-neutral-500">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : listProfiles.length === 0 ? (
                  <p className="py-8 text-center text-sm text-neutral-500">
                    No {listModal} yet.
                  </p>
                ) : (
                  listProfiles.map((p) => (
                    <Link
                      key={p.id}
                      href={`/profile/${p.ghost_name}`}
                      onClick={() => setListModal(null)}
                      className="flex items-center gap-3 px-4 py-3 hover:bg-neutral-900/60 transition"
                    >
                      <Avatar src={p.avatar_url} alt={p.ghost_name} size="sm" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white truncate">
                          @{p.ghost_name}
                        </p>
                        {p.bio && (
                          <p className="text-xs text-neutral-400 truncate">{p.bio}</p>
                        )}
                      </div>
                    </Link>
                  ))
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
