import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import * as webpush from "web-push";
import { describeCallLogPreview, parseCallLog } from "@/lib/call-log";

export const runtime = "nodejs";

type PushRequestBody =
  | { kind: "message"; recordId: string }
  | { kind: "notification"; recordId: string }
  | { kind: "call"; recipientId: string; mode: "audio" | "video" };

interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

const NOTIF_LABELS: Record<string, string> = {
  like: "liked your post",
  reply: "replied to your post",
  follow: "started following you",
  repost: "reposted your post",
  mention: "mentioned you in a post",
};

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !secretKey) return null;
  return createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function configureVapid() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@ghostpost.app";
  if (!publicKey || !privateKey) return false;
  webpush.setVapidDetails(subject, publicKey, privateKey);
  return true;
}

export async function POST(req: Request) {
  const admin = getAdminClient();
  if (!admin || !configureVapid()) {
    return NextResponse.json(
      { ok: false, error: "Push notifications are not configured on the server." },
      { status: 503 },
    );
  }

  // Authenticate caller via Supabase access token
  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  const caller = userData?.user;
  if (userErr || !caller) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  let body: PushRequestBody;
  try {
    body = (await req.json()) as PushRequestBody;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const validStandard =
    (body?.kind === "message" || body?.kind === "notification") &&
    typeof body.recordId === "string" &&
    body.recordId.length > 0;
  const validCall =
    body?.kind === "call" &&
    typeof body.recipientId === "string" &&
    body.recipientId.length > 0 &&
    (body.mode === "audio" || body.mode === "video");

  if (!validStandard && !validCall) {
    return NextResponse.json({ ok: false, error: "Invalid payload" }, { status: 400 });
  }

  let recipientId: string | null = null;
  let pushPayload: {
    kind: "message" | "notification" | "call";
    title: string;
    body: string;
    icon: string;
    badge: string;
    image?: string;
    tag: string;
    renotify: boolean;
    url: string;
  } | null = null;

  if (body.kind === "call") {
    if (body.recipientId === caller.id) {
      return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
    }

    const { data: sender } = await admin
      .from("profiles")
      .select("ghost_name, avatar_url")
      .eq("id", caller.id)
      .maybeSingle();

    const senderName = sender?.ghost_name ?? "Someone";
    recipientId = body.recipientId;
    pushPayload = {
      kind: "call",
      title: senderName,
      body: body.mode === "video" ? "Incoming video call" : "Incoming voice call",
      icon: sender?.avatar_url || "/icon-192.png",
      badge: "/icon-192.png",
      tag: `call:${caller.id}`,
      renotify: true,
      url: `/messages?to=${encodeURIComponent(senderName)}`,
    };
  } else if (body.kind === "message") {
    const { data: msg } = await admin
      .from("messages")
      .select("id, sender_id, recipient_id, body, image_url")
      .eq("id", body.recordId)
      .maybeSingle();

    if (!msg || msg.sender_id !== caller.id || msg.recipient_id === caller.id) {
      return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
    }

    const { data: sender } = await admin
      .from("profiles")
      .select("ghost_name, avatar_url")
      .eq("id", caller.id)
      .maybeSingle();

    const senderName = sender?.ghost_name ?? "Someone";
    const trimmed = (msg.body ?? "").trim();
    const callLog = parseCallLog(trimmed);
    const preview = callLog
      ? describeCallLogPreview(callLog, msg.recipient_id)
      : trimmed
        ? trimmed.length > 140
          ? `${trimmed.slice(0, 137)}...`
          : trimmed
        : msg.image_url
          ? "Sent a photo"
          : "Sent you a message";

    recipientId = msg.recipient_id;
    pushPayload = {
      kind: "message",
      title: senderName,
      body: preview,
      icon: sender?.avatar_url || "/icon-192.png",
      badge: "/icon-192.png",
      image: msg.image_url || undefined,
      tag: `dm:${caller.id}`,
      renotify: true,
      url: `/messages?to=${encodeURIComponent(senderName)}`,
    };
  } else {
    const { data: notif } = await admin
      .from("notifications")
      .select("id, user_id, actor_id, type, post_id")
      .eq("id", body.recordId)
      .maybeSingle();

    if (!notif || notif.actor_id !== caller.id || notif.user_id === caller.id) {
      return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
    }

    const label = NOTIF_LABELS[notif.type];
    if (!label) {
      return NextResponse.json({ ok: true, sent: 0 });
    }

    const { data: actor } = await admin
      .from("profiles")
      .select("ghost_name, avatar_url")
      .eq("id", caller.id)
      .maybeSingle();

    const actorName = actor?.ghost_name ?? "Someone";
    const url =
      notif.type === "follow"
        ? `/profile/${encodeURIComponent(actorName)}`
        : notif.post_id
          ? `/post/${encodeURIComponent(notif.post_id)}`
          : "/notifications";

    recipientId = notif.user_id;
    pushPayload = {
      kind: "notification",
      title: "GhostPost",
      body: `${actorName} ${label}`,
      icon: actor?.avatar_url || "/icon-192.png",
      badge: "/icon-192.png",
      tag: `notif:${notif.id}`,
      renotify: true,
      url,
    };
  }

  if (!recipientId || !pushPayload) {
    return NextResponse.json({ ok: true, sent: 0 });
  }

  const { data: subs } = await admin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", recipientId);

  const subscriptions = (subs ?? []) as SubscriptionRow[];
  if (subscriptions.length === 0) {
    return NextResponse.json({ ok: true, sent: 0 });
  }

  const serialized = JSON.stringify(pushPayload);
  const staleIds: string[] = [];

  const results = await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          serialized,
        );
      } catch (err: unknown) {
        const statusCode =
          typeof err === "object" && err !== null && "statusCode" in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          staleIds.push(sub.id);
        }
        throw err;
      }
    }),
  );

  if (staleIds.length > 0) {
    await admin.from("push_subscriptions").delete().in("id", staleIds);
  }

  const sent = results.filter((r) => r.status === "fulfilled").length;
  return NextResponse.json({ ok: true, sent, pruned: staleIds.length });
}
