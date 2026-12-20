// The `github` service: what the GitHub panes show and how they move between a list and an item.
//
// A pane's place (which list, which filter, which item) is kept in the layout's pane state, so it
// is saved with the layout and a split of a GitHub pane starts where its source was. What was read
// from GitHub for it is kept here, in a record per pane, with a change signal; state is plain
// fields, never `$state`. Writes (a comment, closing or reopening) are asked for first and run
// once the pane confirms; the answer is folded into the record, so the page changes only where
// the write did.
//
// Other plugins show an item with `ctx.github.openItem({ repo, number, kind })`.

import { Service, type Context } from "@neoworks/extension-system";
import type { RepoInfo, Worktree } from "../../../src/shared/types";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import { GithubClient, GithubError } from "./client";
import {
  searchQuery,
  type Check,
  type Comment,
  type FailureKind,
  type ItemDetail,
  type ItemKind,
  type ItemSummary,
  type ListFilter,
  type PullDetail,
  type PullFile,
  type Review,
  type ReviewEvent,
  type ReviewLineComment,
} from "./model";

declare module "@neoworks/extension-system" {
  interface Context {
    github: GithubService;
  }
}

/** The pane type of the GitHub pane, the key of its entry in the `main` slot. */
export const GITHUB_PANE_TYPE = "github";

/** The key a GitHub pane keeps its place under in the layout's pane state. */
const STATE_KEY = "github";

/** Where a GitHub pane is: a list, or one item. */
export interface GithubPlace {
  /** `owner/name` the pane reads, or null for the open folder's own repository. */
  repo: string | null;
  view: "list" | "item";
  /** Which list the pane shows, and which one `back` returns to. */
  listKind: ItemKind;
  filter: ListFilter;
  /** The text the list was searched for. */
  search: string;
  /** The item shown when `view` is "item". */
  item: { kind: ItemKind; number: number } | null;
}

/** A load that is under way, done, or failed. */
export type LoadStatus = "loading" | "ready" | "error";

/** What a list holds. */
export interface ListLoad {
  status: LoadStatus;
  items: ItemSummary[];
  /** How many items matched in all, which may be more than are listed. */
  total: number;
  message: string;
}

/** A comment written on lines of the open folder's changes, which a review can be made of. */
export interface ReviewDraftComment {
  id: string;
  /** The file, from the worktree's root. */
  path: string;
  /** The first and last row of the lines commented on, counted from zero. */
  startRow: number;
  endRow: number;
  /** The text of those lines when the comment was written. */
  quoted: readonly string[];
  text: string;
  /** Whether the lines it was written on can no longer be found in the file. */
  outdated: boolean;
}

/** Where the service reads the local comments a review is made of, and where it gives them back once GitHub has them. */
export interface ReviewDrafts {
  /** The comments written in a worktree, in the order they were written. Reactive. */
  commentsIn(worktreePath: string): readonly ReviewDraftComment[];
  /** Deletes comments of a worktree, such as the ones a submitted review took. */
  discard(worktreePath: string, ids: readonly string[]): Promise<void>;
}

/** The review a pull request's page offers to submit: what it would carry, and whether it can be submitted at all. */
export interface ReviewView {
  /** Whether the page is a pull request that is still open, with a source for local comments. */
  available: boolean;
  /** The local comments the review would carry. Empty when the open folder is another repository. */
  comments: readonly ReviewDraftComment[];
}

/** A write the pane has asked for and is waiting for the person to confirm. */
export type PendingWrite =
  | { kind: "comment"; body: string }
  | { kind: "state"; state: "open" | "closed" }
  | {
      kind: "review";
      event: ReviewEvent;
      body: string;
      /** The commit the line comments are on: the pull request's head. */
      commitId: string;
      /** The worktree the line comments were written in. */
      worktreePath: string;
      comments: ReviewLineComment[];
      /** How many local comments stay out because their lines are not as the pull request's head has them. */
      leftOut: number;
    };

/** Where an item's writes stand: what waits for a confirmation, whether one is running, and why the last failed. */
export interface WriteState {
  pending: PendingWrite | null;
  running: boolean;
  /** The sentence for the last write that failed, empty otherwise. */
  message: string;
}

/** What an item's page holds; the parts after `detail` are read once the head of the page is up. */
export interface ItemLoad {
  status: LoadStatus;
  message: string;
  detail: ItemDetail | PullDetail | null;
  /** Whether the comments, files, reviews and checks have been read. */
  extras: LoadStatus;
  extrasMessage: string;
  comments: Comment[];
  files: PullFile[];
  reviews: Review[];
  checks: Check[];
  /** The comment being written, kept here so it survives the pane redrawing. */
  draft: string;
  /** What the review being written says as a whole, kept here for the same reason. */
  reviewBody: string;
  write: WriteState;
}

/** Why GitHub cannot be read at all, which the pane shows in place of its content. */
export interface Failure {
  kind: FailureKind;
  message: string;
}

/** How checking out the shown pull request stands: not asked, under way, done, or refused with a sentence. */
export interface CheckoutState {
  status: "idle" | "running" | "done" | "error";
  /** What to tell the person once it is done or refused. */
  message: string;
}

/** Everything a pane's view draws. */
export interface GithubView {
  place: GithubPlace;
  /** The repository being read, once known. */
  repo: string | null;
  /** Set while nothing can be shown: `gh` missing, not logged in, no remote. */
  failure: Failure | null;
  list: ListLoad;
  item: ItemLoad;
  /**
   * Whether the page can offer to check the pull request out, and how that stands. The same
   * state tells how reviewing it in a worktree of its own stands, since only one of the two runs at a time.
   */
  checkout: CheckoutState & { available: boolean; reviewAvailable: boolean };
  /** The paths of the pull request's files marked as viewed, when it is the one being reviewed in the shown worktree; else null. */
  viewed: ReadonlySet<string> | null;
  /** What the pull request has since the person last finished reviewing it, or null when they never did, or it has nothing new. */
  since: { commits: number; reviewed: string } | null;
  /** What submitting a review would carry. */
  review: ReviewView;
}

