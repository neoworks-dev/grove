// The files the agent and its guests changed this session, from the diffs of their tool calls,
// tagged by who changed them. The explorer marks them for the session last shown.
// Plain functions, so they are tested without a window. Ported from neoworks-harness apps/gui
// (plugins/files/files.ts).

import type { SessionEventRecord } from "@suite/protocol/types";

/** A file an agent changed this session. */
export interface Touched {
  /** As the tool's diff names it, usually absolute. */
  path: string;
  /** Who changed it: "agent" (the session's own), "claude"... */
  tags: readonly string[];
}

/** What the session's events have said about files so far. */
export interface Touches {
  /** Tool call id to the guest that made the call (absent: the session's own agent). */
  toolAgents: Readonly<Record<string, string | undefined>>;
  touched: readonly Touched[];
}

export const NO_TOUCHES: Touches = { toolAgents: {}, touched: [] };

/** The tag a file gets from the agent that changed it: the guest's name, else `agent`. */
const OWN_AGENT_TAG = "agent";

/** The files with `path` touched once more by `tag`. */
function touch(touched: readonly Touched[], path: string, tag: string): Touched[] {
  const at = touched.findIndex((entry) => entry.path === path);
  if (at < 0) {
    return [...touched, { path, tags: [tag] }];
  }
  return touched.map((entry, index) => {
    if (index !== at || entry.tags.includes(tag)) {
      return entry;
    }
    return { ...entry, tags: [...entry.tags, tag] };
  });
}

/**
 * The touches after one more event of the session: diffs in tool call updates name the files.
 * Returns the same object when the event touches nothing.
 */
export function applyTouch(state: Touches, record: SessionEventRecord): Touches {
  const { event } = record;
  if (event.type === "tool_call") {
    if (state.toolAgents[event.toolCallId] === event.agent) {
      return state;
    }
    return { ...state, toolAgents: { ...state.toolAgents, [event.toolCallId]: event.agent } };
  }
  if (event.type !== "tool_call_update" || event.content === undefined) {
    return state;
  }
  let touched = state.touched;
  let tag = state.toolAgents[event.toolCallId];
  if (tag === undefined) {
    tag = OWN_AGENT_TAG;
  }
  for (const content of event.content) {
    if (content.type === "diff" && content.path !== "") {
      touched = touch(touched, content.path, tag);
    }
  }
  if (touched === state.touched) {
    return state;
  }
  return { ...state, touched };
}

/** A path a tool's diff names, made absolute against the session's directory when it is relative. */
export function absoluteTouchPath(directory: string, path: string): string {
  if (path.startsWith("/")) {
    return path;
  }
  let relative = path;
  if (relative.startsWith("./")) {
    relative = relative.slice(2);
  }
  return `${directory.replace(/\/+$/, "")}/${relative}`;
}
