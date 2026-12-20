import { describe, expect, test } from "bun:test";
import { Context as RootContext, type Context } from "@neoworks/extension-system";
import type { Worktree } from "../../src/shared/types";
import { GithubClient, type GhAnswer, type GhRunner } from "../plugins/github/client";
import { GITHUB_PANE_TYPE, GithubService, type GithubDiffs, type ReviewDraftComment, type ReviewDrafts } from "../plugins/github/service";
import { LayoutService } from "../plugins/layout/service";
import { settle } from "./support/fakeSidecar";

const REPO = "neoworks-dev/grove";
const FOLDER = "/work/grove";

/** The worktree the workspace shows. */
const WORKTREE = { id: "w1", path: FOLDER, branch: "main" } as Worktree;

/** A folder of another repository, opened in place of the first. */
const OTHER_REPO = "neoworks-dev/other";
const OTHER_FOLDER = "/work/other";
const OTHER_WORKTREE = { id: "w2", path: OTHER_FOLDER, branch: "main" } as Worktree;

/** What a fake `gh` is asked and what it answers, by the first path or command word of the arguments. */
interface FakeGh {
  run: GhRunner;
  /** Every run, in order. */
  calls: string[][];
  /** Answers by a substring of the joined arguments; the longest that matches wins. */
  answers: Map<string, GhAnswer | (() => Promise<GhAnswer>)>;
}

/** A `gh` that answers auth and repository questions itself and the rest from `answers`. */
function fakeGh(): FakeGh {
  const answers = new Map<string, GhAnswer | (() => Promise<GhAnswer>)>();
  const calls: string[][] = [];
  const run: GhRunner = async ({ args, cwd }) => {
    calls.push(args);
    const line = args.join(" ");
    if (args[0] === "auth") {
      return { stdout: "", error: null };
    }
    if (args[0] === "repo" && cwd === OTHER_FOLDER) {
      return { stdout: `${OTHER_REPO}\n`, error: null };
    }
    if (args[0] === "repo") {
      return { stdout: `${REPO}\n`, error: null };
    }
    // The most specific answer wins, so a test can set a general one and override part of it.
    const matching = [...answers.keys()].filter((needle) => line.includes(needle)).sort((first, second) => second.length - first.length);
    if (matching.length > 0) {
      const answer = answers.get(matching[0])!;
      if (typeof answer === "function") {
        return answer();
      }
      return answer;
    }
    return { stdout: "", error: { kind: "failed", message: `nothing answers ${line}`, code: 1 } };
  };
  return { run, calls, answers };
}

/** An answer that printed this text. */
function printed(stdout: string): GhAnswer {
  return { stdout, error: null };
}

/** A search answer with one row. */
function searchAnswer(number: number, title: string, pull = false): GhAnswer {
  return printed(
    JSON.stringify({
      total: 1,
      items: [{ number, title, state: "open", user: "ada", comments: 0, updated_at: "2026-10-01T00:00:00Z", labels: [], pull }],
    }),
  );
}

/** The page of an issue or a pull request. */
function pageAnswer(number: number, extra: Record<string, unknown> = {}): GhAnswer {
  return printed(
    JSON.stringify({
      number,
      title: `Item ${number}`,
      state: "open",
      body: "Body text",
      user: "ada",
      assignees: [],
      labels: [],
      comments: 1,
      created_at: "2026-10-01T00:00:00Z",
      updated_at: "2026-10-02T00:00:00Z",
      html_url: `https://github.com/${REPO}/issues/${number}`,
      ...extra,
    }),
  );
}

interface Setup {
  gh: FakeGh;
  layout: LayoutService;
  github: GithubService;
  shown: { path: string; base: { text: string; label: string } }[];
  opened: { name: string; oldText: string; newText: string; label: string }[];
  /** What HEAD has for a path; a path not in it does not exist there. */
  head: Map<string, string>;
  urls: string[];
  /** The pull requests the checkout was asked for. */
  checkedOut: number[];
  /** The pull requests that were asked to be reviewed in a worktree of their own. */
  reviewed: number[];
  /** Why the checkout or the review refuses, or null to let it through. */
  refusal: string | null;
  /** The pull request being reviewed in the shown worktree and its files marked as viewed, or null when none is. */
  reviewing: { number: number; viewed: Set<string> } | null;
  /** What the review says the pull request has since it was last finished; null for never finished. */
  sinceReview: { commits: number; reviewed: string } | null;
  /** The pull requests and heads the new commits were counted up to. */
  countedUpTo: string[];
  /** The pull requests that were asked to show what is new since the last review. */
  reviewedSince: number[];
  /** The request bodies the client kept in files for `gh`, as objects, in order. */
  payloads: Record<string, unknown>[];
  /** Opens another folder: the workspace shows this worktree and tells its listeners. */
  openFolder(worktree: Worktree): void;
}

