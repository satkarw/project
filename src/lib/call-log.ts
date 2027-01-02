export interface CallLogPayload {
  v: 1;
  callId: string;
  event: "started" | "ended" | "missed";
  mode: "audio" | "video";
  callerId: string;
  callerName: string;
  durationSec?: number;
}

const CALL_LOG_PREFIX = "[[gp_call:";
const CALL_LOG_SUFFIX = "]]";

export function encodeCallLog(payload: Omit<CallLogPayload, "v">): string {
  const full: CallLogPayload = { v: 1, ...payload };
  return `${CALL_LOG_PREFIX}${JSON.stringify(full)}${CALL_LOG_SUFFIX}`;
}

export function parseCallLog(body: string | null | undefined): CallLogPayload | null {
  if (!body) return null;
  const trimmed = body.trim();
  if (!trimmed.startsWith(CALL_LOG_PREFIX) || !trimmed.endsWith(CALL_LOG_SUFFIX)) {
    return null;
  }
  const jsonStr = trimmed.slice(CALL_LOG_PREFIX.length, -CALL_LOG_SUFFIX.length);
  try {
    const parsed = JSON.parse(jsonStr) as Partial<CallLogPayload>;
    if (
      parsed &&
      parsed.v === 1 &&
      typeof parsed.callId === "string" &&
      (parsed.event === "started" || parsed.event === "ended" || parsed.event === "missed") &&
      (parsed.mode === "audio" || parsed.mode === "video") &&
      typeof parsed.callerId === "string" &&
      typeof parsed.callerName === "string"
    ) {
      return {
        v: 1,
        callId: parsed.callId,
        event: parsed.event,
        mode: parsed.mode,
        callerId: parsed.callerId,
        callerName: parsed.callerName,
        durationSec:
          typeof parsed.durationSec === "number" && Number.isFinite(parsed.durationSec)
            ? Math.max(0, Math.round(parsed.durationSec))
            : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function formatCallLogDuration(seconds?: number): string {
  if (typeof seconds !== "number" || seconds <= 0) return "0s";
  const safe = Math.floor(seconds);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  return `${s}s`;
}

export function describeCallLogPreview(log: CallLogPayload, viewerId?: string): string {
  const kind = log.mode === "video" ? "video call" : "audio call";
  if (log.event === "started") {
    return viewerId && log.callerId === viewerId
      ? `You started a ${kind}`
      : `${log.callerName} started a ${kind}`;
  }
  if (log.event === "ended") {
    const label = log.mode === "video" ? "Video call ended" : "Audio call ended";
    return log.durationSec ? `${label} · ${formatCallLogDuration(log.durationSec)}` : label;
  }
  return log.mode === "video" ? "Missed video call" : "Missed audio call";
}
