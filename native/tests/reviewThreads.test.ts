import { describe, expect, test } from "bun:test";
import { Context as RootContext, type Context } from "@neoworks/extension-system";
import { GithubClient, type GhAnswer, type GhRunner } from "../plugins/github/client";
import { parseThreads, type ReviewThread } from "../plugins/github/model";
import { EditorService, type Decoration, type DocumentEvent, type DocumentHost, type DocumentSummary } from "../plugins/editor/service";
import { LayoutService } from "../plugins/layout/service";
import {
  COMMENT_LINES,
  THREADS_SOURCE,
  commentLines,
  threadBlockKey,
  threadDecorations,
  threadIdOfBlockKey,
  threadRow,
  threadRows,
  type Interaction,
} from "../plugins/review-threads/model";
import { ReviewThreadsService, type ThreadsClient } from "../plugins/review-threads/service";

const WORKTREE = "/work/repo";

/** A thread of one comment on a line of the pull request's head. */
function thread(id: string, extra: Partial<ReviewThread> = {}): ReviewThread {
  return {
    id,
    path: "src/a.ts",
    line: 3,
    originalLine: 3,
    side: "RIGHT",
    resolved: false,
    outdated: false,
    comments: [{ id: 1, author: "ada", body: "Why?", createdAt: "2026-10-01T00:00:00Z" }],
    ...extra,
  };
}

describe("where a thread hangs", () => {
  test("a thread hangs under its line, counted from zero", () => {
    expect(threadRow(thread("t"))).toBe(2);
  });

  test("an outdated thread hangs under the line it was written on", () => {
    expect(threadRow(thread("t", { line: null, outdated: true, originalLine: 7 }))).toBe(6);
  });

  test("a thread on removed lines has no row in the file as it is", () => {
    expect(threadRow(thread("t", { side: "LEFT" }))).toBeNull();
    expect(threadRow(thread("t", { line: null, originalLine: 0 }))).toBeNull();
  });

  test("block keys round trip, and a key of another kind is not a thread's", () => {
    expect(threadIdOfBlockKey(threadBlockKey("PRRT_1"))).toBe("PRRT_1");
    expect(threadIdOfBlockKey("row:3")).toBeNull();
  });
});

describe("the size of a card", () => {
  const interaction = (step: Interaction["step"], message = ""): Interaction => ({ threadId: "t", step, text: "", resolve: true, running: false, message });

  test("a card takes a header, and for each comment an author line and its text", () => {
    expect(threadRows(thread("t"), null)).toBe(1 + 1 + 1);
    const long = thread("t", { comments: [{ id: 1, author: "ada", body: "one\ntwo\nthree", createdAt: "" }, { id: 2, author: "bob", body: "ok", createdAt: "" }] });
    expect(threadRows(long, null)).toBe(1 + (1 + 3) + (1 + 1));
  });

  test("a reply being written, or confirmed, takes more rows, and a failure one more", () => {
    expect(threadRows(thread("t"), interaction("reply"))).toBe(3 + 4);
    expect(threadRows(thread("t"), interaction("confirm-resolve"))).toBe(3 + 2);
    expect(threadRows(thread("t"), interaction("confirm-reply", "gh: Forbidden"))).toBe(3 + 2 + 1);
  });

  test("a long comment is cut with an ellipsis", () => {
    const body = Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n");
    const lines = commentLines({ id: 1, author: "a", body, createdAt: "" });
    expect(lines).toHaveLength(COMMENT_LINES);
    expect(lines[COMMENT_LINES - 1]).toBe(`line ${COMMENT_LINES - 1}…`);
  });

  test("each thread gets a gutter dot and a block as tall as its card, a resolved one in a quieter tone", () => {
    const decorations = threadDecorations([thread("a"), thread("b", { line: 9, resolved: true })], null);
    expect(decorations).toEqual([
      { kind: "gutter", start: { row: 2, column: 0 }, mark: "dot", tone: "info" },
      { kind: "block", start: { row: 2, column: 0 }, placement: "below", lines: ["", "", ""], tone: "filler", key: "thread:a" },
      { kind: "gutter", start: { row: 8, column: 0 }, mark: "dot", tone: "hint" },
      { kind: "block", start: { row: 8, column: 0 }, placement: "below", lines: ["", "", ""], tone: "filler", key: "thread:b" },
    ]);
  });
});