/** What the service needs to know about the open folder. */
export interface GithubWorkspace {
  selectedWorktree(): Worktree | null;
  repo(): RepoInfo | null;
  onSelectionChange(listener: (worktree: Worktree | null) => void): () => void;
}

/** What the service needs from the layout. */
export interface GithubLayout {
  readonly focusedLeafId: string;
  leafIds(): string[];
  paneTypeOf(leafId: string): string | undefined;
  paneState(leafId: string): Record<string, unknown>;
  setPaneState(leafId: string, patch: Record<string, unknown>): void;
  splitFocused(direction: "row" | "column", paneTypeId?: string): void;
  focus(leafId: string): void;
  onPaneClosed(listener: (leafId: string) => void): () => void;
}

/** What the service needs to show a pull request's file. */
export interface GithubDiffs {
  /** Shows how a file differs from a text, drawn over the file in an editor. */
  showInEditor(path: string, base: { text: string; label: string }): Promise<boolean>;
  /** Shows how two texts differ in a diff tab. */
  openTexts(name: string, oldText: string, newText: string, label: string): Promise<string | null>;
  /** A file as HEAD has it in the checked out repository. */
  headText(path: string): Promise<{ exists: boolean; text: string }>;
}

/** What the service needs to check a pull request out in the open folder. */
export interface GithubCheckout {
  /** Checks the pull request's branch out in the shown worktree; resolves to the branch it is on, and rejects with the reason when refused. */
  checkoutPullRequest(number: number): Promise<string>;
}

/** What the service needs to review a pull request in a worktree of its own. */
export interface GithubReview {
  /** Opens the pull request in its own worktree; resolves to the worktree's name, and rejects with the reason when refused. */
  reviewPullRequest(number: number): Promise<string>;
  /** The paths of the files marked as viewed when the pull request is the one reviewed in the shown worktree, else null. Reactive. */
  viewedPathsOfPull(number: number): ReadonlySet<string> | null;
  /** Marks a file of that review as viewed, or takes the mark away. */
  setViewed(path: string, viewed: boolean): void;
  /** How many commits the pull request has, up to `headSha`, since its review was last finished; null when it never was. */
  newOnPull(number: number, headSha: string): Promise<{ commits: number; reviewed: string } | null>;
  /** Opens the pull request's review worktree at its latest commit, showing only what is new since the review was last finished; resolves to the worktree's name. */
  reviewSinceLastReview(number: number): Promise<string>;
}

/** What the service asks of the app beyond its own plugins. */
export interface GithubDeps {
  client: GithubClient;
  workspace: GithubWorkspace;
  layout: GithubLayout;
  diffs: GithubDiffs;
  /** Opens an address in the system's browser. */
  openUrl(url: string): void;
  /** Checks a pull request out; without it the page has no "Check out" button. */
  checkout?: GithubCheckout;
  /** Reviews a pull request in a worktree of its own; without it the page has no "Review" button. */
  review?: GithubReview;
}

/** A pane's loads, and the counters that tell a load that was overtaken. */
interface PaneRecord {
  list: ListLoad;
  item: ItemLoad;
  listGeneration: number;
  itemGeneration: number;
  /** The repository the pane resolved for its place, when it reads the open folder's. */
  repo: string | null;
  failure: Failure | null;
  /** How checking out the pane's pull request stands. */
  checkout: CheckoutState;
  /** What the pane's pull request has since its review was last finished; null when that is not known or there is nothing. */
  since: { commits: number; reviewed: string } | null;
}

/** A pull request that has not been checked out. */
function idleCheckout(): CheckoutState {
  return { status: "idle", message: "" };
}

/** A list that has not been read. */
function emptyList(): ListLoad {
  return { status: "loading", items: [], total: 0, message: "" };
}

/** An item that has not been read. */
function emptyItem(): ItemLoad {
  return {
    status: "loading",
    message: "",
    detail: null,
    extras: "loading",
    extrasMessage: "",
    comments: [],
    files: [],
    reviews: [],
    checks: [],
    draft: "",
    reviewBody: "",
    write: { pending: null, running: false, message: "" },
  };
}

/** The place a new pane starts at: open issues. */
export function initialPlace(repo: string | null): GithubPlace {
  return { repo, view: "list", listKind: "issue", filter: { state: "open", mine: false }, search: "", item: null };
}

/** Whether a comment's quoted lines are the lines of a file at the rows the comment names. */
function quotesMatch(lines: readonly string[], comment: ReviewDraftComment): boolean {
  if (comment.endRow >= lines.length) {
    return false;
  }
  for (let offset = 0; offset < comment.quoted.length; offset += 1) {
    if (lines[comment.startRow + offset] !== comment.quoted[offset]) {
      return false;
    }
  }
  return true;
}

