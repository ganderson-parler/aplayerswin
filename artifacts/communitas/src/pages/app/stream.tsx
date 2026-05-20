import { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { streamingApi } from "@/lib/streaming-api";
import { confirmEndStreamFlow } from "@/lib/end-stream-flow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Loader2,
  Radio,
  ArrowLeft,
  Video,
  GitBranch,
  Send,
  X,
  Users,
  Timer,
  DoorOpen,
  StopCircle,
} from "lucide-react";
import { useLocation } from "wouter";

const HMSPrebuilt = lazy(() =>
  import("@100mslive/roomkit-react").then((mod) => ({
    default: mod.HMSPrebuilt,
  }))
);

import type { HMSPrebuiltRefType } from "@100mslive/roomkit-react";
import {
  selectAppDataByPath,
  selectIsConnectedToRoom,
} from "@100mslive/react-sdk";

import {
  getApiBaseUrl,
  isNativePlatform,
  requestStreamPermissions,
  enableKeepAwake,
  disableKeepAwake,
} from "@/lib/capacitor";

const TOKEN_KEY = "lns_auth_token";

async function fetchRoomCode() {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${getApiBaseUrl()}api/streaming/room-code`, { headers });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Failed to get room code");
  return json.data;
}

function formatDuration(startedAt: string) {
  const diff = Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000);
  const mins = Math.floor(diff / 60);
  const secs = diff % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

interface PeerInfo {
  id: string;
  name: string;
  userId: string | null;
}

type BreakoutStep = "setup" | "assign" | "preview";

function BreakoutPanel({
  onClose,
  isHost,
}: {
  onClose: () => void;
  isHost: boolean;
}) {
  const { toast } = useToast();
  const [step, setStep] = useState<BreakoutStep>("setup");
  const [groupCount, setGroupCount] = useState(2);
  const [method, setMethod] = useState<"random" | "manual">("random");
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [peerAssignments, setPeerAssignments] = useState<Record<string, string>>({});
  const [loadingPeers, setLoadingPeers] = useState(false);
  const [starting, setStarting] = useState(false);
  const [ending, setEnding] = useState(false);
  const [breakoutActive, setBreakoutActive] = useState(false);
  const [breakoutData, setBreakoutData] = useState<{
    id?: number;
    groupCount?: number;
    groupSummary?: Record<string, number>;
    startedAt?: string;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [timerStr, setTimerStr] = useState("0:00");
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadBreakoutStatus = useCallback(async () => {
    try {
      const data = await streamingApi.getBreakoutStatus();
      setBreakoutActive(data.isActive);
      setBreakoutData(data.breakout);
    } catch {
    }
  }, []);

  useEffect(() => {
    loadBreakoutStatus();
    const poll = setInterval(loadBreakoutStatus, 5000);
    return () => clearInterval(poll);
  }, [loadBreakoutStatus]);

  useEffect(() => {
    if (breakoutActive && breakoutData?.startedAt) {
      const started = breakoutData.startedAt;
      const update = () => setTimerStr(formatDuration(started));
      update();
      timerRef.current = setInterval(update, 1000);
      return () => { if (timerRef.current) clearInterval(timerRef.current); };
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [breakoutActive, breakoutData?.startedAt]);

  const handleFetchPeers = async () => {
    setLoadingPeers(true);
    try {
      const data = await streamingApi.getBreakoutPeers();
      setPeers(data.peers);
      if (method === "manual") {
        const assignments: Record<string, string> = {};
        data.peers.forEach((p: PeerInfo) => {
          assignments[p.id] = "";
        });
        setPeerAssignments(assignments);
      } else {
        const shuffled = [...data.peers].sort(() => Math.random() - 0.5);
        const assignments: Record<string, string> = {};
        shuffled.forEach((p: PeerInfo, idx: number) => {
          assignments[p.id] = `breakout-${(idx % groupCount) + 1}`;
        });
        setPeerAssignments(assignments);
      }
      setStep("assign");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to fetch peers";
      toast({ variant: "destructive", description: msg });
    } finally {
      setLoadingPeers(false);
    }
  };

  const assignPeerToGroup = (peerId: string, group: string) => {
    setPeerAssignments((prev) => ({ ...prev, [peerId]: group }));
  };

  const getPreviewGroups = (): Record<string, PeerInfo[]> => {
    const groups: Record<string, PeerInfo[]> = {};
    for (let i = 1; i <= groupCount; i++) {
      groups[`breakout-${i}`] = [];
    }
    for (const [peerId, group] of Object.entries(peerAssignments)) {
      if (group && groups[group]) {
        const peer = peers.find((p) => p.id === peerId);
        if (peer) groups[group].push(peer);
      }
    }
    return groups;
  };

  const handleStartBreakout = async () => {
    setStarting(true);
    try {
      const manualAssignments: Record<string, string[]> = {};
      for (let i = 1; i <= groupCount; i++) {
        manualAssignments[`breakout-${i}`] = [];
      }
      for (const [peerId, group] of Object.entries(peerAssignments)) {
        if (group && manualAssignments[group]) {
          manualAssignments[group].push(peerId);
        }
      }
      const result = await streamingApi.startBreakout({
        groupCount,
        method,
        manualAssignments: method === "manual" ? manualAssignments : undefined,
      });
      setBreakoutActive(true);
      setBreakoutData(result.breakout);
      setStep("setup");
      toast({ description: `Breakout started with ${groupCount} groups${result.warning ? " (with warnings)" : ""}` });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to start breakout";
      toast({ variant: "destructive", description: msg });
    } finally {
      setStarting(false);
    }
  };

  const handleEndBreakout = async () => {
    setEnding(true);
    try {
      await streamingApi.endBreakout();
      setBreakoutActive(false);
      setBreakoutData(null);
      toast({ description: "Breakout ended. Everyone returned to main room." });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to end breakout";
      toast({ variant: "destructive", description: msg });
    } finally {
      setEnding(false);
    }
  };

  const handleSendMessage = async () => {
    if (!message.trim()) return;
    setSending(true);
    try {
      await streamingApi.sendBreakoutMessage(message.trim());
      setMessage("");
      toast({ description: "Message broadcast to all groups." });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to send message";
      toast({ variant: "destructive", description: msg });
    } finally {
      setSending(false);
    }
  };

  if (!isHost) return null;

  const previewGroups = step === "preview" ? getPreviewGroups() : {};

  return (
    <div className="absolute top-4 right-4 z-50 w-80 bg-gray-900/95 rounded-xl border border-white/10 shadow-2xl backdrop-blur-sm max-h-[90vh] overflow-y-auto">
      <div className="flex items-center justify-between p-4 border-b border-white/10">
        <div className="flex items-center gap-2 text-white">
          <GitBranch className="w-4 h-4" />
          <span className="font-medium text-sm">Breakout Rooms</span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={onClose}
          className="text-white/60 hover:text-white hover:bg-white/10 h-6 w-6 p-0"
        >
          <X className="w-4 h-4" />
        </Button>
      </div>

      <div className="p-4 space-y-4">
        {!breakoutActive ? (
          step === "setup" ? (
            <>
              <div>
                <label className="text-xs text-white/60 mb-1.5 block">
                  Number of Groups
                </label>
                <div className="flex gap-2">
                  {[2, 3, 4, 5, 6].map((n) => (
                    <button
                      key={n}
                      onClick={() => setGroupCount(n)}
                      className={`w-10 h-10 rounded-lg text-sm font-medium transition-colors ${
                        groupCount === n
                          ? "bg-primary text-primary-foreground"
                          : "bg-white/10 text-white/80 hover:bg-white/20"
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-xs text-white/60 mb-1.5 block">
                  Assignment Method
                </label>
                <div className="flex gap-2">
                  <button
                    onClick={() => setMethod("random")}
                    className={`flex-1 py-2 rounded-lg text-sm font-medium transition-colors ${
                      method === "random"
                        ? "bg-primary text-primary-foreground"
                        : "bg-white/10 text-white/80 hover:bg-white/20"
                    }`}
                  >
                    Random
                  </button>
                  <button
                    onClick={() => setMethod("manual")}
                    className={`flex-1 py-2 rounded-lg text-sm font-medium transition-colors ${
                      method === "manual"
                        ? "bg-primary text-primary-foreground"
                        : "bg-white/10 text-white/80 hover:bg-white/20"
                    }`}
                  >
                    Manual
                  </button>
                </div>
              </div>

              <p className="text-xs text-white/50">
                {method === "random"
                  ? `Viewers will be randomly assigned to ${groupCount} groups.`
                  : "You'll select which viewers go to each group."}
              </p>

              <Button
                onClick={handleFetchPeers}
                disabled={loadingPeers}
                className="w-full"
                size="sm"
              >
                {loadingPeers ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-1" />
                ) : (
                  <Users className="w-4 h-4 mr-1" />
                )}
                {method === "random" ? "Fetch Viewers & Preview" : "Fetch Viewers & Assign"}
              </Button>
            </>
          ) : step === "assign" ? (
            <>
              <p className="text-xs text-white/60 font-medium uppercase tracking-wide">
                {method === "manual" ? "Assign Viewers to Groups" : "Random Assignment Preview"}
              </p>
              {peers.length === 0 ? (
                <p className="text-xs text-white/50">No viewers found in the room.</p>
              ) : (
                <div className="space-y-2 max-h-52 overflow-y-auto">
                  {peers.map((peer) => (
                    <div key={peer.id} className="flex items-center justify-between gap-2 p-2 bg-white/5 rounded-lg">
                      <span className="text-xs text-white/80 truncate flex-1">{peer.name}</span>
                      <select
                        value={peerAssignments[peer.id] || ""}
                        onChange={(e) => assignPeerToGroup(peer.id, e.target.value)}
                        disabled={method === "random"}
                        className="bg-white/10 border border-white/10 text-white text-xs rounded px-1.5 py-1 w-28"
                      >
                        <option value="" className="bg-gray-900">Unassigned</option>
                        {Array.from({ length: groupCount }, (_, i) => (
                          <option key={`breakout-${i + 1}`} value={`breakout-${i + 1}`} className="bg-gray-900">
                            Group {i + 1}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex gap-2">
                <Button
                  onClick={() => setStep("setup")}
                  variant="secondary"
                  size="sm"
                  className="flex-1 bg-white/10 hover:bg-white/20 border-0 text-white"
                >
                  Back
                </Button>
                <Button
                  onClick={() => setStep("preview")}
                  size="sm"
                  className="flex-1"
                  disabled={peers.length === 0}
                >
                  Preview
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-xs text-white/60 font-medium uppercase tracking-wide">
                Confirm Assignments
              </p>
              <div className="space-y-3">
                {Object.entries(previewGroups).map(([group, groupPeers]) => (
                  <div key={group} className="bg-white/5 rounded-lg p-2">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-medium text-white/80 capitalize">
                        {group.replace("-", " ")}
                      </span>
                      <span className="text-xs text-white/50">{groupPeers.length} viewer(s)</span>
                    </div>
                    {groupPeers.length > 0 ? (
                      <div className="space-y-0.5">
                        {groupPeers.map((p) => (
                          <p key={p.id} className="text-xs text-white/60 pl-2">{p.name}</p>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-white/40 pl-2 italic">No viewers assigned</p>
                    )}
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <Button
                  onClick={() => setStep("assign")}
                  variant="secondary"
                  size="sm"
                  className="flex-1 bg-white/10 hover:bg-white/20 border-0 text-white"
                >
                  Back
                </Button>
                <Button
                  onClick={handleStartBreakout}
                  disabled={starting}
                  size="sm"
                  className="flex-1"
                >
                  {starting ? (
                    <Loader2 className="w-4 h-4 animate-spin mr-1" />
                  ) : (
                    <GitBranch className="w-4 h-4 mr-1" />
                  )}
                  Launch
                </Button>
              </div>
            </>
          )
        ) : (
          <>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-green-400">
                <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
                <span className="text-sm font-medium">Breakout Active</span>
              </div>
              <div className="flex items-center gap-1 text-white/60 text-sm">
                <Timer className="w-3 h-3" />
                <span>{timerStr}</span>
              </div>
            </div>

            {breakoutData?.groupSummary && (
              <div className="space-y-2">
                {Object.entries(breakoutData.groupSummary).map(([group, count]) => (
                  <div
                    key={group}
                    className="flex items-center justify-between p-2 bg-white/5 rounded-lg"
                  >
                    <span className="text-sm text-white/80 capitalize">
                      {group.replace("-", " ")}
                    </span>
                    <span className="flex items-center gap-1 text-xs text-white/50">
                      <Users className="w-3 h-3" />
                      {count}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <label className="text-xs text-white/60 block">
                Broadcast Message
              </label>
              <div className="flex gap-2">
                <Input
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSendMessage()}
                  placeholder="Message all groups..."
                  className="bg-white/10 border-white/10 text-white text-sm placeholder:text-white/30"
                />
                <Button
                  onClick={handleSendMessage}
                  disabled={sending || !message.trim()}
                  size="sm"
                  variant="secondary"
                  className="bg-white/10 hover:bg-white/20 border-0 shrink-0"
                >
                  <Send className="w-4 h-4" />
                </Button>
              </div>
            </div>

            <Button
              onClick={handleEndBreakout}
              disabled={ending}
              variant="destructive"
              className="w-full"
              size="sm"
            >
              {ending ? (
                <Loader2 className="w-4 h-4 animate-spin mr-1" />
              ) : (
                <ArrowLeft className="w-4 h-4 mr-1" />
              )}
              End Breakout
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

interface BreakoutStatusData {
  groupCount?: number;
  startedAt?: string;
}

function BreakoutBanner() {
  const [breakoutData, setBreakoutData] = useState<BreakoutStatusData | null>(null);
  const [myGroup, setMyGroup] = useState<number | null>(null);
  const [timerStr, setTimerStr] = useState("0:00");
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const check = async () => {
      try {
        const data = await streamingApi.getBreakoutStatus();
        if (data.isActive) {
          setBreakoutData(data.breakout);
          setMyGroup(data.myGroup ?? null);
        } else {
          setBreakoutData(null);
          setMyGroup(null);
        }
      } catch {
      }
    };
    check();
    const poll = setInterval(check, 5000);
    return () => clearInterval(poll);
  }, []);

  useEffect(() => {
    if (breakoutData?.startedAt) {
      const started = breakoutData.startedAt;
      const update = () => setTimerStr(formatDuration(started));
      update();
      timerRef.current = setInterval(update, 1000);
      return () => { if (timerRef.current) clearInterval(timerRef.current); };
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [breakoutData?.startedAt]);

  if (!breakoutData) return null;

  return (
    <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-50 bg-blue-600/90 backdrop-blur-sm text-white px-4 py-2 rounded-full flex items-center gap-2 text-sm shadow-lg">
      <GitBranch className="w-4 h-4" />
      <span>{myGroup ? `You are in Breakout Group ${myGroup}` : "Breakout Active"}</span>
      <span className="opacity-75">·</span>
      <span className="flex items-center gap-1">
        <Timer className="w-3 h-3" />
        {timerStr}
      </span>
    </div>
  );
}

export default function StreamPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  const [loading, setLoading] = useState(true);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [role, setRole] = useState<"host" | "guest">("guest");
  const [canGoLive, setCanGoLive] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [joined, setJoined] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showBreakoutPanel, setShowBreakoutPanel] = useState(false);

  const [streamTitle, setStreamTitle] = useState("");
  const [starting, setStarting] = useState(false);
  const [endConfirmOpen, setEndConfirmOpen] = useState(false);
  const [endingStream, setEndingStream] = useState(false);

  // True only after the user clears the 100ms preflight ("Get Ready") screen
  // and is actually connected to the room. Drives our floating chips so they
  // never overlay the prebuilt's preflight title.
  const [hmsConnected, setHmsConnected] = useState(false);
  // Belt-and-suspenders: HMSPrebuilt fires onJoin once the user clears
  // preflight, independent of when the ref/store subscription attaches. We
  // require BOTH this AND `hmsConnected` to be true before showing chips, so
  // a slow ref attach (or future appData shape change) can't leak chips over
  // the prebuilt's "Get Ready" screen.
  const [joinedRoom, setJoinedRoom] = useState(false);

  // While the stream page is mounted, ask the iOS WebView to natively shrink
  // when the keyboard opens. The 100ms prebuilt's chat sidepane listens to the
  // visualViewport on its own; with our app-wide `Keyboard.resize: "none"` it
  // collapses into a broken empty-state strip the moment the user focuses the
  // composer (TestFlight #137). Switching to "native" only for this page lets
  // the prebuilt's normal layout reflow correctly above the keyboard. We
  // restore "none" on unmount so the rest of the app keeps its existing
  // manual `--kb-inset` behavior.
  useEffect(() => {
    if (!isNativePlatform) return;
    let cancelled = false;
    // Idempotent restore — safe to call from cleanup, pagehide, or after a
    // late-arriving setResizeMode(Native) resolves into an already-unmounted
    // page. We capture the Keyboard module on first successful import and
    // share it across both code paths to avoid a second dynamic import racing
    // with cleanup.
    let keyboardMod: typeof import("@capacitor/keyboard") | null = null;
    let restored = false;
    const restoreNow = () => {
      if (restored || !keyboardMod) return;
      restored = true;
      keyboardMod.Keyboard.setResizeMode({
        mode: keyboardMod.KeyboardResize.None,
      }).catch(() => {});
    };
    const onPageHide = () => restoreNow();
    window.addEventListener("pagehide", onPageHide);
    (async () => {
      try {
        const mod = await import("@capacitor/keyboard");
        keyboardMod = mod;
        // If we were unmounted (or pagehide fired) while the dynamic import
        // was in flight, do not flip to Native — just bail. cleanup/pagehide
        // already ran with keyboardMod === null, so we must restore here.
        if (cancelled) {
          restoreNow();
          return;
        }
        await mod.Keyboard.setResizeMode({ mode: mod.KeyboardResize.Native });
        // Same race after the await: if we unmounted during setResizeMode,
        // immediately restore so we don't leak Native to other pages.
        if (cancelled) restoreNow();
      } catch {
        // Plugin not available — leave keyboard mode untouched.
      }
    })();
    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", onPageHide);
      restoreNow();
    };
  }, []);
  // Truthy when the prebuilt opens a full-screen sidepane (chat, participants,
  // polls). The prebuilt stores this in HMS appData under the "sidePane" key
  // and clears it (empty string) when closed. We hide our chips while open so
  // the sidepane's own back/close affordance isn't covered.
  const [sidePaneOpen, setSidePaneOpen] = useState(false);
  const hmsRef = useRef<HMSPrebuiltRefType | null>(null);
  const hmsUnsubsRef = useRef<Array<() => void>>([]);

  // Stable ref callback so React doesn't churn (unsubscribe → resubscribe) on
  // every parent re-render. We also reset gating state when the ref clears so
  // a fast remount can't leave us stuck "showing chips" against a stale truth.
  const setHmsRef = useCallback((instance: HMSPrebuiltRefType | null) => {
    hmsRef.current = instance;
    hmsUnsubsRef.current.forEach((u) => {
      try { u(); } catch { /* noop */ }
    });
    hmsUnsubsRef.current = [];
    if (!instance) {
      setHmsConnected(false);
      setSidePaneOpen(false);
      setJoinedRoom(false);
      return;
    }
    const store = instance.hmsStore;
    try {
      setHmsConnected(!!store.getState(selectIsConnectedToRoom));
      setSidePaneOpen(!!store.getState(selectAppDataByPath("sidePane")));
    } catch {
      // store may not be ready on first render — subscriptions below will catch up
    }
    const unsubConnected = store.subscribe(
      (connected) => setHmsConnected(!!connected),
      selectIsConnectedToRoom,
    );
    const unsubPane = store.subscribe(
      (pane) => setSidePaneOpen(!!pane),
      selectAppDataByPath("sidePane"),
    );
    if (typeof unsubConnected === "function") hmsUnsubsRef.current.push(unsubConnected);
    if (typeof unsubPane === "function") hmsUnsubsRef.current.push(unsubPane);
  }, []);

  // iOS safe-area for the 100ms prebuilt sub-pages (Virtual Backgrounds,
  // Polls, Chat, Participants, More Settings) is handled at the SDK
  // level by a pnpm patch on `@100mslive/roomkit-react@0.4.2` —
  // see `patches/@100mslive__roomkit-react@0.4.2.patch`. The patch
  // adds `paddingTop: env(safe-area-inset-top)` to the SidePane
  // `Wrapper3` (@lg + @md breakpoints) and the Polls `Container3` so
  // their headers stay clear of the iPhone Dynamic Island / notch.
  // No DOM-scanner heuristic needed.

  // Brand-tinted theme passed to the 100ms prebuilt. We only use 100ms's
  // supported `themes` prop — we don't replace any of their components.
  // HSL(0 85% 50%) === ~#ED2626 (the LNS brand red, see index.css --primary).
  const hmsThemes = useMemo(
    () => [
      {
        name: "lns-dark",
        default: true,
        palette: {
          primary_default: "#ED2626",
          primary_bright: "#F25555",
          primary_dim: "#9A1818",
          primary_disabled: "#5A1010",
          on_primary_high: "#FFFFFF",
          on_primary_medium: "rgba(255,255,255,0.80)",
          on_primary_low: "rgba(255,255,255,0.55)",
          background_default: "#0B0B0D",
          background_dim: "#000000",
          surface_default: "#16161A",
          surface_bright: "#1E1E22",
          surface_brighter: "#26262C",
          surface_dim: "#0F0F12",
        },
      },
    ],
    [],
  );

  const loadRoomCode = useCallback(async () => {
    try {
      const data = await fetchRoomCode();
      setRoomCode(data.roomCode);
      const { setLastRoomCode } = await import("@/lib/streaming-diagnostics");
      setLastRoomCode(data.roomCode);
      setRole(data.role);
      setCanGoLive(data.canGoLive);
      setIsLive(data.isLive);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load room code");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRoomCode();
  }, [loadRoomCode]);

  const handleStartStream = async () => {
    // Silently no-op when the title is empty — the disabled button + helper
    // copy already tells the host what to do, so we don't toast-spam.
    if (!streamTitle.trim()) return;
    if (isNativePlatform) {
      const perms = await requestStreamPermissions();
      if (!perms.camera || !perms.microphone) {
        toast({
          variant: "destructive",
          title: "Permissions Required",
          description: "Camera and microphone access are required to go live. Please enable them in your device Settings.",
        });
        return;
      }
    }
    setStarting(true);
    try {
      await streamingApi.startStream({ title: streamTitle.trim() });
      setIsLive(true);
      setJoined(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to start stream";
      toast({ variant: "destructive", description: msg });
    } finally {
      setStarting(false);
    }
  };

  const handleJoinStream = async () => {
    if (isNativePlatform) {
      const perms = await requestStreamPermissions();
      if (!perms.camera || !perms.microphone) {
        const missing = [];
        if (!perms.camera) missing.push("camera");
        if (!perms.microphone) missing.push("microphone");
        toast({
          variant: "destructive",
          title: "Permissions Required",
          description: `${missing.join(" and ")} access is needed for live streaming. Please enable in your device Settings.`,
        });
        return;
      }
    }
    setJoined(true);
  };

  useEffect(() => {
    if (!joined) return;

    enableKeepAwake();

    let cancelled = false;
    const listeners: Array<{ remove: () => void }> = [];

    const setVideoTracksEnabled = (enabled: boolean) => {
      const videos = document.querySelectorAll("video");
      videos.forEach((v) => {
        const stream = (v as HTMLVideoElement & { srcObject?: MediaStream | null }).srcObject;
        if (stream instanceof MediaStream) {
          stream.getVideoTracks().forEach((track) => {
            track.enabled = enabled;
          });
        }
      });
    };

    // visibilitychange fires on iOS phone call interruptions and all platform tab/app switches
    const handleVisibilityChange = () => {
      if (cancelled) return;
      setVideoTracksEnabled(!document.hidden);
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    if (isNativePlatform) {
      (async () => {
        try {
          const { App } = await import("@capacitor/app");

          // appStateChange fires on iOS call interruptions (app → inactive/background)
          const stateHandle = await App.addListener("appStateChange", (state) => {
            if (cancelled) return;
            setVideoTracksEnabled(state.isActive);
          });
          if (!cancelled) {
            listeners.push(stateHandle);
          } else {
            stateHandle.remove();
          }
        } catch {}
      })();
    }

    return () => {
      cancelled = true;
      disableKeepAwake();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      listeners.forEach((l) => l.remove());
    };
  }, [joined]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="w-8 h-8 animate-spin text-primary/50" />
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="max-w-2xl mx-auto py-12">
        <Card>
          <CardContent className="p-8 text-center space-y-4">
            <Video className="w-12 h-12 text-muted-foreground mx-auto" />
            <h2 className="text-xl font-semibold text-foreground">Streaming Not Available</h2>
            <p className="text-muted-foreground">{errorMsg}</p>
            <Button variant="outline" onClick={() => setLocation("/app")}>
              <ArrowLeft className="w-4 h-4 mr-2" /> Back to Feed
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (joined && roomCode) {
    const isHost = role === "host";

    const exitToFeed = () => {
      setJoined(false);
      // Clear the launcher form so the host doesn't return to a screen
      // pre-populated with the title of the call they just ended — looks
      // like a duplicate listing about to be created.
      setStreamTitle("");
      setLocation("/app");
    };

    // Host taps our End Stream chip → confirm modal → endStream() → exit.
    //
    // The ordering rule (await `leave()` BEFORE `navigate()`, on every
    // device) is enforced by `confirmEndStreamFlow` and locked down by
    // `end-stream-flow.test.ts`. See that helper for the full rationale.
    const confirmEndStream = async () => {
      setEndingStream(true);
      try {
        await confirmEndStreamFlow({
          endStream: async () => {
            await streamingApi.endStream();
            // Mirror the original UX: drop the "live" badge and close the
            // confirm dialog as soon as the server acknowledges, while
            // `leave()` is still tearing down the WebRTC channel below.
            setIsLive(false);
            setEndConfirmOpen(false);
          },
          leave: () => hmsRef.current?.hmsActions.leave(),
          navigate: exitToFeed,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to end stream";
        toast({ variant: "destructive", description: msg });
      } finally {
        setEndingStream(false);
      }
    };

    // Safety net: if the host leaves via 100ms's own Leave button, end the
    // DB stream too so we don't strand a "live" record. Best-effort — we
    // always navigate the user away even if the API call fails.
    const handlePrebuiltLeave = async () => {
      if (isHost && isLive) {
        try {
          await streamingApi.endStream();
        } catch {
          // swallow — host is already leaving; don't block the exit.
        }
      }
      setHmsConnected(false);
      setSidePaneOpen(false);
      setJoinedRoom(false);
      setJoined(false);
      // Same reason as exitToFeed: prevent the launcher form from showing
      // the just-ended stream's title when the host returns to setup.
      setStreamTitle("");
      loadRoomCode();
    };

    // Hide our floating chips during the 100ms prebuilt's preflight ("Get
    // Ready") screen and while any full-screen sidepane (chat, participants,
    // polls) is open — see setHmsRef above. This prevents our chips from
    // covering the prebuilt's own title and sidepane back-button.
    const showOverlayChips = hmsConnected && joinedRoom && !sidePaneOpen;

    return createPortal(
      <div
        className="fixed inset-0 z-[100] bg-black"
        style={{
          paddingTop: isNativePlatform ? "env(safe-area-inset-top)" : undefined,
          paddingBottom: isNativePlatform ? "env(safe-area-inset-bottom)" : undefined,
          paddingLeft: isNativePlatform ? "env(safe-area-inset-left)" : undefined,
          paddingRight: isNativePlatform ? "env(safe-area-inset-right)" : undefined,
        }}
      >
        <div
          className={`absolute left-3 z-[110] flex items-center gap-2 transition-opacity duration-150 ${
            showOverlayChips ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
          aria-hidden={!showOverlayChips}
          style={{
            top: isNativePlatform ? "calc(env(safe-area-inset-top) + 0.5rem)" : "0.75rem",
          }}
        >
          {isHost ? (
            <button
              type="button"
              onClick={() => setEndConfirmOpen(true)}
              aria-label="End stream for everyone"
              className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full bg-red-600 hover:bg-red-700 active:bg-red-700 text-white text-sm font-semibold shadow-[0_4px_14px_rgba(0,0,0,0.45)] ring-1 ring-black/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              <StopCircle className="w-4 h-4" />
              End Stream
            </button>
          ) : (
            <button
              type="button"
              onClick={exitToFeed}
              aria-label="Leave stream"
              className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full bg-black/70 hover:bg-black/80 text-white text-sm font-semibold backdrop-blur shadow-[0_4px_14px_rgba(0,0,0,0.45)] ring-1 ring-white/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              <DoorOpen className="w-4 h-4" />
              Leave
            </button>
          )}
          {isHost && (
            <button
              type="button"
              onClick={() => setShowBreakoutPanel(!showBreakoutPanel)}
              aria-label="Toggle breakout rooms"
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-full bg-black/70 hover:bg-black/80 text-white text-sm font-medium backdrop-blur shadow-[0_4px_14px_rgba(0,0,0,0.45)] ring-1 ring-white/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              <GitBranch className="w-4 h-4" />
              Breakout
            </button>
          )}
        </div>

        {showBreakoutPanel && isHost && (
          <BreakoutPanel
            onClose={() => setShowBreakoutPanel(false)}
            isHost={true}
          />
        )}

        {role === "guest" && <BreakoutBanner />}

        {/* iOS safe-area for the 100ms prebuilt sub-pages is handled at the
            SDK level via a pnpm patch on `@100mslive/roomkit-react@0.4.2`
            (see `patches/@100mslive__roomkit-react@0.4.2.patch`). */}
        <div id="hms-prebuilt-root" className="relative w-full h-full" style={{ minHeight: 0 }}>
          <Suspense
            fallback={
              <div className="flex items-center justify-center h-full">
                <Loader2 className="w-8 h-8 animate-spin text-white/50" />
              </div>
            }
          >
            <HMSPrebuilt
              ref={setHmsRef}
              roomCode={roomCode}
              onJoin={() => setJoinedRoom(true)}
              onLeave={handlePrebuiltLeave}
              options={{
                userName: user
                  ? `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email
                  : "Guest",
                userId: user ? String(user.id) : undefined,
              }}
              themes={hmsThemes}
            />
          </Suspense>
        </div>

        <AlertDialog open={endConfirmOpen} onOpenChange={setEndConfirmOpen}>
          {/* Compose Portal/Overlay/Content directly so we can lift them
              above the z-[100] stream overlay. The shared
              AlertDialogContent uses a fixed z-50 overlay, which would
              render *under* the stream overlay otherwise. */}
          <AlertDialogPrimitive.Portal>
            <AlertDialogPrimitive.Overlay
              className="fixed inset-0 z-[200] bg-black/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
            />
            <AlertDialogPrimitive.Content
              className="fixed left-[50%] top-[50%] z-[210] grid w-[calc(100%-2rem)] max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border bg-background p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
            >
            <AlertDialogHeader>
              <AlertDialogTitle>End the stream for everyone?</AlertDialogTitle>
              <AlertDialogDescription>
                This will end the live stream for every member who is
                watching. You can start a new one anytime.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={endingStream}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  void confirmEndStream();
                }}
                disabled={endingStream}
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                {endingStream ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Ending…
                  </>
                ) : (
                  <>
                    <StopCircle className="w-4 h-4 mr-2" />
                    End Stream
                  </>
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
            </AlertDialogPrimitive.Content>
          </AlertDialogPrimitive.Portal>
        </AlertDialog>
      </div>,
      document.body,
    );
  }

  return (
    <div className="max-w-2xl mx-auto py-6 space-y-6">
      <div className="flex items-center gap-3 mb-6">
        <Button variant="ghost" size="sm" onClick={() => setLocation("/app")}>
          <ArrowLeft className="w-4 h-4 mr-1" /> Feed
        </Button>
        <h1 className="text-2xl font-serif font-bold text-foreground">
          Live Streaming
        </h1>
      </div>

      {isLive && (
        <Card className="border-red-200 bg-red-50 dark:bg-red-950/20">
          <CardContent className="p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-3 h-3 bg-red-500 rounded-full animate-pulse" />
              <Radio className="w-5 h-5 text-red-500" />
              <h2 className="text-lg font-semibold text-foreground">
                A stream is live right now!
              </h2>
            </div>
            <p className="text-muted-foreground">
              Join the stream to watch and participate.
            </p>
            <Button onClick={handleJoinStream} className="w-full sm:w-auto">
              <Video className="w-4 h-4 mr-2" /> Join Stream
            </Button>
          </CardContent>
        </Card>
      )}

      {!isLive && canGoLive && (
        <Card>
          <CardContent className="p-6 space-y-4">
            <div className="flex items-center gap-3">
              <Radio className="w-5 h-5 text-primary" />
              <h2 className="text-lg font-semibold text-foreground">
                Start a Live Stream
              </h2>
            </div>
            <p className="text-muted-foreground">
              Go live to connect with the Brotherhood in real-time.
            </p>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="stream-title"
                  className="text-sm font-medium text-foreground flex items-center gap-1"
                >
                  Stream Title
                  <span aria-hidden="true" className="text-red-500">*</span>
                  <span className="sr-only">(required)</span>
                </label>
                <Input
                  id="stream-title"
                  placeholder="e.g. Monday Q&A"
                  value={streamTitle}
                  onChange={(e) => setStreamTitle(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleStartStream()}
                  required
                  aria-describedby="stream-title-helper"
                />
                <p
                  id="stream-title-helper"
                  className="text-xs text-muted-foreground"
                >
                  Members will see this in the feed and notifications.
                </p>
              </div>
              <Button
                onClick={handleStartStream}
                disabled={starting || !streamTitle.trim()}
                className="w-full sm:w-auto"
              >
                {starting ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                ) : (
                  <Radio className="w-4 h-4 mr-2" />
                )}
                {starting
                  ? "Going live…"
                  : streamTitle.trim()
                  ? "Go Live"
                  : "Add a title to go live"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {!isLive && !canGoLive && (
        <Card>
          <CardContent className="p-8 text-center space-y-4">
            <Video className="w-12 h-12 text-muted-foreground mx-auto" />
            <h2 className="text-xl font-semibold text-foreground">No Active Stream</h2>
            <p className="text-muted-foreground">
              There are no live streams right now. Check back later!
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
