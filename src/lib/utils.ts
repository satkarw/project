const MAX_GHOST_NAME_RE = /^[a-zA-Z0-9_]{3,24}$/;
const HASHTAG_RE = /#([a-zA-Z0-9_]{2,32})/g;
const MENTION_RE = /@([a-zA-Z0-9_]{3,24})/g;

export function validateGhostName(raw: string): string | null {
  const name = raw.trim();
  if (!MAX_GHOST_NAME_RE.test(name)) {
    return "Use 3–24 characters: letters, numbers, or underscore.";
  }
  return null;
}

export function formatRelativeTime(iso: string): string {
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diffSec < 60) return "now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(
    new Date(iso),
  );
}

export function formatChatDivider(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);

  if (dayDiff <= 0) {
    const diffMin = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
    if (diffMin < 1) return "Just now";
    if (diffMin < 60) return `${diffMin} min ago`;
    const diffHr = Math.floor(diffMin / 60);
    return `${diffHr} ${diffHr === 1 ? "hour" : "hours"} ago`;
  }
  if (dayDiff === 1) {
    const time = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
    return `Yesterday ${time}`;
  }
  if (dayDiff < 30) return `${dayDiff} days ago`;
  if (dayDiff < 365) {
    const months = Math.max(1, Math.floor(dayDiff / 30));
    return `${months} ${months === 1 ? "month" : "months"} ago`;
  }
  const years = Math.max(1, Math.floor(dayDiff / 365));
  return `${years} ${years === 1 ? "year" : "years"} ago`;
}

export function formatJoinDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" }).format(
    new Date(iso),
  );
}

export function extractMentions(text: string): string[] {
  const handles = new Set<string>();
  for (const match of text.matchAll(MENTION_RE)) {
    handles.add(match[1].toLowerCase());
  }
  return Array.from(handles);
}

export function extractHashtags(text: string): string[] {
  const tags = new Set<string>();
  for (const match of text.matchAll(HASHTAG_RE)) {
    tags.add(match[1].toLowerCase());
  }
  return Array.from(tags);
}

export function getTrendingTags(bodies: string[], limit = 8): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const body of bodies) {
    for (const tag of extractHashtags(body)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, limit);
}

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}