describe("reading the threads from GitHub's answer", () => {
  test("one object per thread, with its comments in order and a null line when outdated", () => {
    const lines = [
      { id: "T1", resolved: false, outdated: true, path: "src/a.ts", line: null, originalLine: 4, side: "RIGHT", comments: [{ id: 5, body: "hi", createdAt: "t", author: "ada" }] },
    ];
    expect(parseThreads(lines)).toEqual([
      { id: "T1", path: "src/a.ts", line: null, originalLine: 4, side: "RIGHT", resolved: false, outdated: true, comments: [{ id: 5, author: "ada", body: "hi", createdAt: "t" }] },
    ]);
  });
});

/** A host with one document per path, which is all opening needs, and a record of what is drawn. */
class DrawingHost implements DocumentHost {
  documents = new Map<string, DocumentSummary>();
  /** The newest decorations by `id:source`. */
  drawn = new Map<string, Decoration[]>();
  listener: (event: DocumentEvent) => void = () => {};

  async open(path: string): Promise<DocumentSummary> {
    const existing = this.documents.get(path);
    if (existing) {
      return existing;
    }
    const summary = { id: this.documents.size + 1, path, title: path.split("/").pop() as string, dirty: false };
    this.documents.set(path, summary);
    return summary;
  }

  async close(): Promise<void> {}
  async save(): Promise<void> {}
  async setDecorations(id: number, source: string, decorations: Decoration[]): Promise<void> {
    this.drawn.set(`${id}:${source}`, decorations);
  }
  async openText(): Promise<DocumentSummary> {
    throw new Error("not used");
  }
  async text(): Promise<string> {
    return "";
  }
  async setText(): Promise<void> {}
  async reload(): Promise<void> {}
  async sync(): Promise<boolean> {
    return false;
  }

  onEvent(handler: (event: DocumentEvent) => void): () => void {
    this.listener = handler;
    return () => {};
  }
}

/** A client over a fixed pull request that records what was written. */
function fakeClient(threads: ReviewThread[]): ThreadsClient & { replies: [string, string][]; resolutions: [string, boolean][]; reads: number; pull: { repo: string; number: number } | null; refuse: string | null } {
  const client = {
    replies: [] as [string, string][],
    resolutions: [] as [string, boolean][],
    reads: 0,
    pull: { repo: "o/r", number: 9 } as { repo: string; number: number } | null,
    refuse: null as string | null,
    async findPullOfBranch() {
      return client.pull;
    },
    async fetchThreads() {
      client.reads += 1;
      return threads;
    },
    async replyToThread(threadId: string, body: string) {
      if (client.refuse !== null) {
        throw new Error(client.refuse);
      }
      client.replies.push([threadId, body]);
      return { id: 99, author: "me", body, createdAt: "2026-10-02T00:00:00Z" };
    },
    async setThreadResolved(threadId: string, resolved: boolean) {
      if (client.refuse !== null) {
        throw new Error(client.refuse);
      }
      client.resolutions.push([threadId, resolved]);
      return resolved;
    },
  };
  return client;
}

interface Setup {
  editor: EditorService;
  host: DrawingHost;
  client: ReturnType<typeof fakeClient>;
  service: ReviewThreadsService;
  /** What the service sees as the time. */
  clock: { now: number };
  select(path: string | null): void;
}

