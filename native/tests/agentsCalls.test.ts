// The tool calls of a session as its events tell them, and the notices the chat leaves out.
import { expect, test } from "bun:test";
import type { Component, SessionEvent, ViewItem } from "@suite/protocol/types";
import { applyCall, chainedTexts, noCalls, type Calls } from "../plugins/agents/calls";
import { isAppNotice } from "../plugins/agents/chat/rows";

const text = (words: string): Component => ({ type: "text", blocks: [{ type: "paragraph", spans: [{ text: words }] }] });

/** The calls the events of these tool calls leave behind. */
function callsOf(events: SessionEvent[]): Calls {
  let calls = noCalls();
  events.forEach((event, index) => {
    calls = applyCall(calls, { session: "s", seq: index + 1, ts: 0,event });
  });
  return calls;
}

test("a call is followed from its start through its updates, keeping what each one carries", () => {
  const calls = callsOf([
    { type: "tool_call", toolCallId: "a", title: "a", kind: "edit", status: "pending", rawInput: { path: "/repo/src/a.ts" } },
    { type: "tool_call_update", toolCallId: "a", status: "in_progress", title: "Edit a.ts" },
    { type: "tool_call_update", toolCallId: "a", status: "completed", content: [{ type: "diff", path: "/repo/src/a.ts", newText: "x" }] },
  ]);
  expect(calls.byRef.get("c-a")).toMatchObject({
    kind: "edit",
    title: "Edit a.ts",
    status: "completed",
    diffs: [{ path: "/repo/src/a.ts", newText: "x" }],
  });
  expect(calls.byRef.get("c-a")?.diffs[0].oldText).toBeUndefined();
});

test("an update for a call nobody started changes nothing", () => {
  const before = noCalls();
  const after = applyCall(before, { session: "s", seq: 1, ts: 0,event: { type: "tool_call_update", toolCallId: "ghost", status: "failed" } });
  expect(after).toBe(before);
});

test("changes to a file add up to one when each starts where the one before ended", () => {
  expect(chainedTexts([])).toBeUndefined();
  expect(
    chainedTexts([
      { path: "a", oldText: "1", newText: "2" },
      { path: "a", oldText: "2", newText: "3" },
    ]),
  ).toEqual({ oldText: "1", newText: "3" });
  expect(chainedTexts([{ path: "a", newText: "2" }])).toEqual({ oldText: "", newText: "2" });
  expect(
    chainedTexts([
      { path: "a", oldText: "1", newText: "2" },
      { path: "a", oldText: "x", newText: "3" },
    ]),
  ).toBeUndefined();
});

test("the daemon's notices about apps connecting and the agent moving are left out of the chat, other notices stay", () => {
  const notice = (ref: string, words: string): ViewItem => ({ ref, kind: "notice", component: text(words) });
  expect(isAppNotice(notice("n2", "grove connected (v0): "))).toBe(true);
  expect(isAppNotice(notice("n3", "now in grove cwd=/repo"))).toBe(true);
  expect(isAppNotice(notice("n1", "note"))).toBe(false);
  expect(isAppNotice({ ref: "u1", kind: "user", component: text("grove connected (v0)") })).toBe(false);
});
