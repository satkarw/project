import { NextResponse } from "next/server";

export interface ExternalReply {
  id: string;
  authorName: string;
  authorAvatar: string | null;
  text: string;
  createdAt: string;
  likeCount: number;
}

interface BskyThreadNode {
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
    };
    likeCount?: number;
  };
  replies?: BskyThreadNode[];
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const uri = searchParams.get("uri");
  if (!uri || !uri.startsWith("at://")) {
    return NextResponse.json({ replies: [] }, { status: 400 });
  }

  const url = new URL("https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread");
  url.searchParams.set("uri", uri);
  url.searchParams.set("depth", "1");

  try {
    const res = await fetch(url.toString(), {
      next: { revalidate: 60 },
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return NextResponse.json({ replies: [] });

    const data = (await res.json()) as { thread?: BskyThreadNode };
    const replies: ExternalReply[] = [];

    for (const node of (data.thread?.replies ?? []).slice(0, 40)) {
      const p = node.post;
      const text = (p?.record?.text ?? "").trim();
      if (!p?.uri || !text) continue;
      replies.push({
        id: p.uri,
        authorName:
          p.author?.displayName?.trim() ||
          p.author?.handle?.replace(/\.bsky\.social$/i, "") ||
          "user",
        authorAvatar: p.author?.avatar ?? null,
        text,
        createdAt: p.record?.createdAt || new Date().toISOString(),
        likeCount: p.likeCount ?? 0,
      });
    }

    replies.sort((a, b) => b.likeCount - a.likeCount);
    return NextResponse.json({ replies });
  } catch {
    return NextResponse.json({ replies: [] });
  }
}