/** The service over a fake `gh`, a real layout, and fakes for the diffs and the browser. */
async function setUp(): Promise<Setup> {
  const root = new RootContext();
  const gh = fakeGh();
  const setup = { gh, shown: [], opened: [], head: new Map<string, string>(), urls: [], checkedOut: [], reviewed: [], refusal: null, reviewing: null, sinceReview: null, countedUpTo: [], reviewedSince: [], payloads: [] } as unknown as Setup;
  let shownWorktree: Worktree = WORKTREE;
  const selectionListeners = new Set<(worktree: Worktree | null) => void>();
  setup.openFolder = (worktree) => {
    shownWorktree = worktree;
    for (const listener of selectionListeners) {
      listener(worktree);
    }
  };
  const workspace = {
    selectedWorktree: () => shownWorktree,
    repo: () => null,
    onSelectionChange(listener: (worktree: Worktree | null) => void) {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
  };
  const diffs: GithubDiffs = {
    async showInEditor(path, base) {
      setup.shown.push({ path, base });
      return true;
    },
    async openTexts(name, oldText, newText, label) {
      setup.opened.push({ name, oldText, newText, label });
      return "diff-pane";
    },
    async headText(path) {
      const text = setup.head.get(path);
      if (text === undefined) {
        return { exists: false, text: "" };
      }
      return { exists: true, text };
    },
  };
  await root.plugin({
    name: "github-test",
    apply(ctx: Context) {
      setup.layout = new LayoutService(ctx, "editor", null);
      setup.github = new GithubService(ctx, {
        client: new GithubClient(gh.run, {
          async write(text) {
            setup.payloads.push(JSON.parse(text));
            return `/tmp/payload-${setup.payloads.length}.json`;
          },
          async remove() {},
        }),
        workspace,
        layout: setup.layout,
        diffs,
        openUrl: (url) => setup.urls.push(url),
        checkout: {
          async checkoutPullRequest(number) {
            setup.checkedOut.push(number);
            if (setup.refusal !== null) {
              throw new Error(setup.refusal);
            }
            return `pr-${number}`;
          },
        },
        review: {
          async reviewPullRequest(number) {
            setup.reviewed.push(number);
            if (setup.refusal !== null) {
              throw new Error(setup.refusal);
            }
            return `pr-${number}`;
          },
          viewedPathsOfPull(number) {
            if (setup.reviewing === null || setup.reviewing.number !== number) {
              return null;
            }
            return setup.reviewing.viewed;
          },
          setViewed(path, viewed) {
            if (setup.reviewing === null) {
              return;
            }
            if (viewed) {
              setup.reviewing.viewed.add(path);
            } else {
              setup.reviewing.viewed.delete(path);
            }
          },
          async newOnPull(number, headSha) {
            setup.countedUpTo.push(`${number}@${headSha}`);
            return setup.sinceReview;
          },
          async reviewSinceLastReview(number) {
            setup.reviewedSince.push(number);
            if (setup.refusal !== null) {
              throw new Error(setup.refusal);
            }
            return `pr-${number}`;
          },
        },
      });
    },
  });
  return setup;
}

/** The leaf of the only GitHub pane. */
function githubLeaf(setup: Setup): string {
  const leaves = setup.layout.leafIds().filter((leafId) => setup.layout.paneTypeOf(leafId) === GITHUB_PANE_TYPE);
  expect(leaves).toHaveLength(1);
  return leaves[0];
}

/** The `q=` of the last search the fake `gh` was asked. */
function lastQuery(setup: Setup): string {
  const searches = setup.gh.calls.filter((args) => args[1] === "search/issues");
  const last = searches[searches.length - 1];
  return last.find((argument) => argument.startsWith("q="))!.slice(2);
}

describe("lists", () => {
  test("opening the issues makes a GitHub pane and reads the open issues of the folder's repository", async () => {
    const setup = await setUp();
    setup.gh.answers.set("search/issues", searchAnswer(7, "A bug"));
    const leafId = await setup.github.openList("issue");
    expect(leafId).toBe(githubLeaf(setup));
    const view = setup.github.view(leafId!);
    expect(view.repo).toBe(REPO);
    expect(view.list.status).toBe("ready");
    expect(view.list.items.map((item) => item.title)).toEqual(["A bug"]);
    expect(lastQuery(setup)).toBe(`repo:${REPO} is:issue is:open`);
    expect(setup.layout.focusedLeafId).toBe(leafId!);
  });

  test("the pull request list, the closed filter, mine and a search each change the query", async () => {
    const setup = await setUp();
    setup.gh.answers.set("search/issues", searchAnswer(3, "A change", true));
    const leafId = (await setup.github.openList("pull"))!;
    expect(lastQuery(setup)).toBe(`repo:${REPO} is:pr is:open`);
    await setup.github.setFilter(leafId, { state: "closed", mine: true });
    expect(lastQuery(setup)).toBe(`repo:${REPO} is:pr is:closed author:@me`);
    await setup.github.setSearch(leafId, "label:bug crash");
    expect(lastQuery(setup)).toBe(`repo:${REPO} is:pr is:closed author:@me label:bug crash`);
    expect(setup.github.view(leafId).place.search).toBe("label:bug crash");
  });

  test("the commands reuse the GitHub pane that exists instead of making another", async () => {
    const setup = await setUp();
    setup.gh.answers.set("search/issues", searchAnswer(1, "x"));
    await setup.github.openList("issue");
    await setup.github.openList("pull");
    expect(setup.layout.leafIds().filter((leafId) => setup.layout.paneTypeOf(leafId) === GITHUB_PANE_TYPE)).toHaveLength(1);
    expect(setup.github.view(githubLeaf(setup)).place.listKind).toBe("pull");
  });

  test("a search that was overtaken does not replace the newer one", async () => {
    const setup = await setUp();
    let releaseSlow: () => void = () => {};
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    setup.gh.answers.set("search/issues", searchAnswer(1, "first"));
    const leafId = (await setup.github.openList("issue"))!;
    setup.gh.answers.set("q=repo:neoworks-dev/grove is:issue is:open old", async () => {
      await slow;
      return searchAnswer(2, "stale");
    });
    const overtaken = setup.github.setSearch(leafId, "old");
    await settle();
    setup.gh.answers.set("q=repo:neoworks-dev/grove is:issue is:open new", searchAnswer(3, "fresh"));
    await setup.github.setSearch(leafId, "new");
    releaseSlow();
    await overtaken;
    expect(setup.github.view(leafId).list.items.map((item) => item.title)).toEqual(["fresh"]);
  });
});

describe("opening another folder", () => {
  test("a pane on the old repository's item goes back to the list and reads the new repository", async () => {
    const setup = await setUp();
    setup.gh.answers.set("issues/5/comments", printed(""));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5 --jq", pageAnswer(5));
    setup.gh.answers.set("search/issues", searchAnswer(9, "Elsewhere"));
    const leafId = (await setup.github.openItem({ repo: null, number: 5, kind: "issue" }))!;
    setup.openFolder(OTHER_WORKTREE);
    await settle();
    const view = setup.github.view(leafId);
    expect(view.place.view).toBe("list");
    expect(view.repo).toBe(OTHER_REPO);
    expect(lastQuery(setup)).toBe(`repo:${OTHER_REPO} is:issue is:open`);
  });

  test("a pane that names its own repository stays where it is", async () => {
    const setup = await setUp();
    setup.gh.answers.set("issues/5/comments", printed(""));
    setup.gh.answers.set("repos/acme/tools/issues/5 --jq", pageAnswer(5));
    const leafId = (await setup.github.openItem({ repo: "acme/tools", number: 5, kind: "issue" }))!;
    setup.openFolder(OTHER_WORKTREE);
    await settle();
    const view = setup.github.view(leafId);
    expect(view.place.view).toBe("item");
    expect(view.repo).toBe("acme/tools");
  });
});

describe("going to an item by number", () => {
  test("the command opens a pane and asks its search box for the keyboard, once", async () => {
    const setup = await setUp();
    setup.gh.answers.set("search/issues", searchAnswer(1, "x"));
    await setup.github.focusSearch();
    const leafId = githubLeaf(setup);
    expect(setup.github.focusRequested(leafId)).toBe(true);
    setup.github.focusServed(leafId);
    expect(setup.github.focusRequested(leafId)).toBe(false);
  });

  test("a pane that shows an item goes back to its list, where the box is", async () => {
    const setup = await setUp();
    setup.gh.answers.set("search/issues", searchAnswer(1, "x"));
    setup.gh.answers.set("issues/5/comments", printed(""));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5 --jq", pageAnswer(5));
    const leafId = (await setup.github.openItem({ repo: null, number: 5, kind: "issue" }))!;
    await setup.github.focusSearch();
    expect(setup.github.view(leafId).place.view).toBe("list");
    expect(setup.github.focusRequested(leafId)).toBe(true);
  });
});

describe("when GitHub cannot be read", () => {
  test("a login that is missing is shown in place of the list", async () => {
    const setup = await setUp();
    setup.gh.run = async () => ({ stdout: "", error: { kind: "failed", message: "To get started with GitHub CLI, please run:  gh auth login", code: 4 } });
    const root = new RootContext();
    let github!: GithubService;
    await root.plugin({
      name: "unauth",
      apply(ctx: Context) {
        github = new GithubService(ctx, {
          client: new GithubClient(setup.gh.run),
          workspace: { selectedWorktree: () => WORKTREE, repo: () => null, onSelectionChange: () => () => {} },
          layout: setup.layout,
          diffs: { showInEditor: async () => true, openTexts: async () => null, headText: async () => ({ exists: false, text: "" }) },
          openUrl: () => {},
        });
      },
    });
    const leafId = (await github.openList("issue"))!;
    const view = github.view(leafId);
    expect(view.failure?.kind).toBe("unauthenticated");
    expect(view.failure?.message).toContain("gh auth login");
    expect(view.list.items).toEqual([]);
  });

  test("a folder without a GitHub remote says so", async () => {
    const setup = await setUp();
    const run: GhRunner = async ({ args }) => {
      if (args[0] === "repo") {
        return { stdout: "", error: { kind: "failed", message: "no git remotes found", code: 1 } };
      }
      return { stdout: "", error: null };
    };
    const root = new RootContext();
    let github!: GithubService;
    await root.plugin({
      name: "noremote",
      apply(ctx: Context) {
        github = new GithubService(ctx, {
          client: new GithubClient(run),
          workspace: { selectedWorktree: () => WORKTREE, repo: () => null, onSelectionChange: () => () => {} },
          layout: setup.layout,
          diffs: { showInEditor: async () => true, openTexts: async () => null, headText: async () => ({ exists: false, text: "" }) },
          openUrl: () => {},
        });
      },
    });
    const leafId = (await github.openList("pull"))!;
    expect(github.view(leafId).failure?.kind).toBe("noRemote");
  });
});

describe("items", () => {
  test("an issue shows its page and its comments", async () => {
    const setup = await setUp();
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5/comments", printed('{"id":1,"body":"Me too","created_at":"t","user":"bob"}\n'));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5 --jq", pageAnswer(5));
    const leafId = (await setup.github.openItem({ repo: null, number: 5, kind: "issue" }))!;
    const item = setup.github.view(leafId).item;
    expect(item.status).toBe("ready");
    expect(item.detail?.title).toBe("Item 5");
    expect(item.extras).toBe("ready");
    expect(item.comments.map((comment) => comment.body)).toEqual(["Me too"]);
    expect(item.files).toEqual([]);
    expect(setup.github.paneTitle(leafId)).toBe("#5");
  });

  test("a pull request also reads its files, reviews and checks", async () => {
    const setup = await setUp();
    const pull = { head: { ref: "feature", sha: "h1" }, base: { ref: "main", sha: "b1" }, merged: false, additions: 3, deletions: 1, changed_files: 1 };
    setup.gh.answers.set("repos/neoworks-dev/grove/pulls/9/files", printed('{"filename":"src/a.ts","status":"modified","additions":3,"deletions":1}\n'));
    setup.gh.answers.set("repos/neoworks-dev/grove/pulls/9/reviews", printed('{"id":1,"user":"cy","state":"APPROVED","body":"","submitted_at":"t"}\n'));
    setup.gh.answers.set("commits/h1/check-runs", printed('{"name":"build","status":"completed","conclusion":"success","url":"u"}\n'));
    setup.gh.answers.set("commits/h1/status", printed(""));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/9/comments", printed(""));
    setup.gh.answers.set("repos/neoworks-dev/grove/pulls/9 --jq", pageAnswer(9, { pull_request: {}, ...pull }));
    const leafId = (await setup.github.openItem({ repo: null, number: 9, kind: "pull" }))!;
    const item = setup.github.view(leafId).item;
    expect(item.detail?.kind).toBe("pull");
    expect(item.files.map((file) => file.path)).toEqual(["src/a.ts"]);
    expect(item.reviews.map((review) => review.state)).toEqual(["approved"]);
    expect(item.checks.map((check) => check.state)).toEqual(["passing"]);
  });

  test("a number typed without a kind is looked up, and a pull request is read as one", async () => {
    const setup = await setUp();
    const pull = { pull: true, head: { ref: "f", sha: "h" }, base: { ref: "main", sha: "b" } };
    setup.gh.answers.set("issues/12/comments", printed(""));
    setup.gh.answers.set("pulls/12/files", printed(""));
    setup.gh.answers.set("pulls/12/reviews", printed(""));
    setup.gh.answers.set("commits/h/check-runs", printed(""));
    setup.gh.answers.set("commits/h/status", printed(""));
    setup.gh.answers.set("repos/neoworks-dev/grove/pulls/12 --jq", pageAnswer(12, pull));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/12 --jq", pageAnswer(12, pull));
    const leafId = (await setup.github.openItem({ repo: null, number: 12, kind: null }))!;
    const view = setup.github.view(leafId);
    expect(view.item.detail?.kind).toBe("pull");
    expect(view.place.item).toEqual({ kind: "pull", number: 12 });
  });

  test("an item of another repository is read from it, whatever folder is open", async () => {
    const setup = await setUp();
    setup.gh.answers.set("issues/3/comments", printed(""));
    setup.gh.answers.set("repos/other/thing/issues/3 --jq", pageAnswer(3));
    const leafId = (await setup.github.openItem({ repo: "other/thing", number: 3, kind: "issue" }))!;
    expect(setup.github.view(leafId).repo).toBe("other/thing");
    expect(setup.github.view(leafId).item.status).toBe("ready");
    expect(setup.gh.calls.some((args) => args[0] === "repo")).toBe(false);
  });

  test("an item that does not exist says so", async () => {
    const setup = await setUp();
    setup.gh.answers.set("issues/404 --jq", { stdout: "", error: { kind: "failed", message: "gh: Not Found (HTTP 404)", code: 1 } });
    const leafId = (await setup.github.openItem({ repo: null, number: 404, kind: "issue" }))!;
    const item = setup.github.view(leafId).item;
    expect(item.status).toBe("error");
    expect(item.message).toContain("nothing at that address");
  });

  test("back returns to the list, which is read if the pane opened straight on the item", async () => {
    const setup = await setUp();
    setup.gh.answers.set("issues/5/comments", printed(""));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5 --jq", pageAnswer(5));
    setup.gh.answers.set("search/issues", searchAnswer(5, "Item 5"));
    const leafId = (await setup.github.openItem({ repo: null, number: 5, kind: "issue" }))!;
    await setup.github.back(leafId);
    const view = setup.github.view(leafId);
    expect(view.place.view).toBe("list");
    expect(view.list.items.map((item) => item.title)).toEqual(["Item 5"]);
  });

  test("a pane restored with its place reads what it shows when it appears", async () => {
    const setup = await setUp();
    setup.gh.answers.set("search/issues", searchAnswer(1, "x"));
    setup.layout.splitFocused("row", GITHUB_PANE_TYPE);
    const leafId = githubLeaf(setup);
    setup.layout.setPaneState(leafId, { github: { repo: null, view: "list", listKind: "pull", filter: { state: "closed", mine: false }, search: "", item: null } });
    await setup.github.ensureLoaded(leafId);
    expect(lastQuery(setup)).toBe(`repo:${REPO} is:pr is:closed`);
  });

  test("the browser button opens the item's page", async () => {
    const setup = await setUp();
    setup.gh.answers.set("issues/5/comments", printed(""));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5 --jq", pageAnswer(5));
    const leafId = (await setup.github.openItem({ repo: null, number: 5, kind: "issue" }))!;
    setup.github.openInBrowser(leafId);
    expect(setup.urls).toEqual([`https://github.com/${REPO}/issues/5`]);
  });
});

