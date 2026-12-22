// The `reviewThreads` service: the review threads of the pull request the shown worktree's branch
// belongs to, drawn as cards under their lines in the editor. The service reads the threads
// through `gh`, keeps them, and puts a block of blank rows under each thread's line; the cards
// themselves are drawn by `ThreadLayer.svelte` over those rows. Replying to a thread and resolving
// it write to GitHub, so each asks for a confirmation in the card first. State is plain fields with
// a change signal, never `$state`.

import { Service, type Context } from "@neoworks/extension-system";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { BranchPull } from "../github/client";
import type { ReviewThread, ThreadComment } from "../github/model";
import type { DocumentEvent, EditorService } from "../editor/service";
import {
  THREADS_SOURCE,
  threadCount,
  threadDecorations,
  threadRows,
  threadsByPath,
  type Interaction,
} from "./model";

declare module "@neoworks/extension-system" {
  interface Context {
    reviewThreads: ReviewThreadsService;
  }
}

/** What the service reads and writes of GitHub. */
export interface ThreadsClient {
  /** The pull request the branch checked out in a directory belongs to, or null when it has none. */
  findPullOfBranch(directory: string): Promise<BranchPull | null>;
  fetchThreads(repo: string, number: number): Promise<ReviewThread[]>;
  replyToThread(threadId: string, body: string): Promise<ThreadComment>;
  setThreadResolved(threadId: string, resolved: boolean): Promise<boolean>;
}

/** What the service needs to know about worktrees. */
export interface ThreadsWorkspace {
  selectedWorktree(): { path: string } | null;
  /** Calls the listener when another worktree is selected; returns the call that stops it. */
  onSelectionChange(listener: () => void): () => void;
}

/** How long the threads are trusted before opening a file reads them again. */
const STALE_AFTER_MS = 30_000;

/** A thread with the write in progress on it, as its card draws it. */
export interface ThreadCard {
  thread: ReviewThread;
  interaction: Interaction | null;
  rows: number;
}

/** How the reading of the threads stands. */
export type ThreadsStatus = "idle" | "loading" | "ready" | "error";

export class ReviewThreadsService extends Service {
  private pull: BranchPull | null = null;
  private worktreePath: string | null = null;
  private loaded: ReviewThread[] = [];
  private state: ThreadsStatus = "idle";
  private failure = "";
  private interaction: Interaction | null = null;
  private lastRead = 0;
  /** The work in progress, which the next piece waits for. */
  private working: Promise<void> = Promise.resolve();
  /** The decorations last put on each document, as text, so an unchanged drawing is not sent again. */
  private drawn = new Map<number, string>();
  private changes: ChangeSignal = createChangeSignal();

  constructor(
    ctx: Context,
    private editor: EditorService,
    private workspace: ThreadsWorkspace,
    private client: ThreadsClient,
    private now: () => number = Date.now,
  ) {
    super(ctx, "reviewThreads");
    ctx.effect(() => editor.onDocumentEvent((event) => this.onDocument(event)), "reviewThreads.documents");
    ctx.effect(() => workspace.onSelectionChange(() => this.enqueue(() => this.read())), "reviewThreads.selection");
    this.enqueue(() => this.read());
  }

  /** The pull request whose threads are shown, or null. Reactive. */
  pullShown(): BranchPull | null {
    this.changes.track();
    return this.pull;
  }

  /** How the reading stands. Reactive. */
  status(): ThreadsStatus {
    this.changes.track();
    return this.state;
  }

  /** Why the last reading failed, empty otherwise. Reactive. */
  failureMessage(): string {
    this.changes.track();
    return this.failure;
  }

  /** What the status line says about the threads: how many, or why there are none. Reactive. */
  summary(): string {
    this.changes.track();
    if (this.state === "error") {
      return this.failure;
    }
    if (this.pull === null) {
      return "The branch checked out here has no pull request.";
    }
    return `${threadCount(this.loaded.length)} on ${this.pull.repo}#${this.pull.number}`;
  }

  /** Every thread read, in the order GitHub lists them. Reactive. */
  threads(): readonly ReviewThread[] {
    this.changes.track();
    return this.loaded;
  }

  /** A thread with the write in progress on it, or null when it is gone. Reactive. */
  cardOf(threadId: string): ThreadCard | null {
    this.changes.track();
    const thread = this.loaded.find((candidate) => candidate.id === threadId);
    if (thread === undefined) {
      return null;
    }
    let active: Interaction | null = null;
    if (this.interaction !== null && this.interaction.threadId === threadId) {
      active = this.interaction;
    }
    return { thread, interaction: active, rows: threadRows(thread, active) };
  }

  /** Reads the pull request of the shown worktree's branch and its threads again, then draws them. */
  refresh(): Promise<void> {
    this.enqueue(() => this.read());
    return this.working;
  }

  /** Resolves once the work queued so far is done, such as after an event that asked for a reading. */
  settled(): Promise<void> {
    return this.working;
  }

  /** Opens the reply's input under a thread. */
  startReply(threadId: string): void {
    this.setInteraction({ threadId, step: "reply", text: "", resolve: false, running: false, message: "" });
  }

  /** Remembers what the reply says as it is typed. */
  setReplyText(text: string): void {
    const current = this.interaction;
    if (current === null || current.step !== "reply") {
      return;
    }
    this.interaction = { ...current, text };
  }

  /** Asks for a confirmation before the reply is posted. An empty reply asks for nothing. */
  askToPostReply(): void {
    const current = this.interaction;
    if (current === null || current.step !== "reply" || current.text.trim() === "") {
      return;
    }
    this.setInteraction({ ...current, step: "confirm-reply", message: "" });
  }

