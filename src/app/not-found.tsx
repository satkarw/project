import Link from "next/link";
import { Ghost } from "lucide-react";

export default function NotFound() {
  return (
    <div className="flex min-h-[70dvh] flex-col items-center justify-center px-6 text-center">
      <div className="rounded-2xl border border-neutral-800 bg-neutral-950 p-4 mb-4">
        <Ghost className="h-8 w-8 text-neutral-400" />
      </div>
      <h1 className="text-xl font-bold text-white">This ghost vanished</h1>
      <p className="mt-2 max-w-xs text-sm text-neutral-400">
        The page, post, or handle you&apos;re looking for doesn&apos;t exist anymore.
      </p>
      <Link
        href="/"
        className="mt-5 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-neutral-200 transition"
      >
        Back to feed
      </Link>
    </div>
  );
}