/** The service over a real editor service, a recording host and a fake client. */
async function setUp(threads: ReviewThread[], worktree: string | null = WORKTREE): Promise<Setup> {
  const root = new RootContext();
  const host = new DrawingHost();
  const client = fakeClient(threads);
  const clock = { now: 1_000_000 };
  let selected: string | null = worktree;
  let selection: () => void = () => {};
  const setup = { host, client, clock } as unknown as Setup;
  await root.plugin({
    name: "threads-test",
    apply(ctx: Context) {
      setup.editor = new EditorService(ctx, host, new LayoutService(ctx, "editor", null));
      setup.service = new ReviewThreadsService(
        ctx,
        setup.editor,
        {
          selectedWorktree: () => (selected === null ? null : { path: selected }),
          onSelectionChange: (listener) => {
            selection = listener;
            return () => {};
          },
        },
        client,
        () => clock.now,
      );
    },
  });
  setup.select = (path) => {
    selected = path;
    selection();
  };
  await setup.service.refresh();
  return setup;
}

describe("showing the threads in the editor", () => {
  test("a file with threads has its blocks drawn once it is open", async () => {
    const setup = await setUp([thread("a"), thread("b", { path: "src/other.ts" })]);
    await setup.editor.openPath(`${WORKTREE}/src/a.ts`);
    await setup.service.refresh();
    expect(setup.host.drawn.get(`1:${THREADS_SOURCE}`)?.map((decoration) => decoration.kind)).toEqual(["gutter", "block"]);
  });

  test("a file outside the worktree, or without threads, gets nothing", async () => {
    const setup = await setUp([thread("a")]);
    await setup.editor.openPath("/elsewhere/src/a.ts");
    await setup.editor.openPath(`${WORKTREE}/src/none.ts`);
    await setup.service.refresh();
    expect(setup.host.drawn.size).toBe(0);
  });

  test("a branch with no pull request shows nothing and says so", async () => {
    const setup = await setUp([thread("a")]);
    await setup.editor.openPath(`${WORKTREE}/src/a.ts`);
    await setup.service.refresh();
    expect(setup.host.drawn.get(`1:${THREADS_SOURCE}`)).toHaveLength(2);
    setup.client.pull = null;
    await setup.service.refresh();
    expect(setup.service.pullShown()).toBeNull();
    expect(setup.host.drawn.get(`1:${THREADS_SOURCE}`)).toEqual([]);
    expect(setup.service.summary()).toContain("no pull request");
  });

  test("opening a file reads the threads again only when the last reading is old", async () => {
    const setup = await setUp([thread("a")]);
    const opened = { type: "opened", summary: { id: 1, path: `${WORKTREE}/src/a.ts`, title: "a.ts", dirty: false } } as const;
    const before = setup.client.reads;
    setup.clock.now += 5_000;
    setup.host.listener(opened);
    await setup.service.settled();
    expect(setup.client.reads).toBe(before);
    setup.clock.now += 60_000;
    setup.host.listener(opened);
    await setup.service.settled();
    expect(setup.client.reads).toBe(before + 1);
  });

  test("showing another worktree reads its pull request", async () => {
    const setup = await setUp([thread("a")]);
    setup.select(null);
    await setup.service.refresh();
    expect(setup.service.threads()).toEqual([]);
    expect(setup.service.pullShown()).toBeNull();
  });
});

