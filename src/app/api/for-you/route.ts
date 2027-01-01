import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const FEEDS = [
  "at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/whats-hot",
  "at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/hot-classic",
] as const;

const BLOCKED_LABELS = new Set(["porn", "nudity", "sexual", "gore", "graphic-media"]);

export interface ExternalPost {
  id: string;
  authorName: string;
  authorAvatar: string | null;
  text: string;
  createdAt: string;
  images: string[];
  likeCount: number;
  replyCount: number;
  repostCount: number;
}

interface BskyMediaView {
  $type?: string;
  images?: Array<{ fullsize?: string; thumb?: string }>;
  media?: {
    $type?: string;
    images?: Array<{ fullsize?: string; thumb?: string }>;
  };
}

interface BskyFeedItem {
  reason?: { $type?: string };
  post?: {
    uri?: string;
    author?: {
      displayName?: string;
      handle?: string;
      avatar?: string;
    };
    record?: {
      text?: string;
      createdAt?: string;
      langs?: string[];
    };
    embed?: BskyMediaView;
    labels?: Array<{ val?: string }>;
    likeCount?: number;
    replyCount?: number;
    repostCount?: number;
  };
}

function extractImages(embed?: BskyMediaView): string[] {
  if (!embed) return [];
  const list = embed.images ?? embed.media?.images ?? [];
  return list
    .map((img) => img.fullsize || img.thumb)
    .filter((u): u is string => Boolean(u))
    .slice(0, 4);
}

function cleanHandle(handle?: string): string {
  if (!handle) return "user";
  return handle.replace(/\.bsky\.social$/i, "");
}

function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function fetchBskyFeed(feedUri: string, cursor: string) {
  const url = new URL("https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed");
  url.searchParams.set("feed", feedUri);
  url.searchParams.set("limit", "25");
  if (cursor) url.searchParams.set("cursor", cursor);

  const res = await fetch(url.toString(), {
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) return { feed: [] as BskyFeedItem[], cursor: "" };
  const data = (await res.json()) as { feed?: BskyFeedItem[]; cursor?: string };
  return { feed: data.feed ?? [], cursor: data.cursor ?? "" };
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  // Composite cursor: "<c0>|<c1>" so both feeds advance on every refresh & infinite scroll
  const rawCursor = searchParams.get("cursor") ?? "";
  const [c0 = "", c1 = ""] = rawCursor.split("|");

  try {
    const [r0, r1] = await Promise.all([
      fetchBskyFeed(FEEDS[0], c0),
      fetchBskyFeed(FEEDS[1], c1),
    ]);

    const seen = new Set<string>();
    const posts: ExternalPost[] = [];

    for (const item of [...r0.feed, ...r1.feed]) {
      const post = item.post;
      if (!post?.uri || seen.has(post.uri)) continue;
      if (post.labels?.some((l) => l.val && BLOCKED_LABELS.has(l.val))) continue;

      const text = (post.record?.text ?? "").trim();
      const images = extractImages(post.embed);
      if (!text && images.length === 0) continue;

      seen.add(post.uri);
      posts.push({
        id: post.uri,
        authorName: post.author?.displayName?.trim() || cleanHandle(post.author?.handle),
        authorAvatar: post.author?.avatar ?? null,
        text,
        createdAt: post.record?.createdAt || new Date().toISOString(),
        images,
        likeCount: post.likeCount ?? 0,
        replyCount: post.replyCount ?? 0,
        repostCount: post.repostCount ?? 0,
      });
    }

    const nextCursor = r0.cursor || r1.cursor ? `${r0.cursor}|${r1.cursor}` : null;

    return NextResponse.json(
      { posts: shuffle(posts), cursor: nextCursor },
      { headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  } catch {
    return NextResponse.json({ posts: [], cursor: null }, { status: 502 });
  }
}
