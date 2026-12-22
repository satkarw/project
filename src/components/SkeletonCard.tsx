export function SkeletonCard() {
  return (
    <div className="rounded-2xl border border-neutral-800 bg-neutral-950 p-4 animate-pulse">
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-full bg-neutral-800" />
        <div className="space-y-2 flex-1">
          <div className="h-3.5 w-32 rounded bg-neutral-800" />
          <div className="h-2.5 w-16 rounded bg-neutral-900" />
        </div>
      </div>
      <div className="mt-4 space-y-2">
        <div className="h-3.5 w-full rounded bg-neutral-800" />
        <div className="h-3.5 w-4/5 rounded bg-neutral-800" />
      </div>
    </div>
  );
}
