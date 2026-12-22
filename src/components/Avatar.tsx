import { Ghost } from "lucide-react";
import { cn } from "@/lib/utils";

interface AvatarProps {
  src?: string | null;
  alt: string;
  anonymous?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const sizes = {
  sm: "h-8 w-8",
  md: "h-10 w-10",
  lg: "h-20 w-20",
};

export function Avatar({ src, alt, anonymous, size = "md", className }: AvatarProps) {
  if (anonymous) {
    return (
      <div
        className={cn(
          "shrink-0 rounded-full border border-neutral-700 bg-neutral-900 flex items-center justify-center text-neutral-300",
          sizes[size],
          className,
        )}
      >
        <Ghost className={size === "lg" ? "h-9 w-9" : "h-5 w-5"} />
      </div>
    );
  }

  return (
    <img
      src={src || "/logo.png"}
      alt={alt}
      className={cn(
        "shrink-0 rounded-full border border-neutral-800 bg-neutral-900 object-cover",
        sizes[size],
        className,
      )}
    />
  );
}
