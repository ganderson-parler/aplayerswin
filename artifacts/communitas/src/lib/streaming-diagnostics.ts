// Module-level tracker for the most recently joined HMS streaming room.
// stream.tsx calls setLastRoomCode after a successful join; the App
// Diagnostics snapshot reads it via getStreamingDiagnostics so support
// can answer "which room was the user in when audio cut out".

let lastRoomCode: string | null = null;
let lastJoinedAt: number | null = null;

export function setLastRoomCode(roomCode: string | null): void {
  lastRoomCode = roomCode;
  lastJoinedAt = roomCode ? Date.now() : null;
}

export function getStreamingDiagnostics(): {
  lastRoomCode: string | null;
  lastJoinedAt: number | null;
} {
  return { lastRoomCode, lastJoinedAt };
}

// Lightweight reachability probe: tries to load the @100mslive runtime
// dynamically. Resolves true if the module imports cleanly, false on
// any failure. Does not actually open a WebRTC connection.
export async function probeHmsReachability(): Promise<{ ok: boolean; error?: string }> {
  try {
    await import("@100mslive/roomkit-react");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
