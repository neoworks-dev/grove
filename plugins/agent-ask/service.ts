// The `agentAsk` service: a question to the agent about the selected lines of a file or its diff,
// typed in an input drawn under them and sent at once with the lines quoted, where review comments
// wait to be sent together. The service owns the question and the blank block the input sits in; `AskLayer.svelte` draws the input.
// State is plain fields with a change signal, never `$state`.

import { Service, type Context } from "@neoworks/extension-system";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import { viewIdOf, type Decoration, type EditorService, type TabKind } from "../editor/service";
import { DRAFT_ROWS, quoteRows, selectionRows, type RowRange } from "../review-comments/model";
import type { ReviewPanes, ReviewSender, ReviewWorktrees } from "../review-comments/service";
import { askMessage } from "./model";

declare module "@neoworks/extension-system" {
  interface Context {
    agentAsk: AgentAskService;
  }
}

/** The key of the block the input sits in. */
export const ASK_BLOCK_KEY = "ask";

/** Where the service tells the person why a question could not be asked or sent. */
export interface AskNotices {
  tell(text: string): void;
}

/** The question being typed. */
interface Question {
  leafId: string;
  /** Whether the pane shows the file or its diff, whose view the input's block goes on. */
  kind: TabKind;
  documentId: number;
  worktreePath: string;
  path: string;
  range: RowRange;
  quoted: string[];
  text: string;
}

export class AgentAskService extends Service {
  private question: Question | null = null;
  /** Whether the input has the keyboard; it only takes the window's keys while it does. */
  private typing = false;
  /** Counts the times the input was asked to take the keyboard back, which the input watches. */
  private focusRequests = 0;
  private changes: ChangeSignal = createChangeSignal();

  constructor(
    ctx: Context,
    private editor: EditorService,
    private panes: ReviewPanes,
    private worktrees: ReviewWorktrees,
    private sender: ReviewSender,
    private notices: AskNotices,
  ) {
    super(ctx, "agentAsk");
  }

  /** Whether the focused pane shows a file, as itself or as its diff, so a question can be asked about its lines. Reactive. */
  canAsk(): boolean {
    const active = this.editor.activeTabIn(this.panes.focusedLeafId);
    if (active === null) {
      return false;
    }
    return active.path !== "";
  }

  /** The lines the open input asks about, when it is in this pane on this document; else null. Reactive. */
  rangeIn(leafId: string, documentId: number): RowRange | null {
    this.changes.track();
    const question = this.question;
    if (question === null || question.leafId !== leafId || question.documentId !== documentId) {
      return null;
    }
    return question.range;
  }

  /** Whether the input is open, which takes the keys. Reactive. */
  isAsking(): boolean {
    this.changes.track();
    return this.question !== null;
  }

  /** Whether the input is open and has the keyboard, so the window's keys are its own. Reactive. */
  isTyping(): boolean {
    this.changes.track();
    return this.question !== null && this.typing;
  }

  /** Whether this pane has the input open while the focus is elsewhere, so Tab goes back to it. Reactive. */
  isLeftIn(leafId: string): boolean {
    this.changes.track();
    if (this.question === null || this.typing) {
      return false;
    }
    return this.question.leafId === leafId;
  }

  /** Whether the focused pane has the input open while the focus is elsewhere. Reactive. */
  isLeftInFocused(): boolean {
    return this.isLeftIn(this.panes.focusedLeafId);
  }

  /** Has the editor leave Tab to the app in a pane whose input the focus left. Returns the call that stops it. */
  passTabToInput(): () => void {
    return this.editor.passTabWhen((leafId) => this.isLeftIn(leafId));
  }

  /** Remembers whether the input has the keyboard, as it gains and loses the focus. */
  setTyping(typing: boolean): void {
    if (this.typing === typing) {
      return;
    }
    this.typing = typing;
    this.changes.notify();
  }

  /** How many times the input was asked to take the keyboard back. Reactive. */
  focusRequest(): number {
    this.changes.track();
    return this.focusRequests;
  }

  /** Gives the open input the keyboard back, after the focus went elsewhere. */
  focusInput(): void {
    if (this.question === null) {
      return;
    }
    this.focusRequests += 1;
    this.changes.notify();
  }