describe("replying and resolving", () => {
  test("a reply is asked for first and sent only when confirmed, then it is in the thread", async () => {
    const setup = await setUp([thread("a")]);
    setup.service.startReply("a");
    setup.service.setReplyText("  Because of caching  ");
    setup.service.askToPostReply();
    expect(setup.service.cardOf("a")?.interaction?.step).toBe("confirm-reply");
    expect(setup.client.replies).toEqual([]);
    await setup.service.confirm();
    expect(setup.client.replies).toEqual([["a", "Because of caching"]]);
    const card = setup.service.cardOf("a");
    expect(card?.thread.comments.map((comment) => comment.body)).toEqual(["Why?", "Because of caching"]);
    expect(card?.interaction).toBeNull();
  });

  test("an empty reply asks for nothing, and cancelling a confirmation goes back to the reply with its text", async () => {
    const setup = await setUp([thread("a")]);
    setup.service.startReply("a");
    setup.service.askToPostReply();
    expect(setup.service.cardOf("a")?.interaction?.step).toBe("reply");
    setup.service.setReplyText("hello");
    setup.service.askToPostReply();
    setup.service.cancel();
    expect(setup.service.cardOf("a")?.interaction).toMatchObject({ step: "reply", text: "hello" });
    setup.service.cancel();
    expect(setup.service.cardOf("a")?.interaction).toBeNull();
    expect(setup.client.replies).toEqual([]);
  });

  test("resolving is confirmed, then the thread is resolved; asking again offers to open it", async () => {
    const setup = await setUp([thread("a")]);
    setup.service.askToResolve("a");
    expect(setup.client.resolutions).toEqual([]);
    await setup.service.confirm();
    expect(setup.client.resolutions).toEqual([["a", true]]);
    expect(setup.service.cardOf("a")?.thread.resolved).toBe(true);
    setup.service.askToResolve("a");
    expect(setup.service.cardOf("a")?.interaction).toMatchObject({ step: "confirm-resolve", resolve: false });
  });

  test("a write GitHub refuses stays on the card with the reason, and the thread is as it was", async () => {
    const setup = await setUp([thread("a")]);
    setup.client.refuse = "gh: Forbidden (HTTP 403)";
    setup.service.askToResolve("a");
    await setup.service.confirm();
    const card = setup.service.cardOf("a");
    expect(card?.thread.resolved).toBe(false);
    expect(card?.interaction?.message).toContain("403");
    expect(card?.interaction?.running).toBe(false);
  });

  test("the card grows while a reply is written, and the block under the line grows with it", async () => {
    const setup = await setUp([thread("a")]);
    await setup.editor.openPath(`${WORKTREE}/src/a.ts`);
    await setup.service.refresh();
    const blockLines = () => (setup.host.drawn.get(`1:${THREADS_SOURCE}`)?.find((decoration) => decoration.kind === "block") as { lines: string[] }).lines.length;
    expect(blockLines()).toBe(3);
    setup.service.startReply("a");
    await setup.service.settled();
    expect(blockLines()).toBe(3 + 4);
  });
});

describe("the client", () => {
  /** A `gh` that answers by the first words of the arguments and records them. */
  function runner(answers: Record<string, GhAnswer>): { run: GhRunner; calls: string[][] } {
    const calls: string[][] = [];
    const run: GhRunner = async ({ args }) => {
      calls.push(args);
      if (args[0] === "auth") {
        return { stdout: "", error: null };
      }
      const line = args.join(" ");
      const key = Object.keys(answers).find((needle) => line.includes(needle));
      if (key === undefined) {
        return { stdout: "", error: { kind: "failed", message: `nothing answers ${line}`, code: 1 } };
      }
      return answers[key];
    };
    return { run, calls };
  }

  test("the pull request of a branch is read from the URL gh prints, and none is null", async () => {
    const found = runner({ "pr view": { stdout: '{"number":9,"url":"https://github.com/o/r/pull/9"}', error: null } });
    expect(await new GithubClient(found.run).findPullOfBranch("/w")).toEqual({ repo: "o/r", number: 9 });
    const none = runner({ "pr view": { stdout: "", error: { kind: "failed", message: 'no pull requests found for branch "main"', code: 1 } } });
    expect(await new GithubClient(none.run).findPullOfBranch("/w")).toBeNull();
  });

  test("a reply and a resolution are GraphQL mutations that name the thread", async () => {
    const answered = runner({
      "addPullRequestReviewThreadReply": { stdout: '{"id":5,"body":"hi","createdAt":"t","author":"me"}', error: null },
      "unresolveReviewThread": { stdout: '{"resolved":false}', error: null },
      "resolveReviewThread": { stdout: '{"resolved":true}', error: null },
    });
    const client = new GithubClient(answered.run);
    expect(await client.replyToThread("T1", "hi")).toEqual({ id: 5, author: "me", body: "hi", createdAt: "t" });
    expect(await client.setThreadResolved("T1", true)).toBe(true);
    expect(await client.setThreadResolved("T1", false)).toBe(false);
    const reply = answered.calls.find((args) => args.join(" ").includes("addPullRequestReviewThreadReply"))!;
    expect(reply).toContain("thread=T1");
    expect(reply).toContain("body=hi");
  });
});
