// Pure orchestration for the host's "End Stream" flow.
//
// The whole reason this is its own helper (instead of inlined in
// `stream.tsx`) is the ordering contract documented below — we must NOT
// navigate the host away from the stream page until the 100ms SDK has had
// a chance to gracefully `leave()` the room, otherwise the SDK's last
// keepalive write races the React unmount and throws an unhandled
// "RTCDataChannel.readyState is not 'open'" rejection on every member's
// screen. Past regressions snuck back in twice because that ordering only
// lived inside a JSX click handler with no unit test guarding it.
//
// This helper keeps the rule expressible as a tiny dependency-free
// function so we can lock the ordering down with `node --test` and reuse
// the same flow from any future surface (admin "force-end", debug menu,
// scheduled timeout, etc.).

export interface ConfirmEndStreamFlowDeps {
  /** Calls the server to mark the stream ended. Awaited first. */
  endStream: () => Promise<unknown>;
  /**
   * Asks the 100ms SDK to leave the room. May be omitted (e.g. when the
   * SDK ref isn't attached yet). When provided we always await it — even
   * if it rejects — before navigating, so WebRTC teardown completes on
   * every device, including iOS Safari and Android Chrome where the
   * teardown timing is the slowest.
   */
  leave?: () => Promise<unknown> | unknown;
  /** Final step. Must run last, only after `leave()` has settled. */
  navigate: () => void;
  /** Optional sink for logging a `leave()` rejection. */
  onLeaveError?: (err: unknown) => void;
}

export interface ConfirmEndStreamFlowResult {
  /** `endStream()` resolved successfully. */
  ended: boolean;
  /** `leave()` settled (resolved or rejected) before navigation. */
  leaveSettled: boolean;
  /** `navigate()` was invoked. */
  navigated: boolean;
}

export async function confirmEndStreamFlow(
  deps: ConfirmEndStreamFlowDeps,
): Promise<ConfirmEndStreamFlowResult> {
  await deps.endStream();

  let leaveSettled = false;
  if (deps.leave) {
    try {
      await deps.leave();
    } catch (err) {
      // Best-effort: even if leave() rejects (the harmless data-channel
      // teardown race that diagnostics.ts suppresses), we still want to
      // exit the screen.
      deps.onLeaveError?.(err);
    } finally {
      leaveSettled = true;
    }
  } else {
    leaveSettled = true;
  }

  deps.navigate();

  return { ended: true, leaveSettled, navigated: true };
}