/** The sentence for an error that is not a `GithubError`. */
function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export class GithubService extends Service {
  private records = new Map<string, PaneRecord>();
  private changes: ChangeSignal = createChangeSignal();
  /** The panes whose search box was asked to take the keyboard and has not yet. */
  private focusPending = new Set<string>();
  /** The repository of the open folder, once `gh` has said which it is. */
  private folderRepo: { directory: string; repo: string } | null = null;
  /** The read of a folder's repository under way, with the folder it is for. */
  private resolving: { directory: string; repo: Promise<string> } | null = null;
  /** Where the comments written in the editor come from, once the review-comments plugin has said. */
  private reviewDrafts: ReviewDrafts | null = null;

  constructor(
    ctx: Context,
    private deps: GithubDeps,
  ) {
    super(ctx, "github");
    ctx.effect(() => deps.layout.onPaneClosed((leafId) => this.forget(leafId)), "github.paneClosed");
    ctx.effect(
      () =>
        deps.workspace.onSelectionChange(() => {
          void this.folderChanged();
        }),
      "github.selection",
    );
  }

  /** What a pane draws. Reactive. */
  view(leafId: string): GithubView {
    this.changes.track();
    const place = this.placeOf(leafId);
    const record = this.recordOf(leafId);
    const checkout = { ...record.checkout, available: this.canCheckOut(record), reviewAvailable: this.canReview(record) };
    return {
      place,
      repo: this.repoOf(place, record),
      failure: record.failure,
      list: record.list,
      item: record.item,
      checkout,
      viewed: this.viewedOf(record),
      since: record.since,
      review: this.reviewViewOf(record),
    };
  }

  /** Marks a file of the pull request a pane shows as viewed, or takes the mark away, when that pull request is being reviewed. */
  toggleViewed(leafId: string, path: string): void {
    const record = this.recordOf(leafId);
    const viewed = this.viewedOf(record);
    if (this.deps.review === undefined || viewed === null) {
      return;
    }
    this.deps.review.setViewed(path, !viewed.has(path));
  }

  /** The viewed files of the pull request a pane shows, when it is the one under review. */
  private viewedOf(record: PaneRecord): ReadonlySet<string> | null {
    const detail = record.item.detail;
    if (this.deps.review === undefined || detail === null || detail.kind !== "pull") {
      return null;
    }
    return this.deps.review.viewedPathsOfPull(detail.number);
  }

  /** Where the local comments a review is made of come from, until the returned call is made. */
  useReviewDrafts(source: ReviewDrafts): () => void {
    this.reviewDrafts = source;
    this.changes.notify();
    return () => {
      if (this.reviewDrafts === source) {
        this.reviewDrafts = null;
        this.changes.notify();
      }
    };
  }

  /** The review the shown page would submit: available for an open pull request, carrying the open folder's comments when it is the same repository. */
  private reviewViewOf(record: PaneRecord): ReviewView {
    const detail = record.item.detail;
    const source = this.reviewDrafts;
    if (source === null || detail === null || detail.kind !== "pull" || detail.state !== "open") {
      return { available: false, comments: [] };
    }
    const worktree = this.deps.workspace.selectedWorktree();
    const folder = this.folderRepo;
    if (worktree === null || folder === null || folder.repo.toLowerCase() !== detail.repo.toLowerCase()) {
      return { available: true, comments: [] };
    }
    return { available: true, comments: source.commentsIn(worktree.path) };
  }

  /** The title of a GitHub pane. Reactive. */
  paneTitle(leafId: string): string {
    this.changes.track();
    const place = this.placeOf(leafId);
    if (place.view === "item" && place.item !== null) {
      return `#${place.item.number}`;
    }
    if (place.listKind === "pull") {
      return "Pull requests";
    }
    return "Issues";
  }

  /** Whether a pane's search box was asked to take the keyboard and has not yet. Reactive. */
  focusRequested(leafId: string): boolean {
    this.changes.track();
    return this.focusPending.has(leafId);
  }

  /** The pane's search box has taken the keyboard, so the request is done. */
  focusServed(leafId: string): void {
    this.focusPending.delete(leafId);
    this.changes.notify();
  }

  /** Shows a list in a GitHub pane, opening one when there is none. */
  async openList(kind: ItemKind): Promise<string | null> {
    const leafId = this.paneFor();
    if (leafId === null) {
      return null;
    }
    this.place(leafId, { ...this.placeOf(leafId), view: "list", listKind: kind, item: null });
    this.deps.layout.focus(leafId);
    await this.loadList(leafId);
    return leafId;
  }

  /**
   * Shows an issue or a pull request in a GitHub pane. `repo` is `owner/name`, or null for the
   * open folder's own; `kind` null looks up whether the number is an issue or a pull request.
   * Resolves to the pane, or null when none could be made.
   */
  async openItem(request: { repo: string | null; number: number; kind: ItemKind | null }): Promise<string | null> {
    const leafId = this.paneFor();
    if (leafId === null) {
      return null;
    }
    this.deps.layout.focus(leafId);
    await this.showReference(leafId, request);
    return leafId;
  }

  /** Shows an issue or a pull request in a given GitHub pane, as `openItem` describes. */
  async showReference(leafId: string, request: { repo: string | null; number: number; kind: ItemKind | null }): Promise<void> {
    let kind: ItemKind = "issue";
    if (request.kind !== null) {
      kind = request.kind;
    }
    this.place(leafId, { ...this.placeOf(leafId), repo: request.repo, view: "item", item: { kind, number: request.number } });
    await this.loadItem(leafId, request.kind === null);
  }

  /** Makes the search box of the focused GitHub pane (a new one when there is none) take the keyboard. */
  async focusSearch(): Promise<void> {
    const leafId = this.paneFor();
    if (leafId === null) {
      return;
    }
    this.deps.layout.focus(leafId);
    // The box is only in the list's toolbar, so a pane on an item goes back to its list.
    if (this.placeOf(leafId).view === "item") {
      this.place(leafId, { ...this.placeOf(leafId), view: "list", item: null });
    }
    this.focusPending.add(leafId);
    this.changes.notify();
    await this.ensureLoaded(leafId);
  }

  /** Reads what a pane shows if it has not, such as a pane restored with the layout. */
  async ensureLoaded(leafId: string): Promise<void> {
    const record = this.recordOf(leafId);
    const place = this.placeOf(leafId);
    if (place.view === "item" && record.itemGeneration === 0) {
      await this.loadItem(leafId, false);
      return;
    }
    if (place.view === "list" && record.listGeneration === 0) {
      await this.loadList(leafId);
    }
  }

  /** Changes which list a pane shows. */
  async setListKind(leafId: string, kind: ItemKind): Promise<void> {
    this.place(leafId, { ...this.placeOf(leafId), view: "list", listKind: kind, item: null });
    await this.loadList(leafId);
  }

  /** Changes a pane's filters and reads the list again. */
  async setFilter(leafId: string, filter: ListFilter): Promise<void> {
    this.place(leafId, { ...this.placeOf(leafId), filter });
    await this.loadList(leafId);
  }

  /** Searches a pane's list for text, with GitHub's own search syntax. */
  async setSearch(leafId: string, search: string): Promise<void> {
    this.place(leafId, { ...this.placeOf(leafId), search });
    await this.loadList(leafId);
  }

  /** Shows an item of the pane's list. */
  async showItem(leafId: string, summary: ItemSummary): Promise<void> {
    const current = this.placeOf(leafId);
    this.place(leafId, { ...current, view: "item", item: { kind: summary.kind, number: summary.number } });
    await this.loadItem(leafId, false);
  }

  /** Goes from an item back to the list it was opened from. */
  async back(leafId: string): Promise<void> {
    const current = this.placeOf(leafId);
    this.place(leafId, { ...current, view: "list", item: null });
    const record = this.recordOf(leafId);
    if (record.listGeneration === 0) {
      await this.loadList(leafId);
    }
    this.changes.notify();
  }

  /** Reads what the pane shows again, such as after logging in. */
  async reload(leafId: string): Promise<void> {
    this.deps.client.forgetAccess();
    this.folderRepo = null;
    const place = this.placeOf(leafId);
    if (place.view === "item" && place.item !== null) {
      await this.loadItem(leafId, false);
      return;
    }
    await this.loadList(leafId);
  }

  /** Opens the shown item's page in the browser. */
  openInBrowser(leafId: string): void {
    const detail = this.recordOf(leafId).item.detail;
    if (detail !== null && detail.url !== "") {
      this.deps.openUrl(detail.url);
    }
  }

  /**
   * Shows one file of the pull request a pane shows. When the open folder has that repository at
   * the pull request's head, the file's diff tab shows its changes;
   * otherwise a diff tab shows the two versions, since the file here is not the pull request's.
   */
  async openFile(leafId: string, file: PullFile): Promise<void> {
    const record = this.recordOf(leafId);
    const detail = record.item.detail;
    if (detail === null || detail.kind !== "pull") {
      return;
    }
    const pull = detail as PullDetail;
    try {
      await this.showPullFile(pull, file);
    } catch (error) {
      record.item.extrasMessage = describe(error);
      this.changes.notify();
    }
  }

  /** Keeps what is being written in the comment box. */
  setDraft(leafId: string, text: string): void {
    const record = this.recordOf(leafId);
    record.item = { ...record.item, draft: text };
    this.changes.notify();
  }

  /** Asks the pane to confirm posting the draft as a comment; nothing is sent until `confirmWrite`. */
  askToComment(leafId: string): void {
    const draft = this.recordOf(leafId).item.draft;
    if (draft.trim() === "") {
      return;
    }
    this.ask(leafId, { kind: "comment", body: draft });
  }

  /** Keeps what is being written as the review's own text. */
  setReviewBody(leafId: string, text: string): void {
    const record = this.recordOf(leafId);
    record.item = { ...record.item, reviewBody: text };
    this.changes.notify();
  }

  /**
   * Asks the pane to confirm submitting a review of the shown pull request: what it decides, what
   * it says, and the open folder's comments on lines that are as the pull request's head has
   * them. Nothing is sent until `confirmWrite`. A review that would say nothing is refused with
   * the reason in the write's message.
   */
  async askToReview(leafId: string, event: ReviewEvent): Promise<void> {
    const record = this.recordOf(leafId);
    const detail = record.item.detail;
    if (detail === null || detail.kind !== "pull" || record.item.write.running) {
      return;
    }
    const pull = detail as PullDetail;
    const generation = record.itemGeneration;
    const body = record.item.reviewBody.trim();
    try {
      const { comments, worktreePath, leftOut } = await this.commentsForReview(pull);
      if (generation !== record.itemGeneration) {
        return;
      }
      if (event !== "APPROVE" && body === "" && comments.length === 0) {
        this.setWrite(record, { pending: null, running: false, message: this.emptyReviewSentence(leftOut) });
        return;
      }
      this.setWrite(record, {
        pending: { kind: "review", event, body, commitId: pull.headSha, worktreePath, comments, leftOut },
        running: false,
        message: "",
      });
    } catch (error) {
      if (generation === record.itemGeneration) {
        this.setWrite(record, { pending: null, running: false, message: this.failureOf(error).message });
      }
    }
  }

  /** Asks the pane to confirm closing or reopening the shown item; nothing is sent until `confirmWrite`. */
  askToSetState(leafId: string, state: "open" | "closed"): void {
    this.ask(leafId, { kind: "state", state });
  }

  /** Drops the write that waited for a confirmation, and the message of one that failed. */
  cancelWrite(leafId: string): void {
    const record = this.recordOf(leafId);
    if (record.item.write.running) {
      return;
    }
    this.setWrite(record, { pending: null, running: false, message: "" });
  }

  /** Sends the write that was asked for and folds GitHub's answer into the page, leaving the rest of it as it was. */
  async confirmWrite(leafId: string): Promise<void> {
    const record = this.recordOf(leafId);
    const { pending, running } = record.item.write;
    const detail = record.item.detail;
    if (pending === null || running || detail === null) {
      return;
    }
    const generation = record.itemGeneration;
    this.setWrite(record, { pending, running: true, message: "" });
    try {
      await this.send(record, detail, pending);
    } catch (error) {
      if (generation !== record.itemGeneration) {
        return;
      }
      this.setWrite(record, { pending: null, running: false, message: this.failureOf(error).message });
    }
  }

  /** Puts a write up for confirmation, unless one is already running. */
  private ask(leafId: string, pending: PendingWrite): void {
    const record = this.recordOf(leafId);
    if (record.item.write.running || record.item.detail === null) {
      return;
    }
    this.setWrite(record, { pending, running: false, message: "" });
  }

  /** Replaces the write state of a pane's item and tells the views. */
  private setWrite(record: PaneRecord, write: WriteState): void {
    record.item = { ...record.item, write };
    this.changes.notify();
  }

  /** Runs one confirmed write against GitHub and folds the result into the record. */
  private async send(record: PaneRecord, detail: ItemDetail | PullDetail, pending: PendingWrite): Promise<void> {
    const generation = record.itemGeneration;
    const idle: WriteState = { pending: null, running: false, message: "" };
    if (pending.kind === "comment") {
      const comment = await this.deps.client.postComment(detail.repo, detail.number, pending.body);
      if (generation !== record.itemGeneration) {
        return;
      }
      this.foldComment(record, comment, pending.body, idle);
      return;
    }
    if (pending.kind === "review") {
      const { commitId, event, body, comments } = pending;
      const review = await this.deps.client.submitReview(detail.repo, detail.number, { commitId, event, body, comments });
      await this.releaseSentComments(pending);
      if (generation !== record.itemGeneration) {
        return;
      }
      this.foldReview(record, review, pending.body, idle);
      return;
    }
    const updated = await this.deps.client.setItemState(detail.repo, detail.number, pending.state);
    if (generation !== record.itemGeneration) {
      return;
    }
    this.foldState(record, updated, idle);
  }

  /** Adds a posted comment to the page and to the list's count, and empties the box if it still holds what was sent. */
  private foldComment(record: PaneRecord, comment: Comment, sent: string, write: WriteState): void {
    const item = record.item;
    if (item.detail === null) {
      return;
    }
    let draft = item.draft;
    if (draft === sent) {
      draft = "";
    }
    const detail = { ...item.detail, comments: item.detail.comments + 1 };
    record.item = { ...item, detail, comments: [...item.comments, comment], draft, write };
    this.updateListRow(record, detail.number, (row) => ({ ...row, comments: row.comments + 1 }));
    this.changes.notify();
  }

  /** Adds a submitted review to the page, and empties the review's text if it still holds what was sent. */
  private foldReview(record: PaneRecord, review: Review, sent: string, write: WriteState): void {
    const item = record.item;
    let reviewBody = item.reviewBody;
    if (reviewBody.trim() === sent) {
      reviewBody = "";
    }
    record.item = { ...item, reviews: [...item.reviews, review], reviewBody, write };
    this.changes.notify();
  }

  /** Deletes the local comments a submitted review carried, now that GitHub has them. */
  private async releaseSentComments(sent: Extract<PendingWrite, { kind: "review" }>): Promise<void> {
    const source = this.reviewDrafts;
    if (source === null || sent.comments.length === 0) {
      return;
    }
    await source.discard(sent.worktreePath, sent.comments.map((comment) => comment.id));
  }

  /**
   * The open folder's comments that a review of this pull request can carry. A comment goes only
   * when the pull request's head has the lines it quotes at the place it names, since GitHub
   * places it by line number and a worktree that is behind, ahead or edited would put it on the
   * wrong lines. The others stay local and are counted.
   */
  private async commentsForReview(pull: PullDetail): Promise<{ comments: ReviewLineComment[]; worktreePath: string; leftOut: number }> {
    const source = this.reviewDrafts;
    const worktree = this.deps.workspace.selectedWorktree();
    if (source === null || worktree === null) {
      return { comments: [], worktreePath: "", leftOut: 0 };
    }
    const folder = await this.folderRepository();
    if (folder.toLowerCase() !== pull.repo.toLowerCase()) {
      return { comments: [], worktreePath: worktree.path, leftOut: 0 };
    }
    const comments: ReviewLineComment[] = [];
    const headLines = new Map<string, string[]>();
    let leftOut = 0;
    for (const local of source.commentsIn(worktree.path)) {
      let lines = headLines.get(local.path);
      if (lines === undefined) {
        lines = (await this.deps.client.fetchFileText(pull.repo, local.path, pull.headSha)).split("\n");
        headLines.set(local.path, lines);
      }
      if (local.outdated || !quotesMatch(lines, local)) {
        leftOut += 1;
        continue;
      }
      comments.push({ id: local.id, path: local.path, startLine: local.startRow + 1, line: local.endRow + 1, body: local.text });
    }
    return { comments, worktreePath: worktree.path, leftOut };
  }

  /** Why a comment or request-changes review with nothing to say is refused. */
  private emptyReviewSentence(leftOut: number): string {
    if (leftOut === 1) {
      return "Your comment is not on lines the pull request's head has, so it cannot go with this review. Check the pull request out, or write something to say.";
    }
    if (leftOut > 1) {
      return "Your comments are not on lines the pull request's head has, so none can go with this review. Check the pull request out, or write something to say.";
    }
    return "Write what you think of it, or comment on some lines, before submitting.";
  }

  /** Takes the state GitHub gives for an item after a close or reopen into the page and the list's row. */
  private foldState(record: PaneRecord, updated: ItemDetail, write: WriteState): void {
    const item = record.item;
    if (item.detail === null) {
      return;
    }
    const detail = { ...item.detail, state: updated.state, updatedAt: updated.updatedAt };
    record.item = { ...item, detail, write };
    this.updateListRow(record, detail.number, (row) => ({ ...row, state: updated.state, updatedAt: updated.updatedAt }));
    this.changes.notify();
  }

  /** Changes the row of the list that shows an item, when the list has it. */
  private updateListRow(record: PaneRecord, number: number, change: (row: ItemSummary) => ItemSummary): void {
    const rows = record.list.items.map((row) => {
      if (row.number === number) {
        return change(row);
      }
      return row;
    });
    record.list = { ...record.list, items: rows };
  }

  /** Whether the pane shows a pull request that can be checked out: there is something to check it out with, and it is read. */
  private canCheckOut(record: PaneRecord): boolean {
    const detail = record.item.detail;
    return this.deps.checkout !== undefined && detail !== null && detail.kind === "pull";
  }

  /**
   * Checks out the pull request a pane shows, in the open folder's shown worktree. It is refused,
   * with the reason in `view(leafId).checkout.message`, when the open folder is another
   * repository than the pull request's or has changes that are not committed.
   */
  async checkOutPullRequest(leafId: string): Promise<void> {
    const record = this.recordOf(leafId);
    const detail = record.item.detail;
    const checkout = this.deps.checkout;
    if (checkout === undefined || detail === null || detail.kind !== "pull" || record.checkout.status === "running") {
      return;
    }
    record.checkout = { status: "running", message: `Checking out #${detail.number}…` };
    this.changes.notify();
    try {
      await this.requireFolderRepository(detail.repo);
      const branch = await checkout.checkoutPullRequest(detail.number);
      record.checkout = { status: "done", message: `Checked out ${branch}` };
    } catch (error) {
      record.checkout = { status: "error", message: describe(error) };
    }
    this.changes.notify();
  }

  /** Whether the pane shows a pull request that can be reviewed in a worktree of its own. */
  private canReview(record: PaneRecord): boolean {
    const detail = record.item.detail;
    return this.deps.review !== undefined && detail !== null && detail.kind === "pull";
  }

  /**
   * Opens the pull request a pane shows in a worktree of its own and shows that worktree, so the
   * branch being worked on is left as it is. It is refused, with the reason in
   * `view(leafId).checkout.message`, when the open folder is another repository than the pull request's.
   */
  async reviewPullRequest(leafId: string): Promise<void> {
    const record = this.recordOf(leafId);
    const detail = record.item.detail;
    const review = this.deps.review;
    if (review === undefined || detail === null || detail.kind !== "pull" || record.checkout.status === "running") {
      return;
    }
    record.checkout = { status: "running", message: `Opening #${detail.number} for review…` };
    this.changes.notify();
    try {
      await this.requireFolderRepository(detail.repo);
      const name = await review.reviewPullRequest(detail.number);
      record.checkout = { status: "done", message: `Reviewing #${detail.number} in ${name}` };
    } catch (error) {
      record.checkout = { status: "error", message: describe(error) };
    }
    this.changes.notify();
  }

  /** Throws a sentence for the person unless the open folder is the repository `repo`. */
  private async requireFolderRepository(repo: string): Promise<void> {
    const folder = await this.folderRepository();
    if (folder.toLowerCase() === repo.toLowerCase()) {
      return;
    }
    throw new Error(`This pull request is in ${repo}, but the open folder is ${folder}. Open a clone of ${repo} to check it out.`);
  }

  /** The place a pane is at, from its pane state. */
  private placeOf(leafId: string): GithubPlace {
    const stored = this.deps.layout.paneState(leafId)[STATE_KEY];
    if (typeof stored === "object" && stored !== null) {
      return { ...initialPlace(null), ...(stored as Partial<GithubPlace>) };
    }
    return initialPlace(null);
  }

  /** Records where a pane is. */
  private place(leafId: string, place: GithubPlace): void {
    this.deps.layout.setPaneState(leafId, { [STATE_KEY]: place });
    this.changes.notify();
  }

  /** The record of a pane, made when it has none. */
  private recordOf(leafId: string): PaneRecord {
    const known = this.records.get(leafId);
    if (known !== undefined) {
      return known;
    }
    const made: PaneRecord = {
      list: emptyList(),
      item: emptyItem(),
      listGeneration: 0,
      itemGeneration: 0,
      repo: null,
      failure: null,
      checkout: idleCheckout(),
      since: null,
    };
    this.records.set(leafId, made);
    return made;
  }

  /** Drops what a closed pane held. */
  private forget(leafId: string): void {
    this.records.delete(leafId);
  }

  /** The repository a place reads: its own, else the one resolved for the open folder. */
  private repoOf(place: GithubPlace, record: PaneRecord): string | null {
    if (place.repo !== null) {
      return place.repo;
    }
    return record.repo;
  }

  /** The pane GitHub things go to: the focused GitHub pane, else the first, else a new one split off the focused pane. */
  private paneFor(): string | null {
    const layout = this.deps.layout;
    const ids = layout.leafIds().filter((leafId) => layout.paneTypeOf(leafId) === GITHUB_PANE_TYPE);
    if (ids.includes(layout.focusedLeafId)) {
      return layout.focusedLeafId;
    }
    if (ids.length > 0) {
      return ids[0];
    }
    layout.splitFocused("row", GITHUB_PANE_TYPE);
    const created = layout.focusedLeafId;
    if (layout.paneTypeOf(created) !== GITHUB_PANE_TYPE) {
      return null;
    }
    return created;
  }

  /** The repository of the open folder, asked of `gh` once per folder. */
  private async folderRepository(): Promise<string> {
    const worktree = this.deps.workspace.selectedWorktree();
    const repoInfo = this.deps.workspace.repo();
    let directory = "";
    if (worktree !== null) {
      directory = worktree.path;
    } else if (repoInfo !== null) {
      directory = repoInfo.path;
    }
    if (directory === "") {
      throw new GithubError("noRemote", "Open a folder to see its issues and pull requests.");
    }
    if (this.folderRepo !== null && this.folderRepo.directory === directory) {
      return this.folderRepo.repo;
    }
    // A read still under way for the folder open before is not this folder's answer.
    let resolving = this.resolving;
    if (resolving === null || resolving.directory !== directory) {
      const started = { directory, repo: this.deps.client.resolveRepo(directory) };
      this.resolving = started;
      resolving = started;
      void started.repo
        .finally(() => {
          if (this.resolving === started) {
            this.resolving = null;
          }
        })
        .catch(() => {});
    }
    const repo = await resolving.repo;
    this.folderRepo = { directory, repo };
    return repo;
  }

  /**
   * Points the panes that follow the open folder at its repository once another folder is
   * opened: a pane that showed another repository goes back to the list and reads it again.
   * Panes that name their own repository stay where they are.
   */
  private async folderChanged(): Promise<void> {
    this.folderRepo = null;
    let repo: string | null = null;
    try {
      repo = await this.folderRepository();
    } catch {
      // Each pane reads the failure for itself when it loads its list.
    }
    for (const leafId of this.followingPanes()) {
      if (repo !== null && this.recordOf(leafId).repo === repo) {
        continue;
      }
      this.place(leafId, { ...this.placeOf(leafId), view: "list", item: null });
      void this.loadList(leafId);
    }
  }

  /** The GitHub panes that read the open folder's repository rather than one of their own. */
  private followingPanes(): string[] {
    const layout = this.deps.layout;
    return layout
      .leafIds()
      .filter((leafId) => layout.paneTypeOf(leafId) === GITHUB_PANE_TYPE && this.placeOf(leafId).repo === null);
  }

  /** The repository a pane reads, resolved into its record, or the failure that stops it. */
  private async resolveRepo(leafId: string): Promise<string | null> {
    const record = this.recordOf(leafId);
    const place = this.placeOf(leafId);
    try {
      if (place.repo !== null) {
        await this.deps.client.checkAccess();
        record.failure = null;
        return place.repo;
      }
      const repo = await this.folderRepository();
      record.repo = repo;
      record.failure = null;
      return repo;
    } catch (error) {
      record.failure = this.failureOf(error);
      this.changes.notify();
      return null;
    }
  }

  /** A failure as the pane shows it. */
  private failureOf(error: unknown): Failure {
    if (error instanceof GithubError) {
      return { kind: error.kind, message: error.message };
    }
    return { kind: "failed", message: describe(error) };
  }

  /** Reads the list a pane's place asks for. A newer read replaces one still under way. */
  private async loadList(leafId: string): Promise<void> {
    const record = this.recordOf(leafId);
    record.listGeneration += 1;
    const generation = record.listGeneration;
    record.list = { ...record.list, status: "loading", message: "" };
    this.changes.notify();
    const repo = await this.resolveRepo(leafId);
    if (repo === null || generation !== record.listGeneration) {
      return;
    }
    const place = this.placeOf(leafId);
    try {
      const result = await this.deps.client.search(searchQuery(repo, place.listKind, place.filter, place.search));
      if (generation !== record.listGeneration) {
        return;
      }
      record.list = { status: "ready", items: result.items, total: result.total, message: "" };
    } catch (error) {
      if (generation !== record.listGeneration) {
        return;
      }
      record.list = { status: "error", items: [], total: 0, message: this.failureOf(error).message };
    }
    this.changes.notify();
  }

  /** Reads the item a pane's place names, the head of its page first and the rest after. */
  private async loadItem(leafId: string, kindUnknown: boolean): Promise<void> {
    const record = this.recordOf(leafId);
    record.itemGeneration += 1;
    const generation = record.itemGeneration;
    record.item = emptyItem();
    record.checkout = idleCheckout();
    record.since = null;
    this.changes.notify();
    const repo = await this.resolveRepo(leafId);
    const target = this.placeOf(leafId).item;
    if (repo === null || target === null || generation !== record.itemGeneration) {
      return;
    }
    try {
      const detail = await this.fetchDetail(repo, target.kind, target.number, kindUnknown);
      if (generation !== record.itemGeneration) {
        return;
      }
      this.place(leafId, { ...this.placeOf(leafId), item: { kind: detail.kind, number: detail.number } });
      record.item = { ...emptyItem(), status: "ready", detail };
      this.changes.notify();
      void this.loadSince(record, generation, detail);
      await this.loadExtras(leafId, generation, detail);
    } catch (error) {
      if (generation !== record.itemGeneration) {
        return;
      }
      record.item = { ...emptyItem(), status: "error", message: this.failureOf(error).message };
      this.changes.notify();
    }
  }

  /**
   * For a pull request, finds out how many commits it has since its review was last finished,
   * which the page says once it is known. It does not hold up the rest of the page: counting may
   * have to fetch the pull request's head.
   */
  private async loadSince(record: PaneRecord, generation: number, detail: ItemDetail | PullDetail): Promise<void> {
    const review = this.deps.review;
    if (review === undefined || detail.kind !== "pull") {
      return;
    }
    let found: { commits: number; reviewed: string } | null = null;
    try {
      found = await review.newOnPull(detail.number, (detail as PullDetail).headSha);
    } catch {
      return;
    }
    if (generation !== record.itemGeneration || found === null || found.commits === 0) {
      return;
    }
    record.since = found;
    this.changes.notify();
  }

  /**
   * Opens the pull request a pane shows in its review worktree at its latest commit, showing only
   * what changed since the review was last finished there. Refused, with the reason in
   * `view(leafId).checkout.message`, for another repository than the open folder's.
   */
  async reviewSinceLastReview(leafId: string): Promise<void> {
    const record = this.recordOf(leafId);
    const detail = record.item.detail;
    const review = this.deps.review;
    if (review === undefined || detail === null || detail.kind !== "pull" || record.checkout.status === "running") {
      return;
    }
    record.checkout = { status: "running", message: `Opening what is new in #${detail.number}…` };
    this.changes.notify();
    try {
      await this.requireFolderRepository(detail.repo);
      const name = await review.reviewSinceLastReview(detail.number);
      record.checkout = { status: "done", message: `Showing what changed in #${detail.number} since your last review, in ${name}` };
      record.since = null;
    } catch (error) {
      record.checkout = { status: "error", message: describe(error) };
    }
    this.changes.notify();
  }

  /** The head of an item's page; a number of unknown kind is looked up as an issue first, which says if it is a pull request. */
  private async fetchDetail(repo: string, kind: ItemKind, number: number, kindUnknown: boolean): Promise<ItemDetail | PullDetail> {
    let resolvedKind = kind;
    if (kindUnknown) {
      resolvedKind = await this.deps.client.kindOf(repo, number);
    }
    if (resolvedKind === "pull") {
      return this.deps.client.fetchPull(repo, number);
    }
    return this.deps.client.fetchIssue(repo, number);
  }

  /** Reads the comments of an item and, for a pull request, its files, reviews and checks. */
  private async loadExtras(leafId: string, generation: number, detail: ItemDetail | PullDetail): Promise<void> {
    const record = this.recordOf(leafId);
    const client = this.deps.client;
    const isPull = detail.kind === "pull";
    const pull = detail as PullDetail;
    const [comments, files, reviews, checks] = await Promise.allSettled([
      client.fetchComments(detail.repo, detail.number),
      this.whenPull(isPull, () => client.fetchFiles(detail.repo, detail.number)),
      this.whenPull(isPull, () => client.fetchReviews(detail.repo, detail.number)),
      this.whenPull(isPull, () => client.fetchChecks(detail.repo, pull.headSha)),
    ]);
    if (generation !== record.itemGeneration) {
      return;
    }
    const failed = [comments, files, reviews, checks].find((outcome) => outcome.status === "rejected");
    const item = record.item;
    item.comments = this.settled(comments, []);
    item.files = this.settled(files, []);
    item.reviews = this.settled(reviews, []);
    item.checks = this.settled(checks, []);
    item.extras = "ready";
    if (failed !== undefined && failed.status === "rejected") {
      item.extras = "error";
      item.extrasMessage = this.failureOf(failed.reason).message;
    }
    this.changes.notify();
  }

  /** Runs a read only for a pull request; an issue has nothing to read and gets an empty list. */
  private async whenPull<Value>(isPull: boolean, read: () => Promise<Value[]>): Promise<Value[]> {
    if (!isPull) {
      return [];
    }
    return read();
  }

  /** What a settled read gave, or the fallback when it failed. */
  private settled<Value>(outcome: PromiseSettledResult<Value>, fallback: Value): Value {
    if (outcome.status === "fulfilled") {
      return outcome.value;
    }
    return fallback;
  }

  /** Opens one file of a pull request, as `openFile` describes. */
  private async showPullFile(pull: PullDetail, file: PullFile): Promise<void> {
    const client = this.deps.client;
    const base = await client.fetchMergeBase(pull.repo, pull.baseSha, pull.headSha);
    let oldText = "";
    if (file.status !== "added") {
      oldText = await client.fetchFileText(pull.repo, this.oldPathOf(file), base);
    }
    let newText = "";
    if (file.status !== "removed") {
      newText = await client.fetchFileText(pull.repo, file.path, pull.headSha);
    }
    const label = `#${pull.number} base`;
    if (await this.isCheckedOut(pull, file, newText)) {
      const path = `${this.folderPath()}/${file.path}`;
      if (await this.deps.diffs.showInEditor(path, { text: oldText, label })) {
        return;
      }
    }
    await this.deps.diffs.openTexts(file.path, oldText, newText, label);
  }

  /** The path a file had before the pull request. */
  private oldPathOf(file: PullFile): string {
    if (file.previousPath !== null) {
      return file.previousPath;
    }
    return file.path;
  }

  /** The directory of the open folder's worktree, or an empty string. */
  private folderPath(): string {
    const worktree = this.deps.workspace.selectedWorktree();
    if (worktree !== null) {
      return worktree.path;
    }
    const repoInfo = this.deps.workspace.repo();
    if (repoInfo !== null) {
      return repoInfo.path;
    }
    return "";
  }

  /** Whether the open folder is this pull request's repository with the file as the pull request's head has it. */
  private async isCheckedOut(pull: PullDetail, file: PullFile, newText: string): Promise<boolean> {
    if (file.status === "removed") {
      return false;
    }
    let folder: string;
    try {
      folder = await this.folderRepository();
    } catch {
      return false;
    }
    if (folder !== pull.repo) {
      return false;
    }
    const here = await this.deps.diffs.headText(`${this.folderPath()}/${file.path}`);
    return here.exists && here.text === newText;
  }
}