describe("a pull request's files", () => {
  /** A pull request page read into a pane, with its merge base and file texts answered. */
  async function pullPane(setup: Setup): Promise<string> {
    const pull = { pull: true, head: { ref: "f", sha: "headsha" }, base: { ref: "main", sha: "basesha" } };
    setup.gh.answers.set("issues/9/comments", printed(""));
    setup.gh.answers.set("pulls/9/files", printed('{"filename":"src/a.ts","status":"modified","additions":1,"deletions":1}\n'));
    setup.gh.answers.set("pulls/9/reviews", printed(""));
    setup.gh.answers.set("commits/headsha/check-runs", printed(""));
    setup.gh.answers.set("commits/headsha/status", printed(""));
    setup.gh.answers.set("compare/basesha...headsha", printed("mergebase\n"));
    setup.gh.answers.set("contents/src/a.ts?ref=mergebase", printed("old text\n"));
    setup.gh.answers.set("contents/src/a.ts?ref=headsha", printed("new text\n"));
    setup.gh.answers.set("repos/neoworks-dev/grove/pulls/9 --jq", pageAnswer(9, pull));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/9 --jq", pageAnswer(9, pull));
    return (await setup.github.openItem({ repo: null, number: 9, kind: "pull" }))!;
  }

  test("a file the open folder has at the pull request's head opens in the editor with the changes drawn over it", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.head.set(`${FOLDER}/src/a.ts`, "new text\n");
    await setup.github.openFile(leafId, setup.github.view(leafId).item.files[0]);
    expect(setup.shown).toEqual([{ path: `${FOLDER}/src/a.ts`, base: { text: "old text\n", label: "#9 base" } }]);
    expect(setup.opened).toEqual([]);
  });

  test("a file the folder has in another version opens as the two versions in a diff pane", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.head.set(`${FOLDER}/src/a.ts`, "something else\n");
    await setup.github.openFile(leafId, setup.github.view(leafId).item.files[0]);
    expect(setup.shown).toEqual([]);
    expect(setup.opened).toEqual([{ name: "src/a.ts", oldText: "old text\n", newText: "new text\n", label: "#9 base" }]);
  });

  test("a pull request of another repository always opens in a diff pane", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.head.set(`${FOLDER}/src/a.ts`, "new text\n");
    // The same page, as another repository's.
    setup.gh.answers.set("repos/other/thing/pulls/9 --jq", pageAnswer(9, { pull: true, head: { ref: "f", sha: "headsha" }, base: { ref: "main", sha: "basesha" } }));
    setup.gh.answers.set("repos/other/thing/issues/9/comments", printed(""));
    setup.gh.answers.set("repos/other/thing/pulls/9/files", printed('{"filename":"src/a.ts","status":"modified","additions":1,"deletions":1}\n'));
    setup.gh.answers.set("repos/other/thing/pulls/9/reviews", printed(""));
    setup.gh.answers.set("repos/other/thing/compare/basesha...headsha", printed("mergebase\n"));
    setup.gh.answers.set("repos/other/thing/contents/src/a.ts?ref=mergebase", printed("old text\n"));
    setup.gh.answers.set("repos/other/thing/contents/src/a.ts?ref=headsha", printed("new text\n"));
    await setup.github.openItem({ repo: "other/thing", number: 9, kind: "pull" });
    await setup.github.openFile(leafId, setup.github.view(leafId).item.files[0]);
    expect(setup.shown).toEqual([]);
    expect(setup.opened).toHaveLength(1);
  });

  test("a file the pull request added has an empty old side, and a file it removed an empty new side", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.gh.answers.set("contents/src/b.ts?ref=headsha", printed("brand new\n"));
    await setup.github.openFile(leafId, { path: "src/b.ts", status: "added", additions: 1, deletions: 0, previousPath: null });
    setup.gh.answers.set("contents/src/c.ts?ref=mergebase", printed("was here\n"));
    await setup.github.openFile(leafId, { path: "src/c.ts", status: "removed", additions: 0, deletions: 1, previousPath: null });
    expect(setup.opened.map((opened) => [opened.name, opened.oldText, opened.newText])).toEqual([
      ["src/b.ts", "", "brand new\n"],
      ["src/c.ts", "was here\n", ""],
    ]);
  });
});