  /** Asks for a confirmation before a thread is resolved, or opened again when it is resolved. */
  askToResolve(threadId: string): void {
    const thread = this.loaded.find((candidate) => candidate.id === threadId);
    if (thread === undefined) {
      return;
    }
    this.setInteraction({ threadId, step: "confirm-resolve", text: "", resolve: !thread.resolved, running: false, message: "" });
  }

  /** Goes back one step: from a confirmation of a reply to the reply, and otherwise to the plain card. */
  cancel(): void {
    const current = this.interaction;
    if (current === null || current.running) {
      return;
    }
    if (current.step === "confirm-reply") {
      this.setInteraction({ ...current, step: "reply", message: "" });
      return;
    }
    this.setInteraction(null);
  }

  /** Sends the write that was confirmed and folds GitHub's answer into the thread. */
  async confirm(): Promise<void> {
    const current = this.interaction;
    if (current === null || current.running || current.step === "reply") {
      return;
    }
    this.setInteraction({ ...current, running: true, message: "" });
    try {
      await this.send(current);
      this.setInteraction(null);
    } catch (error) {
      this.setInteraction({ ...current, running: false, message: describeError(error) });
    }
  }

  /** Runs a confirmed write against GitHub and puts what came back into the thread. */
  private async send(current: Interaction): Promise<void> {
    if (current.step === "confirm-reply") {
      const comment = await this.client.replyToThread(current.threadId, current.text.trim());
      this.changeThread(current.threadId, (thread) => ({ ...thread, comments: [...thread.comments, comment] }));
      return;
    }
    const resolved = await this.client.setThreadResolved(current.threadId, current.resolve);
    this.changeThread(current.threadId, (thread) => ({ ...thread, resolved }));
  }

  /** Replaces one thread with what a change makes of it. */
  private changeThread(threadId: string, change: (thread: ReviewThread) => ReviewThread): void {
    this.loaded = this.loaded.map((thread) => {
      if (thread.id === threadId) {
        return change(thread);
      }
      return thread;
    });
  }

  /** Sets what the card under way shows, and draws again. */
  private setInteraction(interaction: Interaction | null): void {
    this.interaction = interaction;
    this.changed();
  }

  /** Tells readers something changed and draws again. */
  private changed(): void {
    this.changes.notify();
    this.enqueue(() => this.draw());
  }

  /** Runs a piece of work after the one before it. */
  private enqueue(work: () => Promise<void>): void {
    this.working = this.working.then(work).catch((error) => {
      this.ctx.logger.warn(`reviewThreads: ${describeError(error)}`);
    });
  }

  /** Reacts to something that happened to a document. */
  private onDocument(event: DocumentEvent): void {
    if (event.type === "opened" || event.type === "moved") {
      // A reading that found no worktree, as at start-up before one is shown, is tried again.
      if (this.state !== "ready" || this.now() - this.lastRead > STALE_AFTER_MS) {
        this.enqueue(() => this.read());
        return;
      }
      this.enqueue(() => this.draw());
      return;
    }
    if (event.type === "closed") {
      this.drawn.delete(event.id);
    }
  }

  /** Reads the pull request of the shown worktree's branch and its threads. */
  private async read(): Promise<void> {
    this.lastRead = this.now();
    const worktree = this.workspace.selectedWorktree();
    if (worktree === null) {
      await this.reset(null, null, "idle", "");
      return;
    }
    this.state = "loading";
    this.changes.notify();
    try {
      const pull = await this.client.findPullOfBranch(worktree.path);
      if (pull === null) {
        await this.reset(worktree.path, null, "ready", "");
        return;
      }
      const threads = await this.client.fetchThreads(pull.repo, pull.number);
      this.worktreePath = worktree.path;
      this.pull = pull;
      this.loaded = threads;
      this.state = "ready";
      this.failure = "";
    } catch (error) {
      await this.reset(worktree.path, null, "error", describeError(error));
      return;
    }
    this.interaction = null;
    this.changes.notify();
    await this.draw();
  }

  /** Drops what was read, taking the cards off every file. */
  private async reset(worktreePath: string | null, pull: BranchPull | null, state: ThreadsStatus, failure: string): Promise<void> {
    this.worktreePath = worktreePath;
    this.pull = pull;
    this.loaded = [];
    this.interaction = null;
    this.state = state;
    this.failure = failure;
    this.changes.notify();
    await this.draw();
  }

  /** Puts the blocks of room for the cards on every open file that has threads, and takes them off the others. */
  private async draw(): Promise<void> {
    const byPath = threadsByPath(this.loaded);
    for (const buffer of this.editor.buffers()) {
      if (buffer.path === "") {
        continue;
      }
      const decorations = threadDecorations(this.threadsOf(byPath, buffer.path), this.interaction);
      const json = JSON.stringify(decorations);
      const before = this.drawn.get(buffer.id);
      if (before === json || (before === undefined && decorations.length === 0)) {
        continue;
      }
      this.drawn.set(buffer.id, json);
      await this.editor.setDecorations(buffer.path, THREADS_SOURCE, decorations).catch((error) => {
        this.ctx.logger.warn(`reviewThreads: could not draw the threads: ${describeError(error)}`);
      });
    }
  }

  /** The threads on a file, by its absolute path; none when it is outside the worktree the threads were read for. */
  private threadsOf(byPath: Map<string, ReviewThread[]>, absolutePath: string): ReviewThread[] {
    if (this.worktreePath === null || !absolutePath.startsWith(`${this.worktreePath}/`)) {
      return [];
    }
    const found = byPath.get(absolutePath.slice(this.worktreePath.length + 1));
    if (found === undefined) {
      return [];
    }
    return found;
  }
}

/** An error as the sentence to show for it. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
