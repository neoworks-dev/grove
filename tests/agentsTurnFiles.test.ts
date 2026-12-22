// The daemon's list of the files a turn changed, read into a card's rows, and where it sits in the chat.
import { expect, test } from "bun:test";
import type { Component, ViewItem } from "@suite/protocol/types";
import { buildRows } from "../plugins/agents/chat/rows";
import { emptyTimeline } from "../plugins/agents/chat/timeline";
import { turnFilesOf } from "../plugins/agents/chat/turnFiles";

const text = (value: string, code = false): Component => ({
  type: "text",
  blocks: [{ type: "paragraph", spans: [{ text: value, code }] }],
});

/** One row as the daemon writes it: the path, its counts and a Revert. */
const fileRow = (path: string, counts: string, seq = 7, fullPath = path): Component => ({
  type: "row",
  gap: "s",
  children: [text(path, true), text(counts), { type: "button", label: "Revert", action: "neo.revert", args: { turn: seq, path: fullPath } }],
});

const turnFiles = (ref: string, children: Component[]): ViewItem => ({
  ref,
  kind: "tool",
  label: "changed 2 files +3 −1",
  state: "done",
  component: { type: "stack", gap: "s", children },
});

test("the daemon's list of changed files reads as files with their counts and Revert", () => {
  const list = turnFilesOf(turnFiles("f7", [fileRow("src/a.ts", "+2 −1"), fileRow("src/b.ts", "new · +1")]));
  expect(list).toEqual({
    label: "changed 2 files +3 −1",
    files: [
      { path: "src/a.ts", fullPath: "src/a.ts", counts: "+2 −1", revert: { action: "neo.revert", args: { turn: 7, path: "src/a.ts" } } },
      { path: "src/b.ts", fullPath: "src/b.ts", counts: "new · +1", revert: { action: "neo.revert", args: { turn: 7, path: "src/b.ts" } } },
    ],
  });
});

test("a file is opened by the whole path, not the two parts the daemon shows", () => {
  const list = turnFilesOf(turnFiles("f7", [fileRow("agents/service.ts", "+1 −0", 7, "/w/plugins/agents/service.ts")]));
  expect(list?.files[0].path).toBe("agents/service.ts");
  expect(list?.files[0].fullPath).toBe("/w/plugins/agents/service.ts");
});

test("anything else, or a list shaped otherwise, is not read as one", () => {
  expect(turnFilesOf(turnFiles("c-1", [fileRow("a", "+1 −0")]))).toBeUndefined();
  expect(turnFilesOf(turnFiles("f7", [text("odd")]))).toBeUndefined();
  expect(turnFilesOf({ ...turnFiles("f7", []), component: text("x") })).toBeUndefined();
});

test("the list is a row of its own after the reply, and stays when the turn folds", () => {
  const user: ViewItem = { ref: "u1", kind: "user", component: text("do it") };
  const call: ViewItem = { ref: "c-a", kind: "tool", label: "bash: a", state: "done", component: { type: "code", code: "" } };
  const reply: ViewItem = { ref: "m-end", kind: "agent", component: text("done") };
  const files = turnFiles("f9", [fileRow("a.ts", "+1 −0")]);
  const rows = buildRows({ items: [user, call, reply, files], timeline: emptyTimeline(), cwd: "/w", running: false, isOpen: () => false });
  expect(rows.map((row) => row.kind)).toEqual(["item", "fold", "message", "files"]);
});
