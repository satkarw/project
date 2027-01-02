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
  RefreshCw,
  SwitchCamera,
  Video,
  VideoOff,
  Volume2,
} from "lucide-react";
import { useApp } from "./AppProvider";
import { Avatar } from "./Avatar";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { sendCallPushEvent } from "@/lib/push";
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
  | { type: "cancel"; callId: string; from: string; to: string }
  | { type: "decline"; callId: string; from: string; to: string }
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
  | { type: "hangup"; callId: string; from: string; to: string };

interface SessionRuntime {
  callId: string | null;
  status: CallStatus;
  role: "caller" | "callee" | null;
  mode: CallMode;
  peer: CallPeer | null;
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
  status: CallStatus;
  mode: CallMode;
  peer: CallPeer | null;
  minimized: boolean;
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
  const dialogTitleId = useId();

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
  const [localAudioTrackState, setLocalAudioTrackState] = useState<MediaStreamTrack | null>(null);
  const [remoteAudioTrackState, setRemoteAudioTrackState] = useState<MediaStreamTrack | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [canScreenShare, setCanScreenShare] = useState(false);
  const [canFlipCamera, setCanFlipCamera] = useState(false);
  const [facingModeUI, setFacingModeUI] = useState<"user" | "environment">("user");

  const sessionRef = useRef<SessionRuntime>(createEmptySession());
  const outboundRef = useRef<OutboundHandle | null>(null);
  const remoteAudioElRef = useRef<HTMLAudioElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const ringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inviteIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const incomingStaleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hardFailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clockIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const connectedAtRef = useRef<number | null>(null);

