"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Camera, Loader2, LogOut, MessageCircle } from "lucide-react";
import { useApp } from "@/components/AppProvider";
import { Avatar } from "@/components/Avatar";
import { PostCard } from "@/components/PostCard";
import { SkeletonCard } from "@/components/SkeletonCard";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { compressImageToWebp, validateImageFile } from "@/lib/media";
import type { FeedPost, Profile } from "@/lib/supabase/types";

export default function ProfilePage() {
  const { ghostName } = useParams<{ ghostName: string }>();
  const { user, openAuthModal, signOut, refreshProfile, toast } = useApp();
  const [target, setTarget] = useState<Profile | null>(null);
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [followers, setFollowers] = useState(0);
  const [following, setFollowing] = useState(0);
  const [isFollowing, setIsFollowing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [bioDraft, setBioDraft] = useState("");
  const [editingBio, setEditingBio] = useState(false);
  const [savingBio, setSavingBio] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarRef = useRef<HTMLInputElement>(null);

  const loadProfile = useCallback(async () => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !ghostName) {
      setLoading(false);
      return;
    }

    const { data: prof } = await supabase
      .from("profiles")
      .select("id, ghost_name, bio, avatar_url, created_at")
      .eq("ghost_name", decodeURIComponent(ghostName))
      .maybeSingle();

    if (!prof) {
      setTarget(null);
      setLoading(false);
      return;
    }

    setTarget(prof);
    setBioDraft(prof.bio ?? "");

    const [{ data: postRows }, { count: followerCount }, { count: followingCount }] =
      await Promise.all([
        supabase
          .from("posts_public")
          .select("*")
          .eq("author_id", prof.id)
          .eq("is_anonymous", false)
          .is("parent_id", null)
          .order("created_at", { ascending: false }),
        supabase
          .from("follows")
          .select("*", { count: "exact", head: true })
          .eq("following_id", prof.id),
        supabase
          .from("follows")
          .select("*", { count: "exact", head: true })
          .eq("follower_id", prof.id),
      ]);

    setPosts((postRows ?? []) as FeedPost[]);
    setFollowers(followerCount ?? 0);
    setFollowing(followingCount ?? 0);

    if (user && user.id !== prof.id) {
      const { data: f } = await supabase
        .from("follows")
        .select("follower_id")
        .eq("follower_id", user.id)
        .eq("following_id", prof.id)
        .maybeSingle();
      setIsFollowing(Boolean(f));
    } else {
      setIsFollowing(false);
    }

    setLoading(false);
  }, [ghostName, user]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadProfile();
    }, 0);
    return () => clearTimeout(t);
  }, [loadProfile]);

  const isOwn = Boolean(user && target && user.id === target.id);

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
      await supabase.from("notifications").insert({
        user_id: target.id,
        actor_id: user.id,
        type: "follow",
      });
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
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    setSavingBio(true);
    const { error } = await supabase
      .from("profiles")
      .update({ bio: bioDraft.trim() })
      .eq("id", target.id);
    setSavingBio(false);
    if (error) {
      toast("Could not save bio", "error");
      return;
    }
    setTarget({ ...target, bio: bioDraft.trim() });
    setEditingBio(false);
    toast("Bio updated");
    await refreshProfile();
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
        .upload(path, compressed.blob, { contentType: compressed.contentType });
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

  return (
    <div>
      {/* Cover banner */}
      <div className="h-32 bg-gradient-to-br from-neutral-900 via-neutral-950 to-black border-b border-neutral-800" />

      <div className="px-4 pb-5 border-b border-neutral-800">
        <div className="-mt-10 flex items-end justify-between gap-3">
          <div className="relative">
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

        <div className="mt-3 flex gap-4 text-xs text-neutral-400">
          <span>
            <strong className="text-white">{following}</strong> Following
          </span>
          <span>
            <strong className="text-white">{followers}</strong> Followers
          </span>
          <span>
            <strong className="text-white">{posts.length}</strong> Posts
          </span>
        </div>
      </div>

      <div className="p-3 sm:p-4 space-y-3">
        {posts.length === 0 ? (
          <p className="py-10 text-center text-sm text-neutral-500">
            No public posts yet.
          </p>
        ) : (
          posts.map((post) => (
            <PostCard
              key={post.id}
              post={post}
              onDeleted={(id) => setPosts((prev) => prev.filter((p) => p.id !== id))}
            />
          ))
        )}
      </div>
    </div>
  );
}
