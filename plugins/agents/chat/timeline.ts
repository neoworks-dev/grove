// What the session's events say about the chat's items that the items themselves do not: when
// each happened, which turn it belongs to and how that ended, and the tool calls' kind and input.
// Items carry none of it, so the session folds the events into a timeline and the chat looks the
// rest up by the item's `ref`. Ported from neo-gui (neoworks-harness apps/gui, transcript/timeline.ts).
// Plain functions, so they are tested without a window.

import type { SessionEvent, SessionEventRecord, StopReason, ToolKind } from "@suite/protocol/types";

/** When an item first and last had something to say, in Unix milliseconds. */
export interface Stamp {
  first: number;
  last: number;
}

/** What the harness said about a tool call besides its title. */
export interface ToolFacts {
  kind?: ToolKind;
  tool?: string;
  rawInput?: unknown;
  /** The guest that made the call; its title carries the name as a prefix. */
  agent?: string;
}

/** One turn: from a user's message to the end of what the agent did for it. */
export interface TurnInfo {
  startedAt: number;
  endedAt?: number;
  stopReason?: StopReason;
  error?: string;
  /** The ref of the notice a turn that did not end normally leaves in the chat. */
  noticeRef?: string;
}

export interface Timeline {
  stamps: Map<string, Stamp>;
  facts: Map<string, ToolFacts>;
  /** By the ref of the turn's user message. */
  turns: Map<string, TurnInfo>;
  /** The turn that has not ended yet. */
  current?: string;
}

/** A timeline no event has gone into yet. */
export function emptyTimeline(): Timeline {
  return { stamps: new Map(), facts: new Map(), turns: new Map() };
}

/** The ref the daemon gives the chat item an event draws or changes (daemon/src/view/session-view.ts). */
export function refOf(event: SessionEvent, seq: number): string | undefined {
  switch (event.type) {
    case "user_message":
      return `u${seq}`;
    case "agent_message_chunk":
      return `m-${event.messageId}`;
    case "agent_thought_chunk":
      return `t-${event.messageId}`;
    case "tool_call":
    case "tool_call_update":
      return `c-${event.toolCallId}`;
    case "plan":
      if (event.agent === undefined) {
        return "plan";
      }
      return `plan-${event.agent}`;
    case "permission_request":
    case "permission_resolved":
      return `p-${event.id}`;
    case "choice":
    case "choice_made":
      return `q-${event.id}`;
    default:
      return undefined;
  }
}

/** Notes when the item an event draws first and last had something to say. */
function stampItem(timeline: Timeline, ref: string, timestamp: number): void {
  const stamp = timeline.stamps.get(ref);
  if (stamp === undefined) {
    timeline.stamps.set(ref, { first: timestamp, last: timestamp });
    return;
  }
  stamp.last = timestamp;
}

/** Closes the turn that is running with how it ended. */
function endTurn(timeline: Timeline, record: SessionEventRecord): void {
  const { event, seq, ts } = record;
  if (event.type !== "turn_ended" || timeline.current === undefined) {
    return;
  }
  const turn = timeline.turns.get(timeline.current);
  if (turn === undefined) {
    return;
  }
  turn.endedAt = ts;
  turn.stopReason = event.stopReason;
  if (event.error !== undefined) {
    turn.error = event.error;
  }
  if (event.stopReason !== "end_turn") {
    turn.noticeRef = `e${seq}`;
  }
  timeline.current = undefined;
}

/** Keeps what an update says about a tool call's tool and input. */
function updateFacts(timeline: Timeline, event: SessionEvent): void {
  if (event.type !== "tool_call_update") {
    return;
  }
  const facts = timeline.facts.get(`c-${event.toolCallId}`);
  if (facts === undefined) {
    return;
  }
  if (event.tool !== undefined) {
    facts.tool = event.tool;
  }
  if (event.rawInput !== undefined) {
    facts.rawInput = event.rawInput;
  }
}

/** The timeline after one more event. Changes `timeline` in place and returns it. */
export function applyRecord(timeline: Timeline, record: SessionEventRecord): Timeline {
  const { event, seq, ts } = record;
  const ref = refOf(event, seq);
  if (ref !== undefined) {
    stampItem(timeline, ref, ts);
  }
  if (event.type === "user_message") {
    timeline.turns.set(`u${seq}`, { startedAt: ts });
    timeline.current = `u${seq}`;
  } else if (event.type === "turn_ended") {
    endTurn(timeline, record);
  } else if (event.type === "tool_call") {
    timeline.facts.set(`c-${event.toolCallId}`, {
      kind: event.kind,
      tool: event.tool,
      rawInput: event.rawInput,
      agent: event.agent,
    });
  } else if (event.type === "tool_call_update") {
    updateFacts(timeline, event);
  }
  return timeline;
}