describe("writes", () => {
  /** The calls the fake `gh` got that change something. */
  function writes(setup: Setup): string[][] {
    return setup.gh.calls.filter((args) => args.includes("POST") || args.includes("PATCH") || args.includes("PUT"));
  }

  /** An issue page read into a pane, with a search that lists it. */
  async function issuePane(setup: Setup, extra: Record<string, unknown> = {}): Promise<string> {
    setup.gh.answers.set("search/issues", searchAnswer(5, "Item 5"));
    setup.gh.answers.set("issues/5/comments", printed('{"id":1,"body":"Me too","created_at":"t","user":"bob"}\n'));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5 --jq", pageAnswer(5, { comments: 1, ...extra }));
    const leafId = (await setup.github.openList("issue"))!;
    await setup.github.showItem(leafId, setup.github.view(leafId).list.items[0]);
    return leafId;
  }

  test("asking to comment sends nothing until it is confirmed", async () => {
    const setup = await setUp();
    const leafId = await issuePane(setup);
    setup.github.setDraft(leafId, "Looks right to me");
    setup.github.askToComment(leafId);
    expect(setup.github.view(leafId).item.write.pending).toEqual({ kind: "comment", body: "Looks right to me" });
    expect(writes(setup)).toEqual([]);
  });

  test("an empty draft cannot be asked for", async () => {
    const setup = await setUp();
    const leafId = await issuePane(setup);
    setup.github.setDraft(leafId, "  \n ");
    setup.github.askToComment(leafId);
    expect(setup.github.view(leafId).item.write.pending).toBeNull();
  });

  test("a confirmed comment is posted and appended, and the rest of the page is not read again", async () => {
    const setup = await setUp();
    const leafId = await issuePane(setup);
    setup.gh.answers.set(
      "issues/5/comments -X POST",
      printed('{"id":2,"body":"Looks right to me","created_at":"2026-10-25T10:00:00Z","user":"moritz"}'),
    );
    const readsBefore = setup.gh.calls.length;
    setup.github.setDraft(leafId, "Looks right to me");
    setup.github.askToComment(leafId);
    await setup.github.confirmWrite(leafId);
    const view = setup.github.view(leafId);
    expect(view.item.comments.map((comment) => comment.body)).toEqual(["Me too", "Looks right to me"]);
    expect(view.item.detail?.comments).toBe(2);
    expect(view.list.items[0].comments).toBe(1);
    expect(view.item.draft).toBe("");
    expect(view.item.write).toEqual({ pending: null, running: false, message: "" });
    // Exactly the one write: no search, no page, no comment list.
    expect(setup.gh.calls.slice(readsBefore)).toHaveLength(1);
    expect(writes(setup)).toHaveLength(1);
  });

  test("cancelling drops the write and keeps the draft", async () => {
    const setup = await setUp();
    const leafId = await issuePane(setup);
    setup.github.setDraft(leafId, "Never mind");
    setup.github.askToComment(leafId);
    setup.github.cancelWrite(leafId);
    expect(setup.github.view(leafId).item.write.pending).toBeNull();
    expect(setup.github.view(leafId).item.draft).toBe("Never mind");
    await setup.github.confirmWrite(leafId);
    expect(writes(setup)).toEqual([]);
  });

  test("a comment GitHub refuses stays in the box, with the reason shown", async () => {
    const setup = await setUp();
    const leafId = await issuePane(setup);
    setup.gh.answers.set("issues/5/comments -X POST", { stdout: "", error: { kind: "failed", message: "gh: Forbidden (HTTP 403)", code: 1 } });
    setup.github.setDraft(leafId, "Hello");
    setup.github.askToComment(leafId);
    await setup.github.confirmWrite(leafId);
    const item = setup.github.view(leafId).item;
    expect(item.comments).toHaveLength(1);
    expect(item.draft).toBe("Hello");
    expect(item.write.pending).toBeNull();
    expect(item.write.message).toContain("403");
  });

  test("closing is confirmed, then the page and the list's row say closed", async () => {
    const setup = await setUp();
    const leafId = await issuePane(setup);
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5 -X PATCH", pageAnswer(5, { state: "closed", comments: 1, updated_at: "2026-10-25T11:00:00Z" }));
    setup.github.askToSetState(leafId, "closed");
    expect(writes(setup)).toEqual([]);
    await setup.github.confirmWrite(leafId);
    const view = setup.github.view(leafId);
    expect(view.item.detail?.state).toBe("closed");
    expect(view.item.detail?.updatedAt).toBe("2026-10-25T11:00:00Z");
    expect(view.list.items[0].state).toBe("closed");
    expect(view.item.comments).toHaveLength(1);
    expect(writes(setup)[0]).toContain("state=closed");
  });

  test("reopening sends state open", async () => {
    const setup = await setUp();
    const leafId = await issuePane(setup, { state: "closed" });
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/5 -X PATCH", pageAnswer(5, { state: "open", comments: 1 }));
    setup.github.askToSetState(leafId, "open");
    await setup.github.confirmWrite(leafId);
    expect(setup.github.view(leafId).item.detail?.state).toBe("open");
    expect(writes(setup)[0]).toContain("state=open");
  });

  test("an answer that arrives after the pane moved to another item changes nothing", async () => {
    const setup = await setUp();
    const leafId = await issuePane(setup);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    setup.gh.answers.set("issues/5/comments -X POST", async () => {
      await held;
      return printed('{"id":2,"body":"late","created_at":"t","user":"moritz"}');
    });
    setup.github.setDraft(leafId, "late");
    setup.github.askToComment(leafId);
    const sending = setup.github.confirmWrite(leafId);
    await settle();
    setup.gh.answers.set("issues/6/comments", printed(""));
    setup.gh.answers.set("repos/neoworks-dev/grove/issues/6 --jq", pageAnswer(6));
    await setup.github.showReference(leafId, { repo: null, number: 6, kind: "issue" });
    release();
    await sending;
    expect(setup.github.view(leafId).item.detail?.number).toBe(6);
    expect(setup.github.view(leafId).item.comments).toEqual([]);
  });
});

