const MAX_ENTRIES = 20;

export interface DiagnosticErrorEntry {
  timestamp: string;
  source: "error" | "unhandledrejection" | "manual";
  message: string;
  stack?: string;
}

const buffer: DiagnosticErrorEntry[] = [];

function push(entry: DiagnosticErrorEntry) {
  buffer.push(entry);
  while (buffer.length > MAX_ENTRIES) {
    buffer.shift();
  }
}

export function recordDiagnosticError(message: string, stack?: string, source: DiagnosticErrorEntry["source"] = "manual") {
  push({
    timestamp: new Date().toISOString(),
    source,
    message: String(message ?? "").slice(0, 500),
    stack: stack ? String(stack).slice(0, 1500) : undefined,
  });
}

export function getRecentDiagnosticErrors(): DiagnosticErrorEntry[] {
  return buffer.slice();
}

// Patterns for known-harmless errors thrown by the 100ms SDK during room
// teardown. The SDK occasionally tries to push one final message onto its
// WebRTC data channel after the channel has already closed, which throws an
// unhandled rejection that Vite's dev overlay then renders as a full-screen
// red error. The SDK recovers fine — it's just a race between "leaving the
// room" and "flushing the last keepalive". We log these to the diagnostics
// buffer so they're still visible in support reports, but suppress them from
// the unhandled-rejection bus so they don't surface as an alarming overlay
// or break our own global error handling.
const SUPPRESSED_REJECTION_PATTERNS: RegExp[] = [
  // "Failed to execute 'send' on 'RTCDataChannel': RTCDataChannel.readyState is not 'open'"
  /RTCDataChannel\.readyState is not 'open'/i,
  // Some browsers phrase the same race as a closing/closed channel.
  /RTCDataChannel.*(closing|closed)/i,
  /InvalidStateError.*RTCDataChannel/i,
];

function isSuppressibleStreamTeardownError(message: string): boolean {
  return SUPPRESSED_REJECTION_PATTERNS.some((re) => re.test(message));
}

let installed = false;

export function installDiagnosticErrorListeners() {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (ev) => {
    const err = ev.error as Error | undefined;
    push({
      timestamp: new Date().toISOString(),
      source: "error",
      message: err?.message || ev.message || "Unknown error",
      stack: err?.stack,
    });
  });

  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason;
    let message = "Unhandled promise rejection";
    let stack: string | undefined;
    if (reason instanceof Error) {
      message = reason.message;
      stack = reason.stack;
    } else if (typeof reason === "string") {
      message = reason;
    } else if (reason && typeof reason === "object") {
      try {
        message = JSON.stringify(reason).slice(0, 500);
      } catch {
        message = String(reason);
      }
    }
    push({
      timestamp: new Date().toISOString(),
      source: "unhandledrejection",
      message,
      stack,
    });

    // Swallow the 100ms data-channel teardown race so it does not pop up as
    // a Vite overlay / dev red screen. We've already recorded it above for
    // diagnostics, and we still log it to the console so it's discoverable
    // when someone is actively investigating a stream-end issue.
    if (isSuppressibleStreamTeardownError(message)) {
      console.warn("[diagnostics] suppressed harmless 100ms teardown rejection:", message);
      ev.preventDefault();
    }
  });
}
