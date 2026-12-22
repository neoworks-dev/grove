// What a session's events say beyond its chat: whether it runs and with which approvals, the
// plans of its agents, the files they touched and the subagents working for it. One fold over the
// event log, which the daemon replays from the start whenever a session is followed.

import type { SessionEventRecord, TodoItem } from "@suite/protocol/types";
import { applyBackground, noBackground, type Background } from "./background";
import { applyCall, noCalls, type Calls } from "./calls";
import { applyEditQuestion, type EditQuestions } from "./editQuestions";
import { NO_TOUCHES, applyTouch, type Touches } from "./files";
import { applyPlan, type PlanList } from "./plan";
import { applyStatusEvent, initialStatus, type SessionStatus } from "./status";
import type { OfferedCommand } from "./slashCommands";
import { applyAgentEvent, type AgentRow } from "./subagents";
import { applyRecord, emptyTimeline, refOf, type Timeline } from "./chat/timeline";

export class SessionFacts {
  status: SessionStatus = initialStatus();
  plans: readonly PlanList[] = [];
  touches: Touches = NO_TOUCHES;
  agents: readonly AgentRow[] = [];
  calls: Calls = noCalls();
  /** The refs of the chat notices that announce a setting change (`n<seq>`, as the daemon names them). */
  settingNotices: ReadonlySet<string> = new Set();
  /** The slash commands each harness listed (`commands_available`), by harness name; the latest listing replaces the earlier. */
  harnessCommands: ReadonlyMap<string, readonly OfferedCommand[]> = new Map();
  /** The shared todo list, as the newest `todos` event left it. */
  todos: readonly TodoItem[] = [];
  /** The commands the agents ran, and the ones that went to the background. */
  background: Background = noBackground();
  /** The edits the agent asks about that wait for an answer, by request id. */
  editQuestions: EditQuestions = new Map();
  /** When each chat item happened, how each turn ended, and what each tool call was. */
  timeline: Timeline = emptyTimeline();
  private lastSeq = 0;

  /**
   * Folds one more event in. An event that is not after the last one means the log is being
   * replayed, so the fold starts over. Returns whether anything it keeps changed.
   */
  apply(record: SessionEventRecord): boolean {
    const before = [this.status, this.plans, this.touches, this.agents, this.calls, this.settingNotices, this.harnessCommands, this.todos, this.background, this.editQuestions];
    if (record.seq <= this.lastSeq) {
      this.reset();
    }
    this.lastSeq = record.seq;
    this.status = applyStatusEvent(this.status, record);
    if (record.event.type === "plan") {
      this.plans = applyPlan(this.plans, record.event);
    }
    this.touches = applyTouch(this.touches, record);
    this.agents = applyAgentEvent(this.agents, record);
    this.calls = applyCall(this.calls, record);
    if (record.event.type === "setting_changed") {
      this.settingNotices = new Set([...this.settingNotices, `n${record.seq}`]);
    }
    if (record.event.type === "commands_available") {
      this.harnessCommands = new Map(this.harnessCommands).set(record.event.harness, record.event.commands);
    }
    this.background = applyBackground(this.background, record);
    this.editQuestions = applyEditQuestion(this.editQuestions, record);
    if (record.event.type === "todos") {
      this.todos = record.event.items;
    }
    const after = [this.status, this.plans, this.touches, this.agents, this.calls, this.settingNotices, this.harnessCommands, this.todos, this.background, this.editQuestions];
    const timelineChanged = this.applyTimeline(record);
    return timelineChanged || before.some((value, index) => value !== after[index]);
  }

  /**
   * Folds an event into the timeline when it says something the timeline keeps. Its maps are
   * changed in place, as a session has thousands of events, and the new object around them is
   * what tells readers it changed.
   */
  private applyTimeline(record: SessionEventRecord): boolean {
    const event = record.event;
    const turnEvent = event.type === "user_message" || event.type === "turn_ended";
    const ref = refOf(event, record.seq);
    if (!turnEvent && ref === undefined) {
      return false;
    }
    // A streamed chunk of a reply or thought only stamps when it was written: the view's own patch
    // redraws the chat, so the stamp is kept in place without a change of its own.
    const chunk = event.type === "agent_message_chunk" || event.type === "agent_thought_chunk";
    if (chunk) {
      applyRecord(this.timeline, record);
      return false;
    }
    this.timeline = { ...applyRecord(this.timeline, record) };
    return true;
  }

  /** Forgets everything, as when the log starts over. */
  reset(): void {
    this.status = initialStatus();
    this.plans = [];
    this.touches = NO_TOUCHES;
    this.agents = [];
    this.calls = noCalls();
    this.settingNotices = new Set();
    this.harnessCommands = new Map();
    this.todos = [];
    this.background = noBackground();
    this.editQuestions = new Map();
    this.timeline = emptyTimeline();
    this.lastSeq = 0;
  }
}
