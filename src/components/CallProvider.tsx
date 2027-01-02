"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { AnimatePresence, motion } from "framer-motion";
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  Phone,
  PhoneOff,
  PictureInPicture2,
  RefreshCw,
  SwitchCamera,
  Video,
  VideoOff,
  Volume2,
} from "lucide-react";
import { useApp } from "./AppProvider";
import { Avatar } from "./Avatar";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { encodeCallLog, type CallLogPayload } from "@/lib/call-log";
import { sendCallPushEvent, sendPushEvent } from "@/lib/push";
import {
  describeMediaError,
  formatCallDuration,
  getIceServers,
  useAudioLevel,
} from "@/lib/webrtc";
import { cn } from "@/lib/utils";

export type CallMode = "audio" | "video";
export type CallStatus = "idle" | "outgoing" | "incoming" | "connecting" | "connected";

export interface CallPeer {
  id: string;
  ghost_name: string;
  avatar_url: string | null;
}

interface MediaFlags {
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
}

type CallSignal =
  | {
      type: "invite";
      callId: string;
      from: string;
      to: string;
      mode: CallMode;
      caller: CallPeer;
    }
  | { type: "busy"; callId: string; from: string; to: string }
  | { type: "cancel"; callId: string; from: string; to: string; logged?: boolean }
  | { type: "decline"; callId: string; from: string; to: string; logged?: boolean }
  | {
      type: "accept";
      callId: string;
      from: string;
      to: string;
      audioEnabled: boolean;
      videoEnabled: boolean;
    }
  | {
      type: "offer";
      callId: string;
      from: string;
      to: string;
      sdp: RTCSessionDescriptionInit;
      iceRestart?: boolean;
    }
  | {
      type: "answer";
      callId: string;
      from: string;
      to: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: "ice";
      callId: string;
      from: string;
      to: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: "media-state";
      callId: string;
      from: string;
      to: string;
      audioEnabled: boolean;
      videoEnabled: boolean;
      screenSharing: boolean;
    }
  | { type: "hangup"; callId: string; from: string; to: string; logged?: boolean };

interface SessionRuntime {
  callId: string | null;
  status: CallStatus;
  role: "caller" | "callee" | null;
  mode: CallMode;
  peer: CallPeer | null;
  callerId: string | null;
  callerName: string;
  wasConnected: boolean;
  connectedAt: number | null;
  pc: RTCPeerConnection | null;
  audioSender: RTCRtpSender | null;
  videoSender: RTCRtpSender | null;
  localAudioTrack: MediaStreamTrack | null;
  localVideoTrack: MediaStreamTrack | null;
  remoteAudioTrack: MediaStreamTrack | null;
  remoteVideoTrack: MediaStreamTrack | null;
  pendingCandidates: RTCIceCandidateInit[];
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  facingMode: "user" | "environment";
  iceRestartCount: number;
}

interface OutboundHandle {
  peerId: string;
  channel: RealtimeChannel;
  ready: Promise<void>;
}

interface CallContextValue {
  activeCallId: string | null;
  status: CallStatus;
  mode: CallMode;
  peer: CallPeer | null;
  minimized: boolean;
  statusText: string;
  startCall: (target: CallPeer, mode: CallMode) => Promise<void>;
  answerCall: (audioOnly?: boolean) => Promise<void>;
  declineCall: () => void;
  endCall: () => void;
  setMinimized: (minimized: boolean) => void;
}

const CallContext = createContext<CallContextValue | null>(null);

export function useCall() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCall must be used inside CallProvider");
  return ctx;
}

const RING_TIMEOUT_MS = 35_000;
const INVITE_HEARTBEAT_MS = 2_500;
const INCOMING_STALE_MS = 40_000;

function createEmptySession(): SessionRuntime {
  return {
    callId: null,
    status: "idle",
    role: null,
    mode: "audio",
    peer: null,
    callerId: null,
    callerName: "",
    wasConnected: false,
    connectedAt: null,
    pc: null,
    audioSender: null,
    videoSender: null,
    localAudioTrack: null,
    localVideoTrack: null,
    remoteAudioTrack: null,
    remoteVideoTrack: null,
    pendingCandidates: [],
    audioEnabled: true,
    videoEnabled: false,
    screenSharing: false,
    facingMode: "user",
    iceRestartCount: 0,
  };
}

