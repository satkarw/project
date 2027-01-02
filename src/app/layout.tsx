import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { AppProvider } from "@/components/AppProvider";
import { AppShell } from "@/components/AppShell";
import { CallProvider } from "@/components/CallProvider";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  interactiveWidget: "resizes-content",
  themeColor: "#0f1115",
};

export const metadata: Metadata = {
  title: "GhostPost — Say it under a mask",
  description: "A minimalist pseudonymous social feed with optional anonymous posting, photo uploads, replies, follows, and live DMs.",
  appleWebApp: {
    capable: true,
    title: "GhostPost",
    statusBarStyle: "black-translucent",
  },
  icons: {
    apple: "/icon-192.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased bg-black text-neutral-100 min-h-screen`}>
        <AppProvider>
          <CallProvider>
            <AppShell>{children}</AppShell>
          </CallProvider>
        </AppProvider>
      </body>
    </html>
  );
}