describe("checking a pull request out", () => {
  /** A pull request page of the open folder's repository read into a pane, and the pane. */
  async function pullPane(setup: Setup, repo: string | null = null): Promise<string> {
    const pull = { pull: true, head: { ref: "f", sha: "headsha" }, base: { ref: "main", sha: "basesha" } };
    const prefix = `repos/${repo ?? REPO}`;
    setup.gh.answers.set("issues/9/comments", printed(""));
    setup.gh.answers.set("pulls/9/files", printed(""));
    setup.gh.answers.set("pulls/9/reviews", printed(""));
    setup.gh.answers.set("commits/headsha/check-runs", printed(""));
    setup.gh.answers.set("commits/headsha/status", printed(""));
    setup.gh.answers.set(`${prefix}/pulls/9 --jq`, pageAnswer(9, pull));
    return (await setup.github.openItem({ repo, number: 9, kind: "pull" }))!;
  }

  test("a pull request page offers the button, an issue page does not", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    expect(setup.github.view(leafId).checkout.available).toBe(true);
    setup.gh.answers.set("issues/4/comments", printed(""));
    setup.gh.answers.set(`repos/${REPO}/issues/4 --jq`, pageAnswer(4));
    await setup.github.openItem({ repo: null, number: 4, kind: "issue" });
    expect(setup.github.view(leafId).checkout.available).toBe(false);
  });

  test("pressing it checks the pull request out and says which branch the worktree is on now", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    await setup.github.checkOutPullRequest(leafId);
    expect(setup.checkedOut).toEqual([9]);
    expect(setup.github.view(leafId).checkout).toMatchObject({ status: "done", message: "Checked out pr-9" });
  });

  test("a refusal, such as uncommitted changes, is shown on the page as the sentence it came with", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.refusal = 'Cannot check out pull request #9: the worktree "repo" has uncommitted changes.';
    await setup.github.checkOutPullRequest(leafId);
    expect(setup.github.view(leafId).checkout).toMatchObject({ status: "error", message: expect.stringContaining("uncommitted changes") });
  });

  test("a pull request of another repository than the open folder's is not checked out", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup, "other/thing");
    await setup.github.checkOutPullRequest(leafId);
    expect(setup.checkedOut).toEqual([]);
    const { status, message } = setup.github.view(leafId).checkout;
    expect(status).toBe("error");
    expect(message).toContain("other/thing");
    expect(message).toContain(REPO);
  });

  test("a pull request page offers to review it in a worktree of its own, and an issue page does not", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    expect(setup.github.view(leafId).checkout.reviewAvailable).toBe(true);
    setup.gh.answers.set("issues/4/comments", printed(""));
    setup.gh.answers.set(`repos/${REPO}/issues/4 --jq`, pageAnswer(4));
    await setup.github.openItem({ repo: null, number: 4, kind: "issue" });
    expect(setup.github.view(leafId).checkout.reviewAvailable).toBe(false);
  });

  test("pressing Review opens the pull request in its worktree and says which one", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    await setup.github.reviewPullRequest(leafId);
    expect(setup.reviewed).toEqual([9]);
    expect(setup.checkedOut).toEqual([]);
    expect(setup.github.view(leafId).checkout).toMatchObject({ status: "done", message: "Reviewing #9 in pr-9" });
  });

  test("a review that is refused says why on the page, and one for another repository is not started", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.refusal = "Could not check out pull request #9: not found";
    await setup.github.reviewPullRequest(leafId);
    expect(setup.github.view(leafId).checkout).toMatchObject({ status: "error", message: "Could not check out pull request #9: not found" });
    const other = await setUp();
    const otherLeaf = await pullPane(other, "other/thing");
    await other.github.reviewPullRequest(otherLeaf);
    expect(other.reviewed).toEqual([]);
    expect(other.github.view(otherLeaf).checkout.status).toBe("error");
  });

  test("the page carries the viewed files only for the pull request that is being reviewed here", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    expect(setup.github.view(leafId).viewed).toBeNull();
    setup.reviewing = { number: 8, viewed: new Set() };
    expect(setup.github.view(leafId).viewed).toBeNull();
    setup.reviewing = { number: 9, viewed: new Set(["src/a.ts"]) };
    expect([...(setup.github.view(leafId).viewed ?? [])]).toEqual(["src/a.ts"]);
  });

  test("pressing a file's box marks it viewed, and again takes the mark away, but only while the pull request is under review", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.github.toggleViewed(leafId, "src/a.ts");
    expect(setup.reviewing).toBeNull();
    setup.reviewing = { number: 9, viewed: new Set() };
    setup.github.toggleViewed(leafId, "src/a.ts");
    expect([...setup.reviewing.viewed]).toEqual(["src/a.ts"]);
    setup.github.toggleViewed(leafId, "src/a.ts");
    expect([...setup.reviewing.viewed]).toEqual([]);
  });

  test("a pull request that was reviewed before says how many commits came in since, counted up to its head on GitHub", async () => {
    const setup = await setUp();
    setup.sinceReview = { commits: 3, reviewed: "1a2b3c4" };
    const leafId = await pullPane(setup);
    await settle(10);
    expect(setup.countedUpTo).toEqual(["9@headsha"]);
    expect(setup.github.view(leafId).since).toEqual({ commits: 3, reviewed: "1a2b3c4" });
  });

  test("says nothing when the pull request was never reviewed, or has nothing new", async () => {
    const never = await setUp();
    const neverLeaf = await pullPane(never);
    await settle(10);
    expect(never.github.view(neverLeaf).since).toBeNull();
    const nothing = await setUp();
    nothing.sinceReview = { commits: 0, reviewed: "1a2b3c4" };
    const nothingLeaf = await pullPane(nothing);
    await settle(10);
    expect(nothing.github.view(nothingLeaf).since).toBeNull();
  });

  test("pressing Since last review opens what is new, says so on the page, and stops offering it", async () => {
    const setup = await setUp();
    setup.sinceReview = { commits: 3, reviewed: "1a2b3c4" };
    const leafId = await pullPane(setup);
    await settle(10);
    await setup.github.reviewSinceLastReview(leafId);
    expect(setup.reviewedSince).toEqual([9]);
    expect(setup.github.view(leafId).checkout).toMatchObject({ status: "done", message: expect.stringContaining("since your last review") });
    expect(setup.github.view(leafId).since).toBeNull();
  });

  test("a refusal is shown on the page, and a pull request of another repository is not opened", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.refusal = "pr-9 has changes that are not committed.";
    await setup.github.reviewSinceLastReview(leafId);
    expect(setup.github.view(leafId).checkout).toMatchObject({ status: "error", message: "pr-9 has changes that are not committed." });
    const other = await setUp();
    const otherLeaf = await pullPane(other, "other/thing");
    await other.github.reviewSinceLastReview(otherLeaf);
    expect(other.reviewedSince).toEqual([]);
  });

  test("showing another item clears what the last checkout said", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    setup.refusal = "no";
    await setup.github.checkOutPullRequest(leafId);
    expect(setup.github.view(leafId).checkout.status).toBe("error");
    await setup.github.reload(leafId);
    expect(setup.github.view(leafId).checkout).toMatchObject({ status: "idle", message: "" });
  });
});