function StreamVideo({
  stream,
  mirrored,
  contain,
  className,
}: {
  stream: MediaStream | null;
  mirrored?: boolean;
  contain?: boolean;
  className?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = true;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      void el.play().catch(() => {});
    }
  }, [stream]);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted
      className={cn(
        "h-full w-full bg-[#0f1115]",
        contain ? "object-contain" : "object-cover",
        mirrored && "-scale-x-100",
        className,
      )}
    />
  );
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, toast } = useApp();
  const userId = user?.id ?? null;
  const dialogTitleId = useId();

  const [mounted, setMounted] = useState(false);
  const [activeCallId, setActiveCallId] = useState<string | null>(null);
  const [status, setStatus] = useState<CallStatus>("idle");
  const [mode, setMode] = useState<CallMode>("audio");
  const [peer, setPeer] = useState<CallPeer | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [swappedFeeds, setSwappedFeeds] = useState(false);
  const [localMedia, setLocalMedia] = useState<MediaFlags>({
    audioEnabled: true,
    videoEnabled: false,
    screenSharing: false,
  });
  const [peerMedia, setPeerMedia] = useState<MediaFlags>({
    audioEnabled: true,
    videoEnabled: false,
    screenSharing: false,
  });
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [remoteVideoStream, setRemoteVideoStream] = useState<MediaStream | null>(null);
  const [remoteAudioStream, setRemoteAudioStream] = useState<MediaStream | null>(null);
  const [remoteAudioTrackState, setRemoteAudioTrackState] = useState<MediaStreamTrack | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [canScreenShare, setCanScreenShare] = useState(false);
  const [canFlipCamera, setCanFlipCamera] = useState(false);
  const [canOsPip, setCanOsPip] = useState(false);
  const [inOsPip, setInOsPip] = useState(false);
  const [facingModeUI, setFacingModeUI] = useState<"user" | "environment">("user");
  const [switchingCamera, setSwitchingCamera] = useState(false);

  const sessionRef = useRef<SessionRuntime>(createEmptySession());
  const loggedTerminalRef = useRef<Set<string>>(new Set());
  const outboundRef = useRef<OutboundHandle | null>(null);
  const remoteAudioElRef = useRef<HTMLAudioElement>(null);
  const osPipVideoRef = useRef<HTMLVideoElement>(null);
  const fallbackCanvasStreamRef = useRef<MediaStream | null>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dragAreaRef = useRef<HTMLDivElement>(null);
  const flippingRef = useRef(false);
  const pipDraggedRef = useRef(false);

  const ringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inviteIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const incomingStaleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hardFailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clockIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const connectedAtRef = useRef<number | null>(null);

  const refreshCameraCapabilities = useCallback(async () => {
    if (typeof navigator === "undefined") return;
    const hasDisplayMedia = Boolean(
      navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function",
    );
    const pipSupported =
      typeof document !== "undefined" &&
      Boolean(
        document.pictureInPictureEnabled &&
          typeof HTMLVideoElement !== "undefined" &&
          "requestPictureInPicture" in HTMLVideoElement.prototype,
      );
    const mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    let multiCam = coarse || mobileUA;
    try {
      const devices = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
      if (devices.filter((d) => d.kind === "videoinput").length > 1) {
        multiCam = true;
      }
    } catch {
      // Ignore device enumeration errors
    }
    setCanScreenShare(hasDisplayMedia);
    setCanFlipCamera(multiCam);
    setCanOsPip(pipSupported);
  }, []);

  useEffect(() => {
    const init = async () => {
      await refreshCameraCapabilities();
      setMounted(true);
    };
    void init();
  }, [refreshCameraCapabilities]);

  // Write Instagram-style call events (started / ended / missed) directly into the DM thread
  const writeCallLog = useCallback(
    async (
      peerId: string,
      payload: Omit<CallLogPayload, "v">,
      notifyMissedPush = false,
    ) => {
      const supabase = getSupabaseBrowser();
      if (!supabase || !userId || !peerId) return;
      if (payload.event !== "started") {
        if (loggedTerminalRef.current.has(payload.callId)) return;
        loggedTerminalRef.current.add(payload.callId);
      }
      try {
        const { data } = await supabase
          .from("messages")
          .insert({
            sender_id: userId,
            recipient_id: peerId,
            body: encodeCallLog(payload),
          })
          .select("id")
          .maybeSingle();
        if (notifyMissedPush && data?.id) {
          sendPushEvent("message", data.id);
        }
      } catch {
        // Never block call teardown if logging fails
      }
    },
    [userId],
  );

  // Attach persistent remote audio stream outside the modal so minimizing never interrupts audio
  useEffect(() => {
    const audioEl = remoteAudioElRef.current;
    if (!audioEl) return;
    if (audioEl.srcObject !== remoteAudioStream) {
      audioEl.srcObject = remoteAudioStream;
    }
    if (remoteAudioStream) {
      audioEl
        .play()
        .then(() => setAudioBlocked(false))
        .catch(() => setAudioBlocked(true));
    }
  }, [remoteAudioStream]);

  const unlockRemoteAudio = useCallback(() => {
    const audioEl = remoteAudioElRef.current;
    if (!audioEl) return;
    audioEl
      .play()
      .then(() => setAudioBlocked(false))
      .catch(() => {});
  }, []);

  // Sync native <dialog> top-layer state with expanded call stage
  const showExpandedDialog =
    (status === "outgoing" || status === "connecting" || status === "connected") && !minimized;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (showExpandedDialog) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          // Fallback if already open
        }
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [showExpandedDialog]);

  const clearTimers = useCallback(() => {
    if (ringTimerRef.current) {
      clearTimeout(ringTimerRef.current);
      ringTimerRef.current = null;
    }
    if (inviteIntervalRef.current) {
      clearInterval(inviteIntervalRef.current);
      inviteIntervalRef.current = null;
    }
    if (incomingStaleTimerRef.current) {
      clearTimeout(incomingStaleTimerRef.current);
      incomingStaleTimerRef.current = null;
    }
    if (disconnectTimerRef.current) {
      clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
    if (hardFailTimerRef.current) {
      clearTimeout(hardFailTimerRef.current);
      hardFailTimerRef.current = null;
    }
    if (clockIntervalRef.current) {
      clearInterval(clockIntervalRef.current);
      clockIntervalRef.current = null;
    }
    connectedAtRef.current = null;
  }, []);

  const releaseOutbound = useCallback((expectedPeerId?: string) => {
    const supabase = getSupabaseBrowser();
    const current = outboundRef.current;
    if (!current) return;
    if (expectedPeerId && current.peerId !== expectedPeerId) return;
    outboundRef.current = null;
    if (supabase) {
      void supabase.removeChannel(current.channel);
    }
  }, []);

  const sendSignal = useCallback(async (targetUserId: string, payload: CallSignal) => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !targetUserId) return;

    let handle = outboundRef.current;
    if (!handle || handle.peerId !== targetUserId) {
      if (handle) {
        void supabase.removeChannel(handle.channel);
      }
      const channel = supabase.channel(`call-signal:${targetUserId}`, {
        config: { broadcast: { ack: true, self: false } },
      });
      const ready = new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 2200);
        channel.subscribe((subStatus) => {
          if (subStatus === "SUBSCRIBED") {
            clearTimeout(timeout);
            resolve();
          } else if (
            subStatus === "CHANNEL_ERROR" ||
            subStatus === "TIMED_OUT" ||
            subStatus === "CLOSED"
          ) {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
      handle = { peerId: targetUserId, channel, ready };
      outboundRef.current = handle;
    }

    await handle.ready;
    try {
      await handle.channel.send({
        type: "broadcast",
        event: "signal",
        payload,
      });
    } catch {
      // Ignore transient broadcast failures
    }
  }, []);

  const cleanupCall = useCallback(
    (previousPeerId?: string) => {
      clearTimers();
      flippingRef.current = false;
      const s = sessionRef.current;

      if (s.localAudioTrack) {
        try {
          s.localAudioTrack.stop();
        } catch {}
      }
      if (s.localVideoTrack) {
        try {
          s.localVideoTrack.onended = null;
          s.localVideoTrack.stop();
        } catch {}
      }
      if (s.pc) {
        try {
          s.pc.ontrack = null;
          s.pc.onicecandidate = null;
          s.pc.onconnectionstatechange = null;
          s.pc.oniceconnectionstatechange = null;
          s.pc.close();
        } catch {}
      }

      if (
        typeof document !== "undefined" &&
        document.pictureInPictureElement &&
        document.pictureInPictureElement === osPipVideoRef.current
      ) {
        void document.exitPictureInPicture().catch(() => {});
      }
      if (fallbackCanvasStreamRef.current) {
        fallbackCanvasStreamRef.current.getTracks().forEach((t) => t.stop());
        fallbackCanvasStreamRef.current = null;
      }

      sessionRef.current = createEmptySession();

      setActiveCallId(null);
      setStatus("idle");
      setMode("audio");
      setPeer(null);
      setMinimized(false);
      setSwappedFeeds(false);
      setSwitchingCamera(false);
      setInOsPip(false);
      setLocalMedia({ audioEnabled: true, videoEnabled: false, screenSharing: false });
      setPeerMedia({ audioEnabled: true, videoEnabled: false, screenSharing: false });
      setLocalVideoStream(null);
      setRemoteVideoStream(null);
      setRemoteAudioStream(null);
      setRemoteAudioTrackState(null);
      setReconnecting(false);
      setAudioBlocked(false);
      setElapsedSeconds(0);
      setFacingModeUI("user");

      if (previousPeerId) {
        setTimeout(() => {
          if (sessionRef.current.callId === null) {
            releaseOutbound(previousPeerId);
          }
        }, 650);
      }
    },
    [clearTimers, releaseOutbound],
  );

  const broadcastLocalMediaState = useCallback(() => {
    const s = sessionRef.current;
    if (!userId || !s.callId || !s.peer) return;
    void sendSignal(s.peer.id, {
      type: "media-state",
      callId: s.callId,
      from: userId,
      to: s.peer.id,
      audioEnabled: s.audioEnabled,
      videoEnabled: s.videoEnabled,
      screenSharing: s.screenSharing,
    });
  }, [sendSignal, userId]);

  const startCallClock = useCallback(() => {
    if (connectedAtRef.current !== null) return;
    const now = Date.now();
    connectedAtRef.current = now;
    sessionRef.current.wasConnected = true;
    sessionRef.current.connectedAt = now;
    setElapsedSeconds(0);
    clockIntervalRef.current = setInterval(() => {
      if (connectedAtRef.current !== null) {
        setElapsedSeconds(Math.floor((Date.now() - connectedAtRef.current) / 1000));
      }
    }, 1000);
  }, []);

  const attemptIceRestart = useCallback(async () => {
    const s = sessionRef.current;
    if (
      !userId ||
      !s.pc ||
      !s.callId ||
      !s.peer ||
      s.role !== "caller" ||
      s.iceRestartCount >= 2
    ) {
      return;
    }
    s.iceRestartCount += 1;
    try {
      const offer = await s.pc.createOffer({ iceRestart: true });
      if (sessionRef.current.callId !== s.callId) return;
      await s.pc.setLocalDescription(offer);
      await sendSignal(s.peer.id, {
        type: "offer",
        callId: s.callId,
        from: userId,
        to: s.peer.id,
        sdp: s.pc.localDescription ?? offer,
        iceRestart: true,
      });
    } catch {
      // Recovery will fall back to hardFailTimer if ICE restart cannot negotiate
    }
  }, [sendSignal, userId]);

  const buildPeerConnection = useCallback(
    (callId: string, peerId: string): RTCPeerConnection => {
      const pc = new RTCPeerConnection({
        iceServers: getIceServers(),
        iceCandidatePoolSize: 4,
      });

      pc.onicecandidate = (event) => {
        if (!event.candidate || !userId) return;
        if (sessionRef.current.callId !== callId) return;
        void sendSignal(peerId, {
          type: "ice",
          callId,
          from: userId,
          to: peerId,
          candidate: event.candidate.toJSON(),
        });
      };

      pc.ontrack = (event) => {
        if (sessionRef.current.callId !== callId) return;
        const track = event.track;
        if (track.kind === "audio") {
          sessionRef.current.remoteAudioTrack = track;
          setRemoteAudioTrackState(track);
          setRemoteAudioStream(new MediaStream([track]));
          track.onunmute = () => {
            if (sessionRef.current.callId === callId) {
              setRemoteAudioStream(new MediaStream([track]));
            }
          };
        } else if (track.kind === "video") {
          sessionRef.current.remoteVideoTrack = track;
          setRemoteVideoStream(new MediaStream([track]));
          track.onunmute = () => {
            if (sessionRef.current.callId === callId) {
              setRemoteVideoStream(new MediaStream([track]));
            }
          };
        }
      };

      const handleStateEvaluation = () => {
        if (sessionRef.current.callId !== callId) return;
        const ice = pc.iceConnectionState;
        const conn = pc.connectionState;

        if (conn === "connected" || ice === "connected" || ice === "completed") {
          if (disconnectTimerRef.current) {
            clearTimeout(disconnectTimerRef.current);
            disconnectTimerRef.current = null;
          }
          if (hardFailTimerRef.current) {
            clearTimeout(hardFailTimerRef.current);
            hardFailTimerRef.current = null;
          }
          setReconnecting(false);
          if (sessionRef.current.status !== "connected") {
            sessionRef.current.status = "connected";
            setStatus("connected");
            startCallClock();
            broadcastLocalMediaState();
          }
          return;
        }

        if (ice === "disconnected") {
          setReconnecting(true);
          if (!disconnectTimerRef.current) {
            disconnectTimerRef.current = setTimeout(() => {
              disconnectTimerRef.current = null;
              if (
                sessionRef.current.callId === callId &&
                pc.iceConnectionState === "disconnected"
              ) {
                void attemptIceRestart();
              }
            }, 4000);
          }
          return;
        }

        if (ice === "failed" || conn === "failed") {
          setReconnecting(true);
          void attemptIceRestart();
          if (!hardFailTimerRef.current) {
            hardFailTimerRef.current = setTimeout(() => {
              hardFailTimerRef.current = null;
              const cur = sessionRef.current;
              if (cur.callId === callId) {
                const targetId = cur.peer?.id;
                if (userId && targetId) {
                  if (cur.role === "caller") {
                    if (cur.wasConnected) {
                      const durationSec = cur.connectedAt
                        ? Math.max(1, Math.round((Date.now() - cur.connectedAt) / 1000))
                        : 1;
                      void writeCallLog(targetId, {
                        callId,
                        event: "ended",
                        mode: cur.mode,
                        callerId: cur.callerId ?? userId,
                        callerName: cur.callerName,
                        durationSec,
                      });
                    } else {
                      void writeCallLog(targetId, {
                        callId,
                        event: "missed",
                        mode: cur.mode,
                        callerId: cur.callerId ?? userId,
                        callerName: cur.callerName,
                      });
                    }
                  }
                  void sendSignal(targetId, {
                    type: "hangup",
                    callId,
                    from: userId,
                    to: targetId,
                    logged: cur.role === "caller",
                  });
                }
                cleanupCall(targetId);
                toast("Call disconnected due to network drop.", "error");
              }
            }, 16_000);
          }
        }
      };

      pc.oniceconnectionstatechange = handleStateEvaluation;
      pc.onconnectionstatechange = handleStateEvaluation;

      return pc;
    },
    [
      attemptIceRestart,
      broadcastLocalMediaState,
      cleanupCall,
      sendSignal,
      startCallClock,
      toast,
      userId,
      writeCallLog,
    ],
  );

  const acquireLocalMedia = useCallback(
    async (
      wantsVideo: boolean,
      preferredFacing: "user" | "environment" = "user",
    ): Promise<{
      audioTrack: MediaStreamTrack;
      videoTrack: MediaStreamTrack | null;
    } | null> => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        toast("Your browser does not support voice or video calls.", "error");
        return null;
      }

      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: wantsVideo
            ? {
                facingMode: preferredFacing,
                width: { ideal: 1280 },
                height: { ideal: 720 },
              }
            : false,
        });
        if (wantsVideo) {
          void refreshCameraCapabilities();
        }
        return {
          audioTrack: stream.getAudioTracks()[0],
          videoTrack: stream.getVideoTracks()[0] ?? null,
        };
      } catch (err) {
        const errName = err instanceof DOMException ? err.name : "";
        if (wantsVideo && (errName === "NotFoundError" || errName === "OverconstrainedError")) {
          try {
            const audioOnly = await navigator.mediaDevices.getUserMedia({
              audio: audioConstraints,
              video: false,
            });
            toast("No camera detected — joining with voice only.", "info");
            return {
              audioTrack: audioOnly.getAudioTracks()[0],
              videoTrack: null,
            };
          } catch (innerErr) {
            toast(describeMediaError(innerErr, false), "error");
            return null;
          }
        }
        toast(describeMediaError(err, wantsVideo), "error");
        return null;
      }
    },
    [refreshCameraCapabilities, toast],
  );

  const startCall = useCallback(
    async (target: CallPeer, requestedMode: CallMode) => {
      if (!userId || !profile) {
        toast("Sign in to start a call.", "info");
        return;
      }
      if (target.id === userId) return;

      const current = sessionRef.current;
      if (current.status !== "idle") {
        if (current.peer?.id === target.id) {
          setMinimized(false);
          return;
        }
        toast("Finish your current call before starting a new one.", "info");
        return;
      }

      const media = await acquireLocalMedia(requestedMode === "video", "user");
      if (!media) return;

      const callId = crypto.randomUUID();
      const hasVideo = Boolean(media.videoTrack);
      const effectiveMode: CallMode = hasVideo ? "video" : "audio";

      sessionRef.current = {
        ...createEmptySession(),
        callId,
        status: "outgoing",
        role: "caller",
        mode: effectiveMode,
        peer: target,
        callerId: userId,
        callerName: profile.ghost_name,
        localAudioTrack: media.audioTrack,
        localVideoTrack: media.videoTrack,
        audioEnabled: true,
        videoEnabled: hasVideo,
        screenSharing: false,
        facingMode: "user",
      };

      setActiveCallId(callId);
      setPeer(target);
      setMode(effectiveMode);
      setStatus("outgoing");
      setMinimized(false);
      setSwappedFeeds(false);
      setLocalMedia({ audioEnabled: true, videoEnabled: hasVideo, screenSharing: false });
      setPeerMedia({
        audioEnabled: true,
        videoEnabled: effectiveMode === "video",
        screenSharing: false,
      });
      setLocalVideoStream(media.videoTrack ? new MediaStream([media.videoTrack]) : null);

      // Insert "<caller> started a call" log immediately into the chat timeline
      void writeCallLog(target.id, {
        callId,
        event: "started",
        mode: effectiveMode,
        callerId: userId,
        callerName: profile.ghost_name,
      });

      const invitePayload: CallSignal = {
        type: "invite",
        callId,
        from: userId,
        to: target.id,
        mode: effectiveMode,
        caller: {
          id: userId,
          ghost_name: profile.ghost_name,
          avatar_url: profile.avatar_url,
        },
      };

      sendCallPushEvent(target.id, effectiveMode);
      await sendSignal(target.id, invitePayload);

      inviteIntervalRef.current = setInterval(() => {
        if (
          sessionRef.current.callId === callId &&
          sessionRef.current.status === "outgoing"
        ) {
          void sendSignal(target.id, invitePayload);
        }
      }, INVITE_HEARTBEAT_MS);

      ringTimerRef.current = setTimeout(() => {
        const cur = sessionRef.current;
        if (cur.callId === callId && cur.status === "outgoing") {
          void writeCallLog(
            target.id,
            {
              callId,
              event: "missed",
              mode: cur.mode,
              callerId: userId,
              callerName: profile.ghost_name,
            },
            true,
          );
          void sendSignal(target.id, {
            type: "cancel",
            callId,
            from: userId,
            to: target.id,
            logged: true,
          });
          cleanupCall(target.id);
          toast(`${target.ghost_name} didn't answer.`, "info");
        }
      }, RING_TIMEOUT_MS);
    },
    [acquireLocalMedia, cleanupCall, profile, sendSignal, toast, userId, writeCallLog],
  );

  const answerCall = useCallback(
    async (audioOnly = false) => {
      const s = sessionRef.current;
      if (!userId || s.status !== "incoming" || !s.callId || !s.peer) return;

      if (incomingStaleTimerRef.current) {
        clearTimeout(incomingStaleTimerRef.current);
        incomingStaleTimerRef.current = null;
      }

      const wantsVideo = s.mode === "video" && !audioOnly;
      const media = await acquireLocalMedia(wantsVideo, "user");
      if (!media) return;

      if (sessionRef.current.callId !== s.callId || sessionRef.current.status !== "incoming") {
        media.audioTrack.stop();
        media.videoTrack?.stop();
        return;
      }

      const callId = s.callId;
      const target = s.peer;
      const hasVideo = Boolean(media.videoTrack);
      const pc = buildPeerConnection(callId, target.id);

      s.status = "connecting";
      s.pc = pc;
      s.localAudioTrack = media.audioTrack;
      s.localVideoTrack = media.videoTrack;
      s.audioEnabled = true;
      s.videoEnabled = hasVideo;
      s.screenSharing = false;

      setStatus("connecting");
      setMinimized(false);
      setLocalMedia({ audioEnabled: true, videoEnabled: hasVideo, screenSharing: false });
      setLocalVideoStream(media.videoTrack ? new MediaStream([media.videoTrack]) : null);

      unlockRemoteAudio();

      await sendSignal(target.id, {
        type: "accept",
        callId,
        from: userId,
        to: target.id,
        audioEnabled: true,
        videoEnabled: hasVideo,
      });
    },
    [acquireLocalMedia, buildPeerConnection, sendSignal, unlockRemoteAudio, userId],
  );

  const declineCall = useCallback(() => {
    const s = sessionRef.current;
    if (!userId || s.status !== "incoming" || !s.callId || !s.peer) return;
    const targetId = s.peer.id;
    const callId = s.callId;
    void writeCallLog(targetId, {
      callId,
      event: "missed",
      mode: s.mode,
      callerId: s.callerId ?? targetId,
      callerName: s.callerName || s.peer.ghost_name,
    });
    void sendSignal(targetId, {
      type: "decline",
      callId,
      from: userId,
      to: targetId,
      logged: true,
    });
    cleanupCall(targetId);
  }, [cleanupCall, sendSignal, userId, writeCallLog]);

  const endCall = useCallback(() => {
    const s = sessionRef.current;
    if (!userId || s.status === "idle" || !s.callId || !s.peer) return;
    const targetId = s.peer.id;
    const callId = s.callId;

    if (s.wasConnected) {
      const durationSec = s.connectedAt
        ? Math.max(1, Math.round((Date.now() - s.connectedAt) / 1000))
        : 1;
      void writeCallLog(targetId, {
        callId,
        event: "ended",
        mode: s.mode,
        callerId: s.callerId ?? userId,
        callerName: s.callerName || s.peer.ghost_name,
        durationSec,
      });
    } else {
      void writeCallLog(
        targetId,
        {
          callId,
          event: "missed",
          mode: s.mode,
          callerId: s.callerId ?? userId,
          callerName: s.callerName || s.peer.ghost_name,
        },
        s.status === "outgoing",
      );
    }

    const signalType =
      s.status === "outgoing" ? "cancel" : s.status === "incoming" ? "decline" : "hangup";
    void sendSignal(targetId, {
      type: signalType,
      callId,
      from: userId,
      to: targetId,
      logged: true,
    });
    cleanupCall(targetId);
  }, [cleanupCall, sendSignal, userId, writeCallLog]);

  const toggleMute = useCallback(() => {
    const s = sessionRef.current;
    if (s.status === "idle" || !s.localAudioTrack) return;
    const next = !s.audioEnabled;
    s.audioEnabled = next;
    s.localAudioTrack.enabled = next;
    setLocalMedia((prev) => ({ ...prev, audioEnabled: next }));
    broadcastLocalMediaState();
  }, [broadcastLocalMediaState]);

  const toggleCamera = useCallback(async () => {
    const s = sessionRef.current;
    if (s.status === "idle") return;

    if (s.videoEnabled && !s.screenSharing) {
      s.videoEnabled = false;
      if (s.videoSender) {
        await s.videoSender.replaceTrack(null).catch(() => {});
      }
      if (s.localVideoTrack) {
        s.localVideoTrack.onended = null;
        s.localVideoTrack.stop();
        s.localVideoTrack = null;
      }
      setLocalVideoStream(null);
      setLocalMedia((prev) => ({ ...prev, videoEnabled: false, screenSharing: false }));
      broadcastLocalMediaState();
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: s.facingMode,
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      const nextTrack = stream.getVideoTracks()[0];
      if (!nextTrack) return;

      if (sessionRef.current.callId !== s.callId || sessionRef.current.status === "idle") {
        nextTrack.stop();
        return;
      }

      const prevTrack = s.localVideoTrack;
      if (s.videoSender) {
        await s.videoSender.replaceTrack(nextTrack);
      }
      if (prevTrack) {
        prevTrack.onended = null;
        prevTrack.stop();
      }

      s.localVideoTrack = nextTrack;
      s.videoEnabled = true;
      s.screenSharing = false;
      s.mode = "video";

      void refreshCameraCapabilities();
      setMode("video");
      setLocalVideoStream(new MediaStream([nextTrack]));
      setLocalMedia((prev) => ({ ...prev, videoEnabled: true, screenSharing: false }));
      broadcastLocalMediaState();
    } catch (err) {
      toast(describeMediaError(err, true), "error");
    }
  }, [broadcastLocalMediaState, refreshCameraCapabilities, toast]);

  const flipCamera = useCallback(async () => {
    const s = sessionRef.current;
    if (
      flippingRef.current ||
      s.status === "idle" ||
      !s.videoEnabled ||
      s.screenSharing ||
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return;
    }

    flippingRef.current = true;
    setSwitchingCamera(true);

    const activeId = s.callId;
    const prevTrack = s.localVideoTrack;
    const prevFacing = s.facingMode;
    const prevDeviceId = prevTrack?.getSettings?.().deviceId;
    const nextFacing: "user" | "environment" =
      prevFacing === "user" ? "environment" : "user";

    try {
      const devices = (await navigator.mediaDevices.enumerateDevices?.()) ?? [];
      const videoInputs = devices.filter((d) => d.kind === "videoinput" && d.deviceId);

      // Mobile camera HALs lock the active lens; detach & stop BEFORE opening the opposite lens
      if (s.videoSender) {
        await s.videoSender.replaceTrack(null).catch(() => {});
      }
      if (prevTrack) {
        prevTrack.onended = null;
        prevTrack.stop();
      }

      let stream: MediaStream | null = null;

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { exact: nextFacing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch {
        stream = null;
      }

      if (!stream && videoInputs.length > 1) {
        const candidates = prevDeviceId
          ? videoInputs.filter((d) => d.deviceId !== prevDeviceId)
          : videoInputs;
        const labelPattern =
          nextFacing === "environment"
            ? /back|rear|environment|world/i
            : /front|user|selfie|facetime/i;
        const preferred =
          candidates.find((d) => labelPattern.test(d.label)) ?? candidates[0];

        if (preferred) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                deviceId: { exact: preferred.deviceId },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
              audio: false,
            });
          } catch {
            stream = null;
          }
        }
      }

      if (!stream) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: nextFacing,
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          stream = null;
        }
      }

      let resolvedFacing: "user" | "environment" = nextFacing;
      if (!stream) {
        resolvedFacing = prevFacing;
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: prevFacing,
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        toast("No second camera available on this device.", "info");
      }

      const nextTrack = stream.getVideoTracks()[0];
      if (!nextTrack) throw new Error("No video track returned");

      if (sessionRef.current.callId !== activeId || sessionRef.current.status === "idle") {
        nextTrack.stop();
        return;
      }

      const reportedFacing = nextTrack.getSettings?.().facingMode;
      if (reportedFacing === "environment" || reportedFacing === "user") {
        resolvedFacing = reportedFacing;
      }

      if (s.videoSender) {
        await s.videoSender.replaceTrack(nextTrack);
      }

      s.localVideoTrack = nextTrack;
      s.facingMode = resolvedFacing;
      setFacingModeUI(resolvedFacing);
      setLocalVideoStream(new MediaStream([nextTrack]));
    } catch {
      toast("Could not switch camera.", "error");
    } finally {
      flippingRef.current = false;
      setSwitchingCamera(false);
    }
  }, [toast]);

  const toggleScreenShare = useCallback(async () => {
    const s = sessionRef.current;
    if (s.status !== "connected" && s.status !== "connecting") return;

    if (s.screenSharing) {
      s.screenSharing = false;
      s.videoEnabled = false;
      if (s.videoSender) {
        await s.videoSender.replaceTrack(null).catch(() => {});
      }
      if (s.localVideoTrack) {
        s.localVideoTrack.onended = null;
        s.localVideoTrack.stop();
        s.localVideoTrack = null;
      }
      setLocalVideoStream(null);
      setLocalMedia((prev) => ({ ...prev, videoEnabled: false, screenSharing: false }));
      broadcastLocalMediaState();
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) return;
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) return;

      if (sessionRef.current.callId !== s.callId || sessionRef.current.status === "idle") {
        screenTrack.stop();
        return;
      }

      const prevTrack = s.localVideoTrack;
      if (s.videoSender) {
        await s.videoSender.replaceTrack(screenTrack);
      }
      if (prevTrack) {
        prevTrack.onended = null;
        prevTrack.stop();
      }

      screenTrack.onended = () => {
        const cur = sessionRef.current;
        if (cur.callId === s.callId && cur.localVideoTrack === screenTrack) {
          cur.localVideoTrack = null;
          cur.screenSharing = false;
          cur.videoEnabled = false;
          void cur.videoSender?.replaceTrack(null).catch(() => {});
          setLocalVideoStream(null);
          setLocalMedia((prev) => ({ ...prev, videoEnabled: false, screenSharing: false }));
          broadcastLocalMediaState();
        }
      };

      s.localVideoTrack = screenTrack;
      s.videoEnabled = true;
      s.screenSharing = true;
      s.mode = "video";

      setMode("video");
      setLocalVideoStream(new MediaStream([screenTrack]));
      setLocalMedia((prev) => ({ ...prev, videoEnabled: true, screenSharing: true }));
      broadcastLocalMediaState();
    } catch {
      // User dismissed browser screen-picker
    }
  }, [broadcastLocalMediaState]);

  // Persistent personal signaling inbox channel
  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !userId) return;

    const handleIncomingSignal = async (signal: CallSignal) => {
      if (!signal || signal.to !== userId || signal.from === userId) return;
      const s = sessionRef.current;

      switch (signal.type) {
        case "invite": {
          if (s.callId === signal.callId) return;

          if (s.status !== "idle") {
            await sendSignal(signal.from, {
              type: "busy",
              callId: signal.callId,
              from: userId,
              to: signal.from,
            });
            return;
          }

          sessionRef.current = {
            ...createEmptySession(),
            callId: signal.callId,
            status: "incoming",
            role: "callee",
            mode: signal.mode,
            peer: signal.caller,
            callerId: signal.caller.id,
            callerName: signal.caller.ghost_name,
          };

          setActiveCallId(signal.callId);
          setPeer(signal.caller);
          setMode(signal.mode);
          setStatus("incoming");
          setPeerMedia({
            audioEnabled: true,
            videoEnabled: signal.mode === "video",
            screenSharing: false,
          });

          if (typeof navigator !== "undefined" && "vibrate" in navigator) {
            navigator.vibrate?.([180, 100, 180]);
          }

          if (incomingStaleTimerRef.current) clearTimeout(incomingStaleTimerRef.current);
          incomingStaleTimerRef.current = setTimeout(() => {
            if (
              sessionRef.current.callId === signal.callId &&
              sessionRef.current.status === "incoming"
            ) {
              cleanupCall(signal.from);
            }
          }, INCOMING_STALE_MS);
          return;
        }

        case "busy": {
          if (s.callId !== signal.callId) return;
          const peerName = s.peer?.ghost_name ?? "Ghost";
          void writeCallLog(signal.from, {
            callId: signal.callId,
            event: "missed",
            mode: s.mode,
            callerId: s.callerId ?? userId,
            callerName: s.callerName,
          });
          cleanupCall(signal.from);
          toast(`${peerName} is on another call.`, "info");
          return;
        }

        case "cancel": {
          if (s.callId !== signal.callId) return;
          const peerName = s.peer?.ghost_name ?? "Ghost";
          if (!signal.logged) {
            void writeCallLog(signal.from, {
              callId: signal.callId,
              event: "missed",
              mode: s.mode,
              callerId: s.callerId ?? signal.from,
              callerName: s.callerName || peerName,
            });
          }
          cleanupCall(signal.from);
          toast(`Missed call from ${peerName}.`, "info");
          return;
        }

        case "decline": {
          if (s.callId !== signal.callId) return;
          if (!signal.logged) {
            void writeCallLog(signal.from, {
              callId: signal.callId,
              event: "missed",
              mode: s.mode,
              callerId: s.callerId ?? userId,
              callerName: s.callerName,
            });
          }
          cleanupCall(signal.from);
          toast("Call declined.", "info");
          return;
        }

        case "accept": {
          if (s.callId !== signal.callId || s.role !== "caller" || !s.peer) return;
          if (inviteIntervalRef.current) {
            clearInterval(inviteIntervalRef.current);
            inviteIntervalRef.current = null;
          }
          if (ringTimerRef.current) {
            clearTimeout(ringTimerRef.current);
            ringTimerRef.current = null;
          }

          setPeerMedia({
            audioEnabled: signal.audioEnabled,
            videoEnabled: signal.videoEnabled,
            screenSharing: false,
          });

          const pc = buildPeerConnection(signal.callId, s.peer.id);
          s.pc = pc;
          s.status = "connecting";
          setStatus("connecting");

          const outboundStream = new MediaStream();
          if (s.localAudioTrack) outboundStream.addTrack(s.localAudioTrack);
          if (s.localVideoTrack) outboundStream.addTrack(s.localVideoTrack);

          const audioTx = pc.addTransceiver(s.localAudioTrack ?? "audio", {
            direction: "sendrecv",
            streams: [outboundStream],
          });
          const videoTx = pc.addTransceiver(s.localVideoTrack ?? "video", {
            direction: "sendrecv",
            streams: [outboundStream],
          });
          s.audioSender = audioTx.sender;
          s.videoSender = videoTx.sender;

          try {
            const offer = await pc.createOffer();
            if (sessionRef.current.callId !== signal.callId) return;
            await pc.setLocalDescription(offer);
            await sendSignal(s.peer.id, {
              type: "offer",
              callId: signal.callId,
              from: userId,
              to: s.peer.id,
              sdp: pc.localDescription ?? offer,
            });
          } catch {
            cleanupCall(s.peer.id);
            toast("Could not establish connection.", "error");
          }
          return;
        }

        case "offer": {
          if (s.callId !== signal.callId || !s.pc || !s.peer) return;
          try {
            await s.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
            if (sessionRef.current.callId !== signal.callId) return;

            const transceivers = s.pc.getTransceivers();
            const audioTx = transceivers.find((t) => t.receiver.track?.kind === "audio");
            const videoTx = transceivers.find((t) => t.receiver.track?.kind === "video");

            if (audioTx) {
              audioTx.direction = "sendrecv";
              s.audioSender = audioTx.sender;
              if (s.localAudioTrack && audioTx.sender.track !== s.localAudioTrack) {
                await audioTx.sender.replaceTrack(s.localAudioTrack);
              }
            }
            if (videoTx) {
              videoTx.direction = "sendrecv";
              s.videoSender = videoTx.sender;
              const desiredVideo = s.videoEnabled ? s.localVideoTrack : null;
              if (videoTx.sender.track !== desiredVideo) {
                await videoTx.sender.replaceTrack(desiredVideo);
              }
            }

            const queued = s.pendingCandidates.splice(0);
            for (const cand of queued) {
              await s.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }

            const answer = await s.pc.createAnswer();
            if (sessionRef.current.callId !== signal.callId) return;
            await s.pc.setLocalDescription(answer);

            await sendSignal(s.peer.id, {
              type: "answer",
              callId: signal.callId,
              from: userId,
              to: s.peer.id,
              sdp: s.pc.localDescription ?? answer,
            });
            broadcastLocalMediaState();
          } catch {
            if (!signal.iceRestart) {
              cleanupCall(s.peer.id);
              toast("Could not negotiate call.", "error");
            }
          }
          return;
        }

        case "answer": {
          if (s.callId !== signal.callId || !s.pc) return;
          try {
            await s.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
            const queued = s.pendingCandidates.splice(0);
            for (const cand of queued) {
              await s.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }
          } catch {
            // Ignore duplicate or stale answer
          }
          return;
        }

        case "ice": {
          if (s.callId !== signal.callId) return;
          if (s.pc && s.pc.remoteDescription) {
            await s.pc.addIceCandidate(new RTCIceCandidate(signal.candidate)).catch(() => {});
          } else {
            s.pendingCandidates.push(signal.candidate);
          }
          return;
        }

        case "media-state": {
          if (s.callId !== signal.callId) return;
          setPeerMedia({
            audioEnabled: signal.audioEnabled,
            videoEnabled: signal.videoEnabled,
            screenSharing: signal.screenSharing,
          });
          if (signal.videoEnabled) {
            s.mode = "video";
            setMode("video");
          }
          return;
        }

        case "hangup": {
          if (s.callId !== signal.callId) return;
          if (!signal.logged) {
            if (s.wasConnected) {
              const durationSec = s.connectedAt
                ? Math.max(1, Math.round((Date.now() - s.connectedAt) / 1000))
                : 1;
              void writeCallLog(signal.from, {
                callId: signal.callId,
                event: "ended",
                mode: s.mode,
                callerId: s.callerId ?? signal.from,
                callerName: s.callerName || s.peer?.ghost_name || "Ghost",
                durationSec,
              });
            } else {
              void writeCallLog(signal.from, {
                callId: signal.callId,
                event: "missed",
                mode: s.mode,
                callerId: s.callerId ?? signal.from,
                callerName: s.callerName || s.peer?.ghost_name || "Ghost",
              });
            }
          }
          cleanupCall(signal.from);
          toast("Call ended.", "info");
          return;
        }
      }
    };

    const inboxChannel = supabase
      .channel(`call-signal:${userId}`, {
        config: { broadcast: { self: false } },
      })
      .on("broadcast", { event: "signal" }, ({ payload }) => {
        void handleIncomingSignal(payload as CallSignal);
      })
      .subscribe();

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (sessionRef.current.status === "connected") {
        e.preventDefault();
        e.returnValue = "";
      }
    };

    const handlePageHide = () => {
      const s = sessionRef.current;
      if (s.callId && s.peer && s.status !== "idle") {
        const signalType =
          s.status === "outgoing" ? "cancel" : s.status === "incoming" ? "decline" : "hangup";
        void sendSignal(s.peer.id, {
          type: signalType,
          callId: s.callId,
          from: userId,
          to: s.peer.id,
          logged: false,
        });
        s.localAudioTrack?.stop();
        s.localVideoTrack?.stop();
        s.pc?.close();
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handlePageHide);
      void supabase.removeChannel(inboxChannel);
    };
  }, [
    broadcastLocalMediaState,
    buildPeerConnection,
    cleanupCall,
    sendSignal,
    toast,
    userId,
    writeCallLog,
  ]);

  useEffect(() => {
    if (!userId && sessionRef.current.status !== "idle") {
      cleanupCall();
    }
  }, [cleanupCall, userId]);

  const remoteLevel = useAudioLevel(
    remoteAudioTrackState,
    status === "connected" && peerMedia.audioEnabled && !peerMedia.videoEnabled,
  );

  const hasRemoteVideo =
    status === "connected" && peerMedia.videoEnabled && Boolean(remoteVideoStream);
  const hasLocalVideo = localMedia.videoEnabled && Boolean(localVideoStream);
  const localMirrored = !localMedia.screenSharing && facingModeUI === "user";

  const showSwapMode = swappedFeeds && hasRemoteVideo && hasLocalVideo;
  const primaryStream = showSwapMode ? localVideoStream : remoteVideoStream;
  const primaryIsVideo = showSwapMode
    ? hasLocalVideo
    : hasRemoteVideo || (status === "outgoing" && hasLocalVideo);
  const primaryStreamActual =
    status === "outgoing" && hasLocalVideo ? localVideoStream : primaryStream;
  const primaryMirrored =
    status === "outgoing"
      ? localMirrored
      : showSwapMode
        ? localMirrored
        : false;
  const primaryContain =
    status === "outgoing"
      ? localMedia.screenSharing
      : showSwapMode
        ? localMedia.screenSharing
        : peerMedia.screenSharing;

  const pipVisible =
    status !== "outgoing" &&
    ((showSwapMode && hasRemoteVideo) || (!showSwapMode && hasLocalVideo));
  const pipStream = showSwapMode ? remoteVideoStream : localVideoStream;
  const pipMirrored = showSwapMode ? false : localMirrored;

  const miniHasVideo = hasRemoteVideo || hasLocalVideo;
  const miniMainStream = hasRemoteVideo ? remoteVideoStream : localVideoStream;
  const miniMainMirrored = hasRemoteVideo ? false : localMirrored;
  const miniMainContain = hasRemoteVideo ? peerMedia.screenSharing : localMedia.screenSharing;

  const statusText =
    status === "outgoing"
      ? "Calling…"
      : status === "connecting"
        ? "Connecting…"
        : reconnecting
          ? "Reconnecting…"
          : formatCallDuration(elapsedSeconds);

  const isCallLive = status === "outgoing" || status === "connecting" || status === "connected";

  // Keep OS-level Picture-in-Picture video element supplied with either active video or a 1fps canvas card
  useEffect(() => {
    const pipEl = osPipVideoRef.current;
    if (!pipEl) return;

    const onEnter = () => setInOsPip(true);
    const onLeave = () => setInOsPip(false);
    pipEl.addEventListener("enterpictureinpicture", onEnter);
    pipEl.addEventListener("leavepictureinpicture", onLeave);
    return () => {
      pipEl.removeEventListener("enterpictureinpicture", onEnter);
      pipEl.removeEventListener("leavepictureinpicture", onLeave);
    };
  }, []);

  useEffect(() => {
    const pipEl = osPipVideoRef.current;
    if (!pipEl || !isCallLive || !peer) return;

    if (miniHasVideo && miniMainStream) {
      if (fallbackCanvasStreamRef.current) {
        fallbackCanvasStreamRef.current.getTracks().forEach((t) => t.stop());
        fallbackCanvasStreamRef.current = null;
      }
      if (pipEl.srcObject !== miniMainStream) {
        pipEl.srcObject = miniMainStream;
      }
      void pipEl.play().catch(() => {});
      return;
    }

    // Voice-only / cameras-off fallback: lightweight 240x320 canvas stream so OS PiP still floats over other apps
    if (!fallbackCanvasRef.current && typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = 240;
      c.height = 320;
      fallbackCanvasRef.current = c;
    }
    const canvas = fallbackCanvasRef.current;
    if (!canvas || typeof canvas.captureStream !== "function") return;

    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#0f1115";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Subtle avatar ring
      ctx.strokeStyle = "#2c3240";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(120, 122, 42, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = "#1e222b";
      ctx.beginPath();
      ctx.arc(120, 122, 38, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#e8eaf0";
      ctx.textAlign = "center";
      ctx.font = "600 26px system-ui, -apple-system, sans-serif";
      ctx.fillText((peer.ghost_name[0] || "G").toUpperCase(), 120, 131);

      ctx.font = "600 16px system-ui, -apple-system, sans-serif";
      ctx.fillText(peer.ghost_name.slice(0, 18), 120, 200);

      ctx.fillStyle = "#9ca3af";
      ctx.font = "500 14px ui-monospace, SFMono-Regular, monospace";
      ctx.fillText(statusText, 120, 228);
    }

    if (!fallbackCanvasStreamRef.current) {
      fallbackCanvasStreamRef.current = canvas.captureStream(1);
    }
    if (pipEl.srcObject !== fallbackCanvasStreamRef.current) {
      pipEl.srcObject = fallbackCanvasStreamRef.current;
    }
    void pipEl.play().catch(() => {});
  }, [isCallLive, miniHasVideo, miniMainStream, peer, statusText]);

  const toggleOsPip = useCallback(async () => {
    if (typeof document === "undefined") return;
    const pipEl = osPipVideoRef.current;
    if (!pipEl) return;

    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        return;
      }
      if (pipEl.readyState === 0) {
        await new Promise<void>((resolve) => {
          const done = () => {
            pipEl.removeEventListener("loadedmetadata", done);
            resolve();
          };
          pipEl.addEventListener("loadedmetadata", done);
          setTimeout(done, 700);
        });
      }
      await pipEl.play().catch(() => {});
      await pipEl.requestPictureInPicture();
    } catch {
      toast("Picture-in-Picture is not available right now.", "info");
    }
  }, [toast]);

  // Register MediaSession metadata + Chrome Automatic Picture-in-Picture when switching tabs/apps
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!isCallLive || !peer) {
      navigator.mediaSession.metadata = null;
      return;
    }

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: peer.ghost_name,
        artist: mode === "video" ? "GhostPost video call" : "GhostPost voice call",
        artwork: [{ src: peer.avatar_url || "/icon-192.png" }],
      });
    } catch {}

    const safeSetHandler = (action: string, handler: (() => void) | null) => {
      try {
        navigator.mediaSession.setActionHandler(action as MediaSessionAction, handler);
      } catch {}
    };

    safeSetHandler("hangup", () => endCall());
    safeSetHandler("enterpictureinpicture", () => {
      if (!document.pictureInPictureElement) {
        void toggleOsPip();
      }
    });

    return () => {
      safeSetHandler("hangup", null);
      safeSetHandler("enterpictureinpicture", null);
    };
  }, [endCall, isCallLive, mode, peer, toggleOsPip]);

  const isMinimizedVisible = minimized && Boolean(peer) && isCallLive;

  const floatingOverlays = (
    <>
      {/* Incoming Call Floating Card (non-blocking across all routes) */}
      <AnimatePresence>
        {status === "incoming" && peer && (
          <motion.div
            role="alert"
            initial={{ opacity: 0, y: -20, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.97 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            style={{
              paddingTop: "max(0.75rem, env(safe-area-inset-top, 0px))",
            }}
            className="pointer-events-none fixed inset-x-0 top-0 z-[80] flex justify-center px-3 sm:px-4"
          >
            <div className="pointer-events-auto flex w-full max-w-md items-center justify-between gap-3 rounded-2xl border border-neutral-700/90 bg-neutral-950/95 p-3.5 shadow-[0_20px_50px_rgba(0,0,0,0.75)] backdrop-blur-md">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar
                  src={peer.avatar_url}
                  alt={peer.ghost_name}
                  size="md"
                  className="h-11 w-11 shrink-0 ring-1 ring-neutral-700"
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-white">{peer.ghost_name}</p>
                  <p className="truncate text-xs text-neutral-400">
                    {mode === "video" ? "Incoming video call" : "Incoming voice call"}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={declineCall}
                  aria-label={`Decline call from ${peer.ghost_name}`}
                  className="flex h-11 w-11 items-center justify-center rounded-full bg-rose-600 text-white transition hover:bg-rose-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
                >
                  <PhoneOff className="h-4 w-4" />
                </button>
                {mode === "video" && (
                  <button
                    type="button"
                    onClick={() => void answerCall(true)}
                    title="Answer with voice only"
                    aria-label={`Answer ${peer.ghost_name} with voice only`}
                    className="flex h-11 w-11 items-center justify-center rounded-full border border-neutral-700 bg-neutral-900 text-neutral-200 transition hover:bg-neutral-800 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
                  >
                    <Phone className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void answerCall(false)}
                  aria-label={`Answer ${mode === "video" ? "video" : "voice"} call from ${peer.ghost_name}`}
                  className="flex h-11 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-semibold text-black transition hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
                >
                  {mode === "video" ? (
                    <Video className="h-4 w-4" />
                  ) : (
                    <Phone className="h-4 w-4" />
                  )}
                  <span>Answer</span>
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Instagram / WhatsApp-style Draggable Floating PiP Window (persists across Feed, Explore, Profile, DMs) */}
      <div
        ref={dragAreaRef}
        className="pointer-events-none fixed inset-3 bottom-16 md:bottom-4 z-[75]"
      >
        <AnimatePresence>
          {isMinimizedVisible && peer && (
            <motion.aside
              drag
              dragConstraints={dragAreaRef}
              dragElastic={0.08}
              dragMomentum={false}
              onDragStart={() => {
                pipDraggedRef.current = true;
              }}
              onDragEnd={() => {
                setTimeout(() => {
                  pipDraggedRef.current = false;
                }, 80);
              }}
              onClick={() => {
                if (!pipDraggedRef.current) {
                  setMinimized(false);
                }
              }}
              aria-label={`Minimized call with ${peer.ghost_name}`}
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
              style={{
                top: "max(3.25rem, env(safe-area-inset-top, 0px))",
              }}
              className={cn(
                "pointer-events-auto absolute right-0 overflow-hidden rounded-2xl border border-white/15 bg-[#161920] shadow-[0_22px_55px_rgba(0,0,0,0.88)] select-none cursor-grab active:cursor-grabbing",
                miniHasVideo
                  ? "w-36 h-52 sm:w-44 sm:h-64"
                  : "w-32 h-44 sm:w-36 sm:h-48",
              )}
            >
              {miniHasVideo && miniMainStream ? (
                <>
                  <StreamVideo
                    stream={miniMainStream}
                    mirrored={miniMainMirrored}
                    contain={miniMainContain}
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/70 to-transparent"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/75 to-transparent"
                  />
                  {hasRemoteVideo && hasLocalVideo && localVideoStream && (
                    <div className="pointer-events-none absolute bottom-2 right-2 h-16 w-11 overflow-hidden rounded-lg border border-white/20 bg-black shadow-lg">
                      <StreamVideo stream={localVideoStream} mirrored={localMirrored} />
                    </div>
                  )}
                </>
              ) : (
                <div
                  className="flex h-full w-full flex-col items-center justify-center gap-2.5 px-3"
                  style={{
                    background:
                      "radial-gradient(circle at 50% 42%, rgba(44, 50, 64, 0.45) 0%, rgba(22, 25, 32, 0.98) 75%)",
                  }}
                >
                  <div className="relative flex items-center justify-center">
                    <span
                      aria-hidden="true"
                      style={{
                        transform: `scale(${1 + remoteLevel * 0.25})`,
                        opacity: status === "connected" ? 0.18 + remoteLevel * 0.55 : 0.1,
                      }}
                      className="pointer-events-none absolute h-16 w-16 rounded-full border border-neutral-300/60 transition-[transform,opacity] duration-75"
                    />
                    <Avatar
                      src={peer.avatar_url}
                      alt={peer.ghost_name}
                      size="md"
                      className="relative z-10 h-14 w-14 border-neutral-700 shadow-lg"
                    />
                  </div>
                </div>
              )}

              {/* Top-right controls: OS Pop-out (over other apps) + Expand */}
              <div className="absolute right-2 top-2 z-20 flex items-center gap-1.5">
                {canOsPip && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleOsPip();
                    }}
                    title="Float over other apps"
                    aria-label={inOsPip ? "Exit floating window" : "Float call over other apps"}
                    className={cn(
                      "flex h-8 w-8 items-center justify-center rounded-full backdrop-blur-md transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer",
                      inOsPip
                        ? "bg-white text-black"
                        : "bg-black/55 text-white hover:bg-black/80",
                    )}
                  >
                    <PictureInPicture2 className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setMinimized(false);
                  }}
                  aria-label="Expand call"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-md transition hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Bottom-left clean call timestamp only */}
              <div className="pointer-events-none absolute bottom-2 left-2.5 z-20 flex items-center gap-1">
                <span
                  className={cn(
                    "text-[11px] font-medium text-white/95 drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]",
                    status === "connected" && !reconnecting && "font-mono tabular-nums",
                  )}
                >
                  {statusText}
                </span>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
    </>
  );

  return (
    <CallContext.Provider
      value={{
        activeCallId,
        status,
        mode,
        peer,
        minimized,
        statusText,
        startCall,
        answerCall,
        declineCall,
        endCall,
        setMinimized,
      }}
    >
      {children}

      {/* Persistent audio sink outside <dialog> so minimizing or switching routes never drops voice */}
      <audio ref={remoteAudioElRef} autoPlay playsInline className="hidden" />

      {/* Persistent off-layout video sink for OS-level Picture-in-Picture across other apps */}
      <video
        ref={osPipVideoRef}
        muted
        playsInline
        {...({ autoPictureInPicture: true } as Record<string, unknown>)}
        className="pointer-events-none fixed -left-[9999px] top-0 h-px w-px opacity-0"
      />

      {mounted && typeof document !== "undefined"
        ? createPortal(floatingOverlays, document.body)
        : null}

      {/* Full-Screen Darkroom Call Stage (native top-layer <dialog>) */}
      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        onCancel={(e) => {
          e.preventDefault();
          setMinimized(true);
        }}
        onClose={() => {
          if (sessionRef.current.status !== "idle") {
            setMinimized(true);
          }
        }}
        className="m-0 h-dvh w-screen max-h-none max-w-none overflow-hidden border-0 bg-[#0f1115] p-0 text-[#e8eaf0]"
      >
        {peer && showExpandedDialog && (
          <div className="relative flex h-full w-full flex-col justify-between overflow-hidden select-none">
            <h1 id={dialogTitleId} className="sr-only">
              Call with {peer.ghost_name}
            </h1>

            {/* Primary Media Stage */}
            <div className="absolute inset-0 flex items-center justify-center bg-[#0f1115]">
              {primaryIsVideo && primaryStreamActual ? (
                <>
                  <StreamVideo
                    stream={primaryStreamActual}
                    mirrored={primaryMirrored}
                    contain={primaryContain}
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-[#0f1115]/80 via-[#0f1115]/30 to-transparent"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-36 bg-gradient-to-t from-[#0f1115]/85 via-[#0f1115]/35 to-transparent"
                  />
                </>
              ) : (
                <div
                  className="relative flex h-full w-full flex-col items-center justify-center px-6"
                  style={{
                    background:
                      "radial-gradient(circle at 50% 44%, rgba(44, 50, 64, 0.34) 0%, rgba(15, 17, 21, 0.98) 70%)",
                  }}
                >
                  <div className="relative flex items-center justify-center">
                    <span
                      aria-hidden="true"
                      style={{
                        transform: `scale(${1 + remoteLevel * 0.36})`,
                        opacity: status === "connected" ? 0.12 + remoteLevel * 0.45 : 0.08,
                      }}
                      className="pointer-events-none absolute h-40 w-40 sm:h-48 sm:w-48 rounded-full border border-neutral-500 transition-[transform,opacity] duration-100 ease-out"
                    />
                    <span
                      aria-hidden="true"
                      style={{
                        transform: `scale(${1 + remoteLevel * 0.2})`,
                        opacity: status === "connected" ? 0.2 + remoteLevel * 0.65 : 0.14,
                      }}
                      className="pointer-events-none absolute h-32 w-32 sm:h-36 sm:w-36 rounded-full border border-neutral-300/70 transition-[transform,opacity] duration-75 ease-out"
                    />

                    <Avatar
                      src={peer.avatar_url}
                      alt={peer.ghost_name}
                      size="lg"
                      className="relative z-10 h-28 w-28 sm:h-32 sm:w-32 border-neutral-700 shadow-2xl"
                    />
                  </div>

                  <p className="mt-6 text-xl sm:text-2xl font-semibold tracking-tight text-white">
                    {peer.ghost_name}
                  </p>
                  <p
                    className={cn(
                      "mt-1.5 text-sm",
                      reconnecting
                        ? "text-amber-300"
                        : status === "connected"
                          ? "font-mono tabular-nums text-neutral-300"
                          : "text-neutral-400",
                    )}
                  >
                    {statusText}
                  </p>

                  {status === "connected" && !peerMedia.audioEnabled && (
                    <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-neutral-800 bg-neutral-950/85 px-3 py-1 text-xs text-neutral-400">
                      <MicOff className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                      <span>{peer.ghost_name} muted their microphone</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Top Chrome Bar — Minimize (+ OS Pop-out) on left, timestamp-only pill in center, Switch Camera on right */}
            <header
              style={{
                paddingTop: "max(0.875rem, env(safe-area-inset-top, 0px))",
              }}
              className="relative z-20 flex items-center justify-between gap-3 px-4 sm:px-6"
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMinimized(true)}
                  aria-label="Minimize call"
                  className="flex h-11 items-center gap-2 rounded-xl border border-neutral-800/90 bg-neutral-950/80 px-3.5 text-xs font-medium text-neutral-200 backdrop-blur-md transition hover:border-neutral-700 hover:bg-neutral-900 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
                >
                  <Minimize2 className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Minimize</span>
                </button>
                {canOsPip && (
                  <button
                    type="button"
                    onClick={() => void toggleOsPip()}
                    title="Float over other apps"
                    aria-label={inOsPip ? "Exit floating window" : "Float call over other apps"}
                    aria-pressed={inOsPip}
                    className={cn(
                      "flex h-11 w-11 items-center justify-center rounded-xl border backdrop-blur-md transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer",
                      inOsPip
                        ? "border-white bg-white text-black"
                        : "border-neutral-800/90 bg-neutral-950/80 text-neutral-200 hover:border-neutral-700 hover:bg-neutral-900 hover:text-white",
                    )}
                  >
                    <PictureInPicture2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Center: Call timestamp only */}
              <div className="flex items-center gap-1.5 rounded-full border border-neutral-800/80 bg-neutral-950/80 px-3.5 py-1.5 backdrop-blur-md">
                <span
                  className={cn(
                    "text-xs sm:text-sm font-medium text-neutral-100",
                    status === "connected" && !reconnecting && "font-mono tabular-nums",
                    reconnecting && "text-amber-300",
                  )}
                >
                  {statusText}
                </span>
                {status === "connected" && primaryIsVideo && !peerMedia.audioEnabled && (
                  <MicOff
                    className="h-3.5 w-3.5 text-amber-400 shrink-0"
                    aria-label={`${peer.ghost_name} is muted`}
                  />
                )}
              </div>

              {/* Right slot: Flip camera when video is active */}
              <div className="flex min-w-11 justify-end">
                {canFlipCamera && localMedia.videoEnabled && !localMedia.screenSharing && (
                  <button
                    type="button"
                    disabled={switchingCamera}
                    onClick={() => void flipCamera()}
                    aria-label="Switch camera"
                    className="flex h-11 w-11 items-center justify-center rounded-xl border border-neutral-800/90 bg-neutral-950/80 text-neutral-200 backdrop-blur-md transition hover:border-neutral-700 hover:bg-neutral-900 hover:text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
                  >
                    <SwitchCamera
                      className={cn("h-4 w-4 transition-transform", switchingCamera && "rotate-180")}
                    />
                  </button>
                )}
              </div>
            </header>

            {audioBlocked && remoteAudioStream && (
              <div className="relative z-20 flex justify-center px-4">
                <button
                  type="button"
                  onClick={unlockRemoteAudio}
                  className="flex items-center gap-2 rounded-full bg-amber-400 px-4 py-2 text-xs font-semibold text-neutral-950 shadow-xl cursor-pointer"
                >
                  <Volume2 className="h-4 w-4" />
                  <span>Tap to enable call audio</span>
                </button>
              </div>
            )}

            {/* Self-View / Swapped PiP Corner Tile + Bottom Control Dock */}
            <div
              style={{
                paddingBottom: "max(1.25rem, env(safe-area-inset-bottom, 0px))",
              }}
              className="relative z-20 flex flex-col items-center gap-4 px-4 sm:px-6"
            >
              {pipVisible && pipStream && (
                <div className="self-end">
                  <button
                    type="button"
                    onClick={() => {
                      if (hasRemoteVideo && hasLocalVideo) {
                        setSwappedFeeds((prev) => !prev);
                      }
                    }}
                    aria-label={
                      hasRemoteVideo && hasLocalVideo
                        ? "Swap main and picture-in-picture video"
                        : "Your camera preview"
                    }
                    className={cn(
                      "group relative overflow-hidden rounded-2xl border border-neutral-700/90 bg-neutral-950 shadow-[0_14px_38px_rgba(0,0,0,0.75)] transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
                      "w-28 aspect-[3/4] sm:w-44 sm:aspect-video",
                      hasRemoteVideo && hasLocalVideo ? "cursor-pointer hover:border-neutral-500" : "cursor-default",
                    )}
                  >
                    <StreamVideo stream={pipStream} mirrored={pipMirrored} />
                    {localMedia.screenSharing && !showSwapMode && (
                      <span className="absolute bottom-1.5 left-1.5 rounded-md bg-black/80 px-1.5 py-0.5 text-[10px] font-medium text-neutral-200">
                        Screen
                      </span>
                    )}
                  </button>
                </div>
              )}

              {/* Tactile Control Dock */}
              <div
                role="toolbar"
                aria-label="Call controls"
                className="flex flex-wrap items-center justify-center gap-2.5 sm:gap-3 rounded-2xl border border-neutral-800/95 bg-neutral-950/90 p-2 sm:p-2.5 shadow-[0_20px_50px_rgba(0,0,0,0.8)] backdrop-blur-md"
              >
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-pressed={!localMedia.audioEnabled}
                  aria-label={localMedia.audioEnabled ? "Mute microphone" : "Unmute microphone"}
                  className={cn(
                    "flex h-12 w-12 items-center justify-center rounded-xl transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
                    localMedia.audioEnabled
                      ? "bg-neutral-900 text-neutral-100 hover:bg-neutral-800 border border-neutral-800"
                      : "bg-white text-black hover:bg-neutral-200",
                  )}
                >
                  {localMedia.audioEnabled ? (
                    <Mic className="h-5 w-5" />
                  ) : (
                    <MicOff className="h-5 w-5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => void toggleCamera()}
                  aria-pressed={localMedia.videoEnabled && !localMedia.screenSharing}
                  aria-label={
                    localMedia.videoEnabled && !localMedia.screenSharing
                      ? "Turn off camera"
                      : "Turn on camera"
                  }
                  className={cn(
                    "flex h-12 w-12 items-center justify-center rounded-xl transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
                    localMedia.videoEnabled && !localMedia.screenSharing
                      ? "bg-neutral-900 text-neutral-100 hover:bg-neutral-800 border border-neutral-800"
                      : "bg-neutral-900/60 text-neutral-400 hover:bg-neutral-800 hover:text-white border border-neutral-800/70",
                  )}
                >
                  {localMedia.videoEnabled && !localMedia.screenSharing ? (
                    <Video className="h-5 w-5" />
                  ) : (
                    <VideoOff className="h-5 w-5" />
                  )}
                </button>

                {canScreenShare && (status === "connected" || status === "connecting") && (
                  <button
                    type="button"
                    onClick={() => void toggleScreenShare()}
                    aria-pressed={localMedia.screenSharing}
                    aria-label={
                      localMedia.screenSharing ? "Stop sharing screen" : "Share screen"
                    }
                    className={cn(
                      "hidden sm:flex h-12 w-12 items-center justify-center rounded-xl transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
                      localMedia.screenSharing
                        ? "bg-white text-black hover:bg-neutral-200"
                        : "bg-neutral-900/60 text-neutral-300 hover:bg-neutral-800 hover:text-white border border-neutral-800/70",
                    )}
                  >
                    <MonitorUp className="h-5 w-5" />
                  </button>
                )}

                {reconnecting && (
                  <span
                    role="status"
                    aria-label="Reconnecting call"
                    className="flex h-12 items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 text-xs font-medium text-amber-300"
                  >
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span className="hidden sm:inline">Reconnecting</span>
                  </span>
                )}

                <button
                  type="button"
                  onClick={endCall}
                  aria-label="End call"
                  className="flex h-12 items-center gap-2 rounded-xl bg-rose-600 px-5 text-sm font-semibold text-white transition hover:bg-rose-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
                >
                  <PhoneOff className="h-4 w-4" />
                  <span>End</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </dialog>
    </CallContext.Provider>
  );
}
