"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, Ghost, Home, LogIn, MessageCircle, Search, User } from "lucide-react";
import { useApp } from "./AppProvider";
import { Avatar } from "./Avatar";
import { RightSidebar } from "./RightSidebar";
import { cn } from "@/lib/utils";

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, user, configured, hasUnreadNotif, hasUnreadDm, openAuthModal } = useApp();
  const isMessages = pathname.startsWith("/messages");

  // Press "/" outside text fields to jump straight to Explore search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement | null)?.isContentEditable) return;
      e.preventDefault();
      router.push("/explore");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const profileHref = profile ? `/profile/${profile.ghost_name}` : "/";
  const navItems = [
    { href: "/", label: "Feed", icon: Home, active: pathname === "/", dot: false },
    {
      href: "/explore",
      label: "Explore",
      icon: Search,
      active: pathname.startsWith("/explore"),
      dot: false,
    },
    {
      href: "/messages",
      label: "DMs",
      icon: MessageCircle,
      active: isMessages,
      dot: hasUnreadDm,
    },
    {
      href: "/notifications",
      label: "Alerts",
      icon: Bell,
      active: pathname.startsWith("/notifications"),
      dot: hasUnreadNotif,
    },
    {
      href: profileHref,
      label: "Profile",
      icon: User,
      active: pathname.startsWith("/profile"),
      dot: false,
    },
  ];

  return (
    <div
      className={cn(
        "group/shell bg-black text-neutral-100 flex justify-center w-full overflow-x-clip",
        isMessages ? "fixed inset-0 overflow-hidden overscroll-none" : "min-h-dvh",
      )}
    >
      <div className={cn("w-full max-w-[1300px] xl:max-w-[1460px] flex min-w-0", isMessages ? "h-full min-h-0 overflow-hidden" : "min-h-dvh")}>
        {/* Desktop left rail (shows labels on xl+ when space fits) */}
        <aside className="hidden md:flex flex-col items-center xl:items-stretch gap-3 w-16 xl:w-48 xl:pr-4 py-5 sticky top-0 h-dvh shrink-0">
          <Link
            href="/"
            aria-label="GhostPost Home"
            className="mb-2 flex items-center gap-2.5 self-center xl:self-start xl:px-2.5 hover:opacity-90 transition"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-neutral-800 bg-neutral-900 text-white shrink-0">
              <Ghost className="h-5 w-5" />
            </div>
            <span className="hidden xl:inline font-bold text-base tracking-tight text-white">
              GhostPost
            </span>
          </Link>

          <nav className="flex flex-col items-center xl:items-stretch gap-1.5 flex-1">
            {navItems.map(({ href, label, icon: Icon, active, dot }) => (
              <Link
                key={label}
                href={href}
                onClick={(e) => {
                  if (!user && label !== "Feed" && label !== "Explore") {
                    e.preventDefault();
                    openAuthModal();
                  }
                }}
                title={label}
                aria-label={label}
                className={cn(
                  "relative flex h-11 w-11 xl:w-full items-center justify-center xl:justify-start xl:gap-3 xl:px-3 rounded-xl transition text-sm font-medium",
                  active
                    ? "bg-neutral-900 text-white border border-neutral-700"
                    : "text-neutral-400 hover:bg-neutral-900/80 hover:text-white",
                )}
              >
                <span className="relative shrink-0">
                  {label === "Profile" && profile ? (
                    <Avatar
                      src={profile.avatar_url}
                      alt={profile.ghost_name}
                      size="sm"
                      className={cn("h-5 w-5", active && "ring-1 ring-white")}
                    />
                  ) : (
                    <Icon className="h-5 w-5" />
                  )}
                  {dot && (
                    <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-black" />
                  )}
                </span>
                <span className="hidden xl:inline truncate">{label}</span>
              </Link>
            ))}
          </nav>

          {!user && (
            <button
              onClick={openAuthModal}
              title="Sign in"
              aria-label="Sign in"
              className="flex h-11 w-11 xl:w-full items-center justify-center xl:justify-start xl:gap-3 xl:px-3 rounded-xl border border-neutral-800 text-neutral-300 hover:bg-neutral-900 hover:text-white transition text-sm font-medium cursor-pointer"
            >
              <LogIn className="h-5 w-5 shrink-0" />
              <span className="hidden xl:inline">Sign in</span>
            </button>
          )}
        </aside>

        {/* Main centered column */}
        <main
          className={cn(
            "flex-1 min-w-0 overflow-x-clip border-x border-neutral-800",
            isMessages
              ? "h-full flex flex-col overflow-hidden pb-14 md:pb-0 group-has-[[data-chat-open]]/shell:max-sm:pb-0"
              : "pb-20 md:pb-8",
          )}
        >
          {!configured && (
            <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200 shrink-0">
              Supabase is not configured yet. Copy <code className="font-mono">.env.example</code> to{" "}
              <code className="font-mono">.env.local</code> and run <code className="font-mono">supabase/schema.sql</code> to enable live data.
            </div>
          )}
          {children}
        </main>

        <RightSidebar />
      </div>

      {/* Mobile bottom navigation */}
      <nav className="md:hidden group-has-[[data-chat-open]]/shell:max-sm:hidden fixed bottom-0 inset-x-0 z-40 h-14 border-t border-neutral-800 bg-black/95 backdrop-blur flex items-center w-full overflow-hidden">
        {navItems.map(({ href, label, icon: Icon, active, dot }) => (
          <Link
            key={label}
            href={href}
            onClick={(e) => {
              if (!user && label !== "Feed" && label !== "Explore") {
                e.preventDefault();
                openAuthModal();
              }
            }}
            className={cn(
              "relative flex flex-1 min-w-0 flex-col items-center gap-0.5 px-1 py-1 rounded-lg text-[10px] sm:text-[11px]",
              active ? "text-white" : "text-neutral-500",
            )}
          >
            <span className="relative">
              {label === "Profile" && profile ? (
                <Avatar
                  src={profile.avatar_url}
                  alt={profile.ghost_name}
                  size="sm"
                  className={cn("h-5 w-5", active && "ring-1 ring-white")}
                />
              ) : (
                <Icon className="h-5 w-5" />
              )}
              {dot && (
                <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-black" />
              )}
            </span>
            <span className="truncate max-w-full">{label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