describe("reviews", () => {
  /** The text of src/a.ts at the pull request's head: the lines the local comments quote. */
  const HEAD_TEXT = "one\ntwo\nthree\nfour\n";

  /** A local comment on rows of src/a.ts, counted from zero. */
  function local(id: string, startRow: number, endRow: number, text: string, extra: Partial<ReviewDraftComment> = {}): ReviewDraftComment {
    const lines = HEAD_TEXT.split("\n");
    return { id, path: "src/a.ts", startRow, endRow, quoted: lines.slice(startRow, endRow + 1), text, outdated: false, ...extra };
  }

  /** The source of local comments, which remembers what was taken from it. */
  function drafts(comments: ReviewDraftComment[]): ReviewDrafts & { discarded: string[]; comments: ReviewDraftComment[] } {
    const source = {
      comments,
      discarded: [] as string[],
      commentsIn: (worktreePath: string) => {
        if (worktreePath !== FOLDER) {
          return [];
        }
        return source.comments;
      },
      async discard(_worktreePath: string, ids: readonly string[]) {
        source.discarded.push(...ids);
        source.comments = source.comments.filter((comment) => !ids.includes(comment.id));
      },
    };
    return source;
  }

  /** An open pull request of the folder's repository read into a pane, with the file the comments are on at its head. */
  async function pullPane(setup: Setup, state = "open"): Promise<string> {
    const pull = { pull: true, state, head: { ref: "f", sha: "headsha" }, base: { ref: "main", sha: "basesha" } };
    setup.gh.answers.set("issues/9/comments", printed(""));
    setup.gh.answers.set("pulls/9/files", printed(""));
    setup.gh.answers.set("pulls/9/reviews", printed(""));
    setup.gh.answers.set("commits/headsha/check-runs", printed(""));
    setup.gh.answers.set("commits/headsha/status", printed(""));
    setup.gh.answers.set("contents/src/a.ts?ref=headsha", printed(HEAD_TEXT));
    setup.gh.answers.set(`repos/${REPO}/pulls/9 --jq`, pageAnswer(9, pull));
    return (await setup.github.openItem({ repo: null, number: 9, kind: "pull" }))!;
  }

  /** The review GitHub answers a submission with. */
  function reviewAnswer(state: string, body: string): GhAnswer {
    return printed(JSON.stringify({ id: 77, body, state, submitted_at: "2026-10-25T10:00:00Z", user: "moritz" }));
  }

  /** The calls to `gh` that wrote to GitHub. */
  function writes(setup: Setup): string[][] {
    return setup.gh.calls.filter((args) => args.includes("POST"));
  }

  test("a pull request that is open offers a review, an issue and a closed pull request do not", async () => {
    const setup = await setUp();
    setup.github.useReviewDrafts(drafts([]));
    const leafId = await pullPane(setup);
    expect(setup.github.view(leafId).review.available).toBe(true);
    const closed = await pullPane(setup, "closed");
    expect(setup.github.view(closed).review.available).toBe(false);
    setup.gh.answers.set("issues/4/comments", printed(""));
    setup.gh.answers.set(`repos/${REPO}/issues/4 --jq`, pageAnswer(4));
    await setup.github.openItem({ repo: null, number: 4, kind: "issue" });
    expect(setup.github.view(closed).review.available).toBe(false);
  });

  test("without a source of local comments there is no review to submit", async () => {
    const setup = await setUp();
    const leafId = await pullPane(setup);
    expect(setup.github.view(leafId).review.available).toBe(false);
  });

  test("the page shows the local comments the review would carry", async () => {
    const setup = await setUp();
    setup.github.useReviewDrafts(drafts([local("c1", 1, 1, "Why two?")]));
    const leafId = await pullPane(setup);
    expect(setup.github.view(leafId).review.comments.map((comment) => comment.text)).toEqual(["Why two?"]);
  });

  test("asking to review sends nothing, and keeps only the comments whose lines the head has", async () => {
    const setup = await setUp();
    const source = drafts([
      local("c1", 1, 1, "Why two?"),
      local("c2", 1, 2, "These two"),
      local("c3", 0, 0, "Moved away", { quoted: ["zero"] }),
      local("c4", 3, 3, "Gone", { outdated: true }),
    ]);
    setup.github.useReviewDrafts(source);
    const leafId = await pullPane(setup);
    setup.github.setReviewBody(leafId, " Looks fine overall ");
    await setup.github.askToReview(leafId, "COMMENT");
    const pending = setup.github.view(leafId).item.write.pending;
    expect(pending).toEqual({
      kind: "review",
      event: "COMMENT",
      body: "Looks fine overall",
      commitId: "headsha",
      worktreePath: FOLDER,
      comments: [
        { id: "c1", path: "src/a.ts", startLine: 2, line: 2, body: "Why two?" },
        { id: "c2", path: "src/a.ts", startLine: 2, line: 3, body: "These two" },
      ],
      leftOut: 2,
    });
    expect(writes(setup)).toEqual([]);
  });

  test("confirming submits the review with its comments in one call, then the page has the review and the local comments are gone", async () => {
    const setup = await setUp();
    const source = drafts([local("c1", 1, 1, "Why two?"), local("c2", 1, 2, "These two")]);
    setup.github.useReviewDrafts(source);
    const leafId = await pullPane(setup);
    setup.gh.answers.set("pulls/9/reviews -X POST", reviewAnswer("CHANGES_REQUESTED", "Please look"));
    setup.github.setReviewBody(leafId, "Please look");
    await setup.github.askToReview(leafId, "REQUEST_CHANGES");
    await setup.github.confirmWrite(leafId);
    expect(writes(setup)).toHaveLength(1);
    expect(setup.payloads).toEqual([
      {
        commit_id: "headsha",
        event: "REQUEST_CHANGES",
        body: "Please look",
        comments: [
          { path: "src/a.ts", body: "Why two?", line: 2, side: "RIGHT" },
          { path: "src/a.ts", body: "These two", line: 3, side: "RIGHT", start_line: 2, start_side: "RIGHT" },
        ],
      },
    ]);
    const item = setup.github.view(leafId).item;
    expect(item.reviews.map((review) => [review.author, review.state, review.body])).toEqual([["moritz", "changes requested", "Please look"]]);
    expect(item.reviewBody).toBe("");
    expect(item.write).toEqual({ pending: null, running: false, message: "" });
    expect(source.discarded).toEqual(["c1", "c2"]);
  });

  test("approving needs nothing written and sends no comments that were left out", async () => {
    const setup = await setUp();
    const source = drafts([local("c1", 0, 0, "Moved", { quoted: ["zero"] })]);
    setup.github.useReviewDrafts(source);
    const leafId = await pullPane(setup);
    setup.gh.answers.set("pulls/9/reviews -X POST", reviewAnswer("APPROVED", ""));
    await setup.github.askToReview(leafId, "APPROVE");
    await setup.github.confirmWrite(leafId);
    expect(setup.payloads).toEqual([{ commit_id: "headsha", event: "APPROVE", comments: [] }]);
    expect(source.discarded).toEqual([]);
    expect(source.comments).toHaveLength(1);
  });

  test("a comment or a request for changes with nothing to say is refused with the reason", async () => {
    const setup = await setUp();
    setup.github.useReviewDrafts(drafts([]));
    const leafId = await pullPane(setup);
    await setup.github.askToReview(leafId, "REQUEST_CHANGES");
    const write = setup.github.view(leafId).item.write;
    expect(write.pending).toBeNull();
    expect(write.message).toContain("Write what you think");
  });

  test("when every local comment is out of place the refusal says so", async () => {
    const setup = await setUp();
    setup.github.useReviewDrafts(drafts([local("c1", 0, 0, "Moved", { quoted: ["zero"] })]));
    const leafId = await pullPane(setup);
    await setup.github.askToReview(leafId, "COMMENT");
    expect(setup.github.view(leafId).item.write.message).toContain("not on lines the pull request's head has");
  });

  test("comments written in another repository's folder do not go with a review of this one", async () => {
    const setup = await setUp();
    setup.github.useReviewDrafts(drafts([local("c1", 1, 1, "Why two?")]));
    setup.gh.answers.set("issues/9/comments", printed(""));
    setup.gh.answers.set("pulls/9/files", printed(""));
    setup.gh.answers.set("pulls/9/reviews", printed(""));
    setup.gh.answers.set("commits/headsha/check-runs", printed(""));
    setup.gh.answers.set("commits/headsha/status", printed(""));
    setup.gh.answers.set("repos/other/thing/pulls/9 --jq", pageAnswer(9, { pull: true, head: { ref: "f", sha: "headsha" }, base: { ref: "main", sha: "basesha" } }));
    const leafId = (await setup.github.openItem({ repo: "other/thing", number: 9, kind: "pull" }))!;
    expect(setup.github.view(leafId).review.comments).toEqual([]);
    setup.github.setReviewBody(leafId, "Fine");
    await setup.github.askToReview(leafId, "COMMENT");
    expect(setup.github.view(leafId).item.write.pending).toMatchObject({ kind: "review", comments: [], leftOut: 0 });
  });

  test("a review GitHub refuses leaves the local comments and shows the reason", async () => {
    const setup = await setUp();
    const source = drafts([local("c1", 1, 1, "Why two?")]);
    setup.github.useReviewDrafts(source);
    const leafId = await pullPane(setup);
    setup.gh.answers.set("pulls/9/reviews -X POST", {
      stdout: "",
      error: { kind: "failed", message: "gh: Can not approve your own pull request (HTTP 422)", code: 1 },
    });
    setup.github.setReviewBody(leafId, "Mine");
    await setup.github.askToReview(leafId, "APPROVE");
    await setup.github.confirmWrite(leafId);
    const item = setup.github.view(leafId).item;
    expect(item.write.message).toContain("own pull request");
    expect(item.reviews).toEqual([]);
    expect(item.reviewBody).toBe("Mine");
    expect(source.discarded).toEqual([]);
  });

  test("cancelling the confirmation drops the review and keeps what was written", async () => {
    const setup = await setUp();
    setup.github.useReviewDrafts(drafts([local("c1", 1, 1, "Why two?")]));
    const leafId = await pullPane(setup);
    setup.github.setReviewBody(leafId, "Hmm");
    await setup.github.askToReview(leafId, "COMMENT");
    setup.github.cancelWrite(leafId);
    await setup.github.confirmWrite(leafId);
    expect(writes(setup)).toEqual([]);
    expect(setup.github.view(leafId).item.reviewBody).toBe("Hmm");
  });
});