  // Detect screen share & camera flip capabilities asynchronously after hydration
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices) return;
    const hasDisplayMedia = typeof navigator.mediaDevices.getDisplayMedia === "function";
    const coarse = window.matchMedia("(pointer: coarse)").matches;

    const detect = async () => {
      let multiCam = coarse;
      try {
        const devices = (await navigator.mediaDevices.enumerateDevices?.()) ?? [];
        if (devices.filter((d) => d.kind === "videoinput").length > 1) {
          multiCam = true;
        }
      } catch {
        // Ignore device enumeration errors
      }
      setCanScreenShare(hasDisplayMedia);
      setCanFlipCamera(multiCam);
    };

    void detect();
  }, []);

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

      sessionRef.current = createEmptySession();

      setStatus("idle");
      setMode("audio");
      setPeer(null);
      setMinimized(false);
      setSwappedFeeds(false);
      setLocalMedia({ audioEnabled: true, videoEnabled: false, screenSharing: false });
      setPeerMedia({ audioEnabled: true, videoEnabled: false, screenSharing: false });
      setLocalVideoStream(null);
      setRemoteVideoStream(null);
      setRemoteAudioStream(null);
      setLocalAudioTrackState(null);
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
    if (!user || !s.callId || !s.peer) return;
    void sendSignal(s.peer.id, {
      type: "media-state",
      callId: s.callId,
      from: user.id,
      to: s.peer.id,
      audioEnabled: s.audioEnabled,
      videoEnabled: s.videoEnabled,
      screenSharing: s.screenSharing,
    });
  }, [sendSignal, user]);

  const startCallClock = useCallback(() => {
    if (connectedAtRef.current !== null) return;
    connectedAtRef.current = Date.now();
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
      !user ||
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
        from: user.id,
        to: s.peer.id,
        sdp: s.pc.localDescription ?? offer,
        iceRestart: true,
      });
    } catch {
      // Recovery will fall back to hardFailTimer if ICE restart cannot negotiate
    }
  }, [sendSignal, user]);

  const buildPeerConnection = useCallback(
    (callId: string, peerId: string): RTCPeerConnection => {
      const pc = new RTCPeerConnection({
        iceServers: getIceServers(),
        iceCandidatePoolSize: 4,
      });

      pc.onicecandidate = (event) => {
        if (!event.candidate || !user) return;
        if (sessionRef.current.callId !== callId) return;
        void sendSignal(peerId, {
          type: "ice",
          callId,
          from: user.id,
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
              if (sessionRef.current.callId === callId) {
                const targetId = sessionRef.current.peer?.id;
                if (user && targetId) {
                  void sendSignal(targetId, {
                    type: "hangup",
                    callId,
                    from: user.id,
                    to: targetId,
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
      user,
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
        return {
          audioTrack: stream.getAudioTracks()[0],
          videoTrack: stream.getVideoTracks()[0] ?? null,
        };
      } catch (err) {
        // Graceful fallback: if user starts/answers a video call on a device without a camera, fall back to voice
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
    [toast],
  );

  const startCall = useCallback(
    async (target: CallPeer, requestedMode: CallMode) => {
      if (!user || !profile) {
        toast("Sign in to start a call.", "info");
        return;
      }
      if (target.id === user.id) return;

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
        localAudioTrack: media.audioTrack,
        localVideoTrack: media.videoTrack,
        audioEnabled: true,
        videoEnabled: hasVideo,
        screenSharing: false,
        facingMode: "user",
      };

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
      setLocalAudioTrackState(media.audioTrack);
      setLocalVideoStream(media.videoTrack ? new MediaStream([media.videoTrack]) : null);

      const invitePayload: CallSignal = {
        type: "invite",
        callId,
        from: user.id,
        to: target.id,
        mode: effectiveMode,
        caller: {
          id: user.id,
          ghost_name: profile.ghost_name,
          avatar_url: profile.avatar_url,
        },
      };

      // Trigger Web Push alert for backgrounded / mobile PWA recipient
      sendCallPushEvent(target.id, effectiveMode);
      await sendSignal(target.id, invitePayload);

      // Repeat invite while ringing so a recipient waking from push catches it immediately
      inviteIntervalRef.current = setInterval(() => {
        if (
          sessionRef.current.callId === callId &&
          sessionRef.current.status === "outgoing"
        ) {
          void sendSignal(target.id, invitePayload);
        }
      }, INVITE_HEARTBEAT_MS);

      ringTimerRef.current = setTimeout(() => {
        if (
          sessionRef.current.callId === callId &&
          sessionRef.current.status === "outgoing"
        ) {
          void sendSignal(target.id, {
            type: "cancel",
            callId,
            from: user.id,
            to: target.id,
          });
          cleanupCall(target.id);
          toast(`${target.ghost_name} didn't answer.`, "info");
        }
      }, RING_TIMEOUT_MS);
    },
    [acquireLocalMedia, cleanupCall, profile, sendSignal, toast, user],
  );

  const answerCall = useCallback(
    async (audioOnly = false) => {
      const s = sessionRef.current;
      if (!user || s.status !== "incoming" || !s.callId || !s.peer) return;

      if (incomingStaleTimerRef.current) {
        clearTimeout(incomingStaleTimerRef.current);
        incomingStaleTimerRef.current = null;
      }

      const wantsVideo = s.mode === "video" && !audioOnly;
      const media = await acquireLocalMedia(wantsVideo, "user");
      if (!media) return;

      // Verify caller didn't cancel while permission prompt was open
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
      setLocalAudioTrackState(media.audioTrack);
      setLocalVideoStream(media.videoTrack ? new MediaStream([media.videoTrack]) : null);

      // Unlock remote audio element right inside the user click gesture
      unlockRemoteAudio();

      await sendSignal(target.id, {
        type: "accept",
        callId,
        from: user.id,
        to: target.id,
        audioEnabled: true,
        videoEnabled: hasVideo,
      });
    },
    [acquireLocalMedia, buildPeerConnection, sendSignal, unlockRemoteAudio, user],
  );

  const declineCall = useCallback(() => {
    const s = sessionRef.current;
    if (!user || s.status !== "incoming" || !s.callId || !s.peer) return;
    const targetId = s.peer.id;
    const callId = s.callId;
    void sendSignal(targetId, {
      type: "decline",
      callId,
      from: user.id,
      to: targetId,
    });
    cleanupCall(targetId);
  }, [cleanupCall, sendSignal, user]);

  const endCall = useCallback(() => {
    const s = sessionRef.current;
    if (!user || s.status === "idle" || !s.callId || !s.peer) return;
    const targetId = s.peer.id;
    const callId = s.callId;
    const signalType = s.status === "outgoing" ? "cancel" : s.status === "incoming" ? "decline" : "hangup";
    void sendSignal(targetId, {
      type: signalType,
      callId,
      from: user.id,
      to: targetId,
    });
    cleanupCall(targetId);
  }, [cleanupCall, sendSignal, user]);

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

    // Turning off active camera (or stopping screen share via camera button)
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

    // Turning camera ON (either from audio-only state or replacing screen share)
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

      // Verify call didn't end while camera initialized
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

      setMode("video");
      setLocalVideoStream(new MediaStream([nextTrack]));
      setLocalMedia((prev) => ({ ...prev, videoEnabled: true, screenSharing: false }));
      broadcastLocalMediaState();
    } catch (err) {
      toast(describeMediaError(err, true), "error");
    }
  }, [broadcastLocalMediaState, toast]);

  const flipCamera = useCallback(async () => {
    const s = sessionRef.current;
    if (s.status === "idle" || !s.videoEnabled || s.screenSharing) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;

    const nextFacing: "user" | "environment" =
      s.facingMode === "user" ? "environment" : "user";

    try {
      // Check if multiple desktop videoinput devices exist when facingMode doesn't switch
      const devices = (await navigator.mediaDevices.enumerateDevices?.()) ?? [];
      const videoInputs = devices.filter((d) => d.kind === "videoinput" && d.deviceId);
      const currentDeviceId = s.localVideoTrack?.getSettings?.().deviceId;
      let videoConstraints: MediaTrackConstraints = {
        facingMode: { ideal: nextFacing },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      };

      if (
        videoInputs.length > 1 &&
        currentDeviceId &&
        !window.matchMedia("(pointer: coarse)").matches
      ) {
        const idx = videoInputs.findIndex((d) => d.deviceId === currentDeviceId);
        const nextDevice = videoInputs[(idx + 1) % videoInputs.length];
        if (nextDevice) {
          videoConstraints = {
            deviceId: { exact: nextDevice.deviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          };
        }
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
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
        prevTrack.stop();
      }

      s.localVideoTrack = nextTrack;
      s.facingMode = nextFacing;
      setFacingModeUI(nextFacing);
      setLocalVideoStream(new MediaStream([nextTrack]));
    } catch {
      toast("Could not switch camera.", "error");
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
      // User dismissed browser screen-picker; no error toast needed
    }
  }, [broadcastLocalMediaState]);

  // Persistent personal signaling inbox channel
  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !user) return;

    const handleIncomingSignal = async (signal: CallSignal) => {
      if (!signal || signal.to !== user.id || signal.from === user.id) return;
      const s = sessionRef.current;

      switch (signal.type) {
        case "invite": {
          // Ignore duplicate invite heartbeats for the same active incoming call
          if (s.callId === signal.callId) return;

          if (s.status !== "idle") {
            await sendSignal(signal.from, {
              type: "busy",
              callId: signal.callId,
              from: user.id,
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
          };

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
          cleanupCall(signal.from);
          toast(`${peerName} is on another call.`, "info");
          return;
        }

        case "cancel": {
          if (s.callId !== signal.callId) return;
          const peerName = s.peer?.ghost_name ?? "Ghost";
          cleanupCall(signal.from);
          toast(`Missed call from ${peerName}.`, "info");
          return;
        }

        case "decline": {
          if (s.callId !== signal.callId) return;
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
              from: user.id,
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
              from: user.id,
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
            setMode("video");
          }
          return;
        }

        case "hangup": {
          if (s.callId !== signal.callId) return;
          cleanupCall(signal.from);
          toast("Call ended.", "info");
          return;
        }
      }
    };

    const inboxChannel = supabase
      .channel(`call-signal:${user.id}`, {
        config: { broadcast: { self: false } },
      })
      .on("broadcast", { event: "signal" }, ({ payload }) => {
        void handleIncomingSignal(payload as CallSignal);
      })
      .subscribe();

    const handlePageHide = () => {
      const s = sessionRef.current;
      if (s.callId && s.peer && s.status !== "idle") {
        const signalType =
          s.status === "outgoing" ? "cancel" : s.status === "incoming" ? "decline" : "hangup";
        void sendSignal(s.peer.id, {
          type: signalType,
          callId: s.callId,
          from: user.id,
          to: s.peer.id,
        });
        s.localAudioTrack?.stop();
        s.localVideoTrack?.stop();
        s.pc?.close();
      }
    };

    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      void supabase.removeChannel(inboxChannel);
    };
  }, [
    broadcastLocalMediaState,
    buildPeerConnection,
    cleanupCall,
    sendSignal,
    toast,
    user,
  ]);

  // Clean up active call if user signs out
  useEffect(() => {
    if (!user && sessionRef.current.status !== "idle") {
      cleanupCall();
    }
  }, [cleanupCall, user]);

  const remoteLevel = useAudioLevel(
    remoteAudioTrackState,
    status === "connected" && peerMedia.audioEnabled && !peerMedia.videoEnabled,
  );
  const localLevel = useAudioLevel(
    localAudioTrackState,
    status === "connected" && localMedia.audioEnabled && !localMedia.videoEnabled,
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

  const statusText =
    status === "outgoing"
      ? "Calling…"
      : status === "connecting"
        ? "Connecting…"
        : reconnecting
          ? "Reconnecting…"
          : formatCallDuration(elapsedSeconds);

  return (
    <CallContext.Provider
      value={{
        status,
        mode,
        peer,
        minimized,
        startCall,
        answerCall,
        declineCall,
        endCall,
        setMinimized,
      }}
    >
      {children}

      {/* Persistent audio sink outside <dialog> so minimizing/expanding never drops voice */}
      <audio ref={remoteAudioElRef} autoPlay playsInline className="hidden" />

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
            className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center px-3 sm:px-4"
          >
            <div className="pointer-events-auto flex w-full max-w-md items-center justify-between gap-3 rounded-2xl border border-neutral-700/90 bg-neutral-950/95 p-3.5 shadow-[0_20px_50px_rgba(0,0,0,0.75)] backdrop-blur-md">
              <div className="flex min-w-0 items-center gap-3">
                <div className="relative shrink-0">
                  <Avatar
                    src={peer.avatar_url}
                    alt={peer.ghost_name}
                    size="md"
                    className="h-11 w-11 ring-1 ring-neutral-700"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-neutral-950 ring-2 ring-neutral-950"
                  >
                    {mode === "video" ? (
                      <Video className="h-2.5 w-2.5" strokeWidth={2.75} />
                    ) : (
                      <Phone className="h-2.5 w-2.5" strokeWidth={2.75} />
                    )}
                  </span>
                </div>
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
                  className="flex h-11 items-center gap-1.5 rounded-full bg-emerald-500 px-4 text-xs font-semibold text-neutral-950 transition hover:bg-emerald-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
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

      {/* Minimized Floating Mini-Player (lets user browse or DM while staying on the call) */}
      <AnimatePresence>
        {minimized &&
          peer &&
          (status === "outgoing" || status === "connecting" || status === "connected") && (
            <motion.aside
              aria-label={`Active call with ${peer.ghost_name}`}
              initial={{ opacity: 0, y: 16, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.95 }}
              transition={{ duration: 0.18 }}
              className="fixed bottom-20 right-3 md:bottom-5 md:right-5 z-40 flex items-center gap-3 rounded-2xl border border-neutral-700/90 bg-neutral-950/95 p-2.5 shadow-[0_18px_48px_rgba(0,0,0,0.8)] backdrop-blur-md max-w-[calc(100vw-1.5rem)]"
            >
              <button
                type="button"
                onClick={() => setMinimized(false)}
                aria-label="Return to full call screen"
                className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                {hasRemoteVideo ? (
                  <StreamVideo
                    stream={remoteVideoStream}
                    contain={peerMedia.screenSharing}
                  />
                ) : (
                  <Avatar src={peer.avatar_url} alt={peer.ghost_name} size="sm" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setMinimized(false)}
                className="min-w-0 pr-1 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white rounded-lg"
              >
                <p className="truncate text-xs font-semibold text-white max-w-32">
                  {peer.ghost_name}
                </p>
                <p
                  className={cn(
                    "text-[11px] text-neutral-400",
                    status === "connected" && !reconnecting && "font-mono tabular-nums text-emerald-400",
                  )}
                >
                  {statusText}
                </p>
              </button>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-pressed={!localMedia.audioEnabled}
                  aria-label={localMedia.audioEnabled ? "Mute microphone" : "Unmute microphone"}
                  className={cn(
                    "flex h-10 w-10 items-center justify-center rounded-xl transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
                    localMedia.audioEnabled
                      ? "border border-neutral-800 bg-neutral-900 text-neutral-200 hover:bg-neutral-800"
                      : "bg-white text-black",
                  )}
                >
                  {localMedia.audioEnabled ? (
                    <Mic className="h-4 w-4" />
                  ) : (
                    <MicOff className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setMinimized(false)}
                  aria-label="Expand call"
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-neutral-800 bg-neutral-900 text-neutral-200 hover:bg-neutral-800 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <Maximize2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={endCall}
                  aria-label="End call"
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <PhoneOff className="h-4 w-4" />
                </button>
              </div>
            </motion.aside>
          )}
      </AnimatePresence>

      {/* Full-Screen Darkroom Call Stage (native top-layer <dialog>) */}
      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        onCancel={(e) => {
          // Pressing Esc minimizes the call instead of hanging up accidentally
          e.preventDefault();
          setMinimized(true);
        }}
        className="m-0 h-dvh w-screen max-h-none max-w-none overflow-hidden border-0 bg-[#0f1115] p-0 text-[#e8eaf0]"
      >
        {peer && showExpandedDialog && (
          <div className="relative flex h-full w-full flex-col justify-between overflow-hidden select-none">
            {/* Primary Media Stage */}
            <div className="absolute inset-0 flex items-center justify-center bg-[#0f1115]">
              {primaryIsVideo && primaryStreamActual ? (
                <>
                  <StreamVideo
                    stream={primaryStreamActual}
                    mirrored={primaryMirrored}
                    contain={primaryContain}
                  />
                  {/* Subtle top and bottom scrims so header and dock stay legible over bright video */}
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
                /* Obsidian Voice / Camera-Off Stage with live speech-reactive halo */
                <div
                  className="relative flex h-full w-full flex-col items-center justify-center px-6"
                  style={{
                    background:
                      "radial-gradient(circle at 50% 44%, rgba(44, 50, 64, 0.34) 0%, rgba(15, 17, 21, 0.98) 70%)",
                  }}
                >
                  <div className="relative flex items-center justify-center">
                    {/* Outer subtle speech-amplitude ring */}
                    <span
                      aria-hidden="true"
                      style={{
                        transform: `scale(${1 + remoteLevel * 0.36})`,
                        opacity: status === "connected" ? 0.12 + remoteLevel * 0.45 : 0.08,
                      }}
                      className="pointer-events-none absolute h-40 w-40 sm:h-48 sm:w-48 rounded-full border border-neutral-500 transition-[transform,opacity] duration-100 ease-out"
                    />
                    {/* Inner tactile speech-amplitude ring */}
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

            {/* Top Chrome Bar */}
            <header
              style={{
                paddingTop: "max(0.875rem, env(safe-area-inset-top, 0px))",
              }}
              className="relative z-20 flex items-center justify-between gap-3 px-4 sm:px-6"
            >
              <button
                type="button"
                onClick={() => setMinimized(true)}
                aria-label="Minimize call to corner"
                className="flex h-11 items-center gap-2 rounded-xl border border-neutral-800/90 bg-neutral-950/80 px-3.5 text-xs font-medium text-neutral-200 backdrop-blur-md transition hover:border-neutral-700 hover:bg-neutral-900 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
              >
                <Minimize2 className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Minimize</span>
              </button>

              {/* Header Identity Pill (always rendered as dialog's accessible <h1>, visually compact) */}
              <div className="flex items-center gap-2.5 rounded-full border border-neutral-800/80 bg-neutral-950/80 px-3.5 py-1.5 backdrop-blur-md">
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-2 w-2 rounded-full",
                    reconnecting
                      ? "bg-amber-400 animate-pulse"
                      : status === "connected"
                        ? "bg-emerald-400"
                        : "bg-neutral-400 animate-pulse",
                  )}
                />
                <h1 id={dialogTitleId} className="text-xs sm:text-sm font-medium text-white truncate max-w-40 sm:max-w-64">
                  {peer.ghost_name}
                </h1>
                {primaryIsVideo && (
                  <span
                    className={cn(
                      "text-xs text-neutral-300",
                      status === "connected" && !reconnecting && "font-mono tabular-nums",
                    )}
                  >
                    {statusText}
                  </span>
                )}
                {status === "connected" && primaryIsVideo && !peerMedia.audioEnabled && (
                  <MicOff
                    className="h-3.5 w-3.5 text-amber-400 shrink-0"
                    aria-label={`${peer.ghost_name} is muted`}
                  />
                )}
              </div>

              {/* Right slot: Flip camera when mobile/multi-cam video is active, or spacer for balanced centering */}
              <div className="flex min-w-11 justify-end">
                {canFlipCamera && localMedia.videoEnabled && !localMedia.screenSharing && (
                  <button
                    type="button"
                    onClick={() => void flipCamera()}
                    aria-label="Switch camera"
                    className="flex h-11 w-11 items-center justify-center rounded-xl border border-neutral-800/90 bg-neutral-950/80 text-neutral-200 backdrop-blur-md transition hover:border-neutral-700 hover:bg-neutral-900 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
                  >
                    <SwitchCamera className="h-4 w-4" />
                  </button>
                )}
              </div>
            </header>

            {/* Browser Autoplay Audio Fallback Prompt (only shown if OS blocked audio) */}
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
              {/* Corner PiP Preview */}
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

              {/* Subtle self-mic activity pill when in pure voice mode */}
              {status === "connected" && !hasLocalVideo && (
                <div className="flex items-center gap-2 rounded-full border border-neutral-800/80 bg-neutral-950/75 px-3 py-1 text-xs text-neutral-400 backdrop-blur-md">
                  <span
                    aria-hidden="true"
                    style={{
                      transform: `scale(${1 + localLevel * 0.45})`,
                    }}
                    className={cn(
                      "h-2 w-2 rounded-full transition-transform duration-75",
                      !localMedia.audioEnabled
                        ? "bg-rose-500"
                        : localLevel > 0.08
                          ? "bg-emerald-400"
                          : "bg-neutral-600",
                    )}
                  />
                  <span>
                    {localMedia.audioEnabled ? "Microphone on" : "You are muted"}
                  </span>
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