  /** Opens the input under the lines the focused pane's selection covers, or under the cursor's line. */
  async begin(): Promise<void> {
    const leafId = this.panes.focusedLeafId;
    const active = this.editor.activeTabIn(leafId);
    if (active === null || active.path === "") {
      return;
    }
    const worktreePath = this.worktreeOf(active.path);
    if (worktreePath === null) {
      this.notices.tell("This file is not in an open worktree, so no agent works on it.");
      return;
    }
    const range = await this.focusedRange(leafId, active.id);
    if (range === null) {
      return;
    }
    await this.close();
    const lines = (await this.editor.textOf(active.id)).split("\n");
    this.question = {
      leafId,
      kind: active.kind,
      documentId: active.id,
      worktreePath,
      path: active.path.slice(worktreePath.length + 1),
      range,
      quoted: quoteRows(lines, range),
      text: "",
    };
    this.changes.notify();
    await this.drawBlock(this.question);
  }

  /** Remembers what the input says as it is typed. */
  setText(text: string): void {
    if (this.question === null) {
      return;
    }
    this.question = { ...this.question, text };
  }

  /**
   * Sends the question with its lines to the agent working in the file's worktree, and closes the
   * input. Empty text sends nothing; when it cannot be sent the input stays and the reason is told.
   */
  async submit(): Promise<void> {
    const question = this.question;
    if (question === null) {
      return;
    }
    const text = question.text.trim();
    if (text === "") {
      await this.cancel();
      return;
    }
    const absolutePath = `${question.worktreePath}/${question.path}`;
    const sessionId = this.sender.sessionFor(question.worktreePath, [absolutePath]);
    if (sessionId === null) {
      this.notices.tell("There is no agent session to ask. Start one in this worktree first.");
      return;
    }
    const message = askMessage(question.path, question.range, question.quoted, text);
    try {
      await this.sender.send(sessionId, message.text, message.shown);
    } catch (error) {
      this.notices.tell(`Could not ask the agent: ${describeError(error)}`);
      return;
    }
    await this.cancel();
  }

  /** Closes the input without sending, and gives the editor the keyboard back. */
  async cancel(): Promise<void> {
    const question = this.question;
    await this.close();
    if (question !== null) {
      this.editor.focusView(question.leafId);
    }
  }

  /** Drops the question and the block it sat in. */
  private async close(): Promise<void> {
    const question = this.question;
    if (question === null) {
      return;
    }
    this.question = null;
    this.changes.notify();
    await this.editor.setDecorationsOf(question.documentId, sourceOf(question), []).catch(() => {});
  }

  /** The rows the pane's selection covers, or the cursor's row when it has none. */
  private async focusedRange(leafId: string, documentId: number): Promise<RowRange | null> {
    const selection = await this.editor.selectionOf(leafId);
    if (selection !== null) {
      return selectionRows(selection.anchor, selection.head);
    }
    const cursor = this.editor.cursorOf(documentId);
    if (cursor === null) {
      return null;
    }
    return { startRow: cursor.row, endRow: cursor.row };
  }

  /** Reserves blank rows under the question's last line for the input. */
  private async drawBlock(question: Question): Promise<void> {
    const block: Decoration = {
      kind: "block",
      start: { row: question.range.endRow, column: 0 },
      placement: "below",
      lines: new Array<string>(DRAFT_ROWS).fill(""),
      tone: "filler",
      key: ASK_BLOCK_KEY,
    };
    await this.editor.setDecorationsOf(question.documentId, sourceOf(question), [block]).catch((error) => {
      this.ctx.logger.warn(`ask: could not draw the input: ${describeError(error)}`);
    });
  }

  /** The worktree a file is in: the one with the longest root that holds it, or null. */
  private worktreeOf(absolutePath: string): string | null {
    let found: string | null = null;
    for (const root of this.worktrees.paths()) {
      const holds = absolutePath.startsWith(`${root}/`);
      if (holds && (found === null || root.length > found.length)) {
        found = root;
      }
    }
    return found;
  }
}

/** The decoration source of the input's block in the view the question was asked in. */
function sourceOf(question: Question): string {
  return `view:${viewIdOf(question.leafId, question.kind)}:ask`;
}

/** An error as the sentence to show for it. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
