"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface LazyImageProps {
  src: string;
  alt: string;
  className?: string;
  skeletonClassName?: string;
  draggable?: boolean;
}

export function LazyImage({
  src,
  alt,
  className,
  skeletonClassName,
  draggable,
}: LazyImageProps) {
  const [loaded, setLoaded] = useState(false);

  return (
    <span
      className={cn(
        "relative block overflow-hidden bg-neutral-900",
        !loaded && "w-full min-h-44",
      )}
    >
      {!loaded && (
        <span
          aria-hidden="true"
          className={cn(
            "absolute inset-0 flex items-center justify-center bg-neutral-900",
            skeletonClassName,
          )}
        >
          <span className="skeleton-shimmer absolute inset-0" />
          <Loader2 className="relative h-5 w-5 animate-spin text-neutral-600" />
        </span>
      )}
      <img
        ref={(el) => {
          if (el?.complete && el.naturalWidth > 0 && !loaded) setLoaded(true);
        }}
        src={src}
        alt={alt}
        loading="lazy"
        draggable={draggable}
        onLoad={() => setLoaded(true)}
        onError={() => setLoaded(true)}
        className={cn(
          "transition-opacity duration-300",
          loaded ? "opacity-100" : "opacity-0",
          className,
        )}
      />
    </span>
  );
}
