// Locks down the End Stream ordering rule (see `end-stream-flow.ts`).
//
// Run with:
//   pnpm --filter @workspace/communitas run test
//
// Uses Node's built-in test runner (`node:test`) via `tsx` so we don't have
// to pull a whole Jest/Vitest stack into a project that otherwise only has
// Playwright e2e tests.

import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmEndStreamFlow } from "./end-stream-flow.ts";

test("awaits leave() before navigate(), even when leave is slow", async () => {
  const events: string[] = [];
  let resolveLeave!: () => void;
  const leaveGate = new Promise<void>((r) => {
    resolveLeave = r;
  });

  const flowPromise = confirmEndStreamFlow({
    endStream: async () => {
      events.push("endStream");
    },
    leave: async () => {
      events.push("leave:start");
      await leaveGate;
      events.push("leave:resolved");
    },
    navigate: () => {
      events.push("navigate");
    },
  });

  // Give the microtask queue time to run endStream + start leave.
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(
    events,
    ["endStream", "leave:start"],
    "navigate must NOT have run yet — leave() is still pending",
  );

  // Release leave(); navigate must follow.
  resolveLeave();
  const result = await flowPromise;

  assert.deepEqual(events, [
    "endStream",
    "leave:start",
    "leave:resolved",
    "navigate",
  ]);
  assert.deepEqual(result, { ended: true, leaveSettled: true, navigated: true });
});

test("still navigates if leave() rejects (harmless RTCDataChannel race)", async () => {
  const events: string[] = [];
  const leaveErr = new Error(
    "Failed to execute 'send' on 'RTCDataChannel': RTCDataChannel.readyState is not 'open'",
  );
  let captured: unknown = null;

  const result = await confirmEndStreamFlow({
    endStream: async () => {
      events.push("endStream");
    },
    leave: async () => {
      events.push("leave");
      throw leaveErr;
    },
    navigate: () => {
      events.push("navigate");
    },
    onLeaveError: (err) => {
      captured = err;
    },
  });

  assert.deepEqual(events, ["endStream", "leave", "navigate"]);
  assert.equal(captured, leaveErr);
  assert.equal(result.leaveSettled, true);
  assert.equal(result.navigated, true);
});

test("does not call leave() or navigate() when endStream() rejects", async () => {
  const events: string[] = [];
  const apiErr = new Error("API down");

  await assert.rejects(
    confirmEndStreamFlow({
      endStream: async () => {
        events.push("endStream");
        throw apiErr;
      },
      leave: async () => {
        events.push("leave");
      },
      navigate: () => {
        events.push("navigate");
      },
    }),
    apiErr,
  );

  // Server end failed → host stays on the stream and can retry.
  assert.deepEqual(events, ["endStream"]);
});

test("navigates immediately when no leave() is provided (ref not attached)", async () => {
  const events: string[] = [];

  const result = await confirmEndStreamFlow({
    endStream: async () => {
      events.push("endStream");
    },
    navigate: () => {
      events.push("navigate");
    },
  });

  assert.deepEqual(events, ["endStream", "navigate"]);
  assert.equal(result.leaveSettled, true);
});

test("treats a synchronous leave() as a one-tick await", async () => {
  // Some 100ms ref shapes return undefined (sync) when the ref isn't
  // fully attached yet. The helper must still call navigate AFTER the
  // sync return, never before.
  const events: string[] = [];

  await confirmEndStreamFlow({
    endStream: async () => {
      events.push("endStream");
    },
    leave: () => {
      events.push("leave:sync");
      return undefined;
    },
    navigate: () => {
      events.push("navigate");
    },
  });

  assert.deepEqual(events, ["endStream", "leave:sync", "navigate"]);
});
