"use client";

import Link from "next/link";

const TOKEN_RE = /(https?:\/\/[^\s]+|#[a-zA-Z0-9_]{2,32}|@[a-zA-Z0-9_]{3,24})/g;

interface PostTextProps {
  text: string;
  className?: string;
}

// Safely renders #hashtags, @mentions, and https URLs as links without dangerouslySetInnerHTML.
export function PostText({ text, className }: PostTextProps) {
  const parts = text.split(TOKEN_RE);

  return (
    <p className={className}>
      {parts.map((part, idx) => {
        if (part.startsWith("#") && part.length > 2) {
          return (
            <Link
              key={idx}
              href={`/explore?q=${encodeURIComponent(part)}`}
              onClick={(e) => e.stopPropagation()}
              className="text-sky-400 hover:underline"
            >
              {part}
            </Link>
          );
        }
        if (part.startsWith("@") && part.length > 3) {
          const handle = part.slice(1);
          return (
            <Link
              key={idx}
              href={`/profile/${encodeURIComponent(handle)}`}
              onClick={(e) => e.stopPropagation()}
              className="rounded bg-neutral-800/90 px-1 py-0.5 text-white font-medium hover:bg-neutral-700 transition"
            >
              {part}
            </Link>
          );
        }
        if (part.startsWith("http://") || part.startsWith("https://")) {
          return (
            <a
              key={idx}
              href={part}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="text-sky-400 hover:underline break-all"
            >
              {part}
            </a>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </p>
  );
}
