"use client";

import { useEffect, useState } from "react";

const DEFAULT_STUN_URLS = [
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
  "stun:stun.cloudflare.com:3478",
];

export function getIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [{ urls: DEFAULT_STUN_URLS }];

  const rawTurnUrls = process.env.NEXT_PUBLIC_TURN_URLS?.trim();
  if (rawTurnUrls) {
    const urls = rawTurnUrls
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length > 0) {
      const turnServer: RTCIceServer = { urls };
      const username = process.env.NEXT_PUBLIC_TURN_USERNAME?.trim();
      const credential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL?.trim();
      if (username) turnServer.username = username;
      if (credential) turnServer.credential = credential;
      servers.push(turnServer);
    }
  }

  return servers;
}

export function formatCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function describeMediaError(err: unknown, wantsVideo: boolean): string {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    return "Calls require HTTPS or localhost to access your microphone and camera.";
  }
  const name = err instanceof DOMException ? err.name : (err as { name?: string } | null)?.name;
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return wantsVideo
        ? "Allow camera and microphone access in your browser address bar to start the call."
        : "Allow microphone access in your browser address bar to start the call.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return wantsVideo
        ? "No camera or microphone was found on this device."
        : "No microphone was found on this device.";
    case "NotReadableError":
    case "TrackStartError":
      return "Your camera or microphone is currently in use by another app.";
    default:
      return "Could not access your microphone or camera.";
  }
}

/**
 * Measures real-time speech amplitude (0..1) from an audio MediaStreamTrack
 * using Web Audio API so voice-call avatars respond to actual speech.
 */
export function useAudioLevel(track: MediaStreamTrack | null, active: boolean): number {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!track || !active || typeof window === "undefined") {
      return;
    }

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let rafId = 0;
    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;

    try {
      ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.78;

      const stream = new MediaStream([track]);
      source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      let lastCommit = 0;

      const sample = (now: number) => {
        if (now - lastCommit >= 60) {
          lastCommit = now;
          analyser.getByteFrequencyData(data);
          // Focus on human speech bins (~100 Hz – 3.5 kHz)
          let sum = 0;
          const bins = Math.min(36, data.length);
          for (let i = 2; i < bins; i += 1) {
            sum += data[i];
          }
          const avg = sum / Math.max(1, bins - 2);
          const normalized = Math.min(1, Math.max(0, (avg - 12) / 95));
          setLevel((prev) => (Math.abs(prev - normalized) > 0.025 ? normalized : prev));
        }
        rafId = window.requestAnimationFrame(sample);
      };

      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      rafId = window.requestAnimationFrame(sample);
    } catch {
      // Ignore Web Audio errors on restricted browsers
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      setLevel(0);
      try {
        source?.disconnect();
        if (ctx && ctx.state !== "closed") {
          void ctx.close().catch(() => {});
        }
      } catch {
        // Ignore teardown errors
      }
    };
  }, [track, active]);

  return track && active ? level : 0;
}
