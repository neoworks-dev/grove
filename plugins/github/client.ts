// Reads and writes GitHub through the `gh` command line, as the person who is logged in to it. Every
// call is a `gh api` run by the Rust host (`src/gh.rs`), with `--jq` cutting each answer down to the
// fields the pane shows, so a pull request's patches never travel. The runner is a parameter so the
// client runs under `bun test` with a fake.

import {
  classifyFailure,
  failureSentence,
  parseChecks,
  parseComments,
  parseDetail,
  parseFiles,
  parseLines,
  parseObject,
  parsePull,
  parseReviews,
  parseSearch,
  parseThreadComments,
  parseThreads,
  type Check,
  type Comment,
  type FailureKind,
  type ItemDetail,
  type ItemKind,
  type PullDetail,
  type PullFile,
  type Review,
  type ReviewEvent,
  type ReviewLineComment,
  type ReviewThread,
  type SearchResult,
  type ThreadComment,
} from "./model";

/** What the host answers for one run of `gh`. */
export interface GhAnswer {
  stdout: string;
  error: { kind: "missing" | "failed"; message: string; code: number | null } | null;
}

/** One call to the host. A test supplies a fake. */
export type GhRunner = (request: { args: string[]; cwd?: string }) => Promise<GhAnswer>;

/**
 * Where a request body that is too structured for `gh api`'s `-f` fields (a review with line
 * comments) is kept for the length of one call, since `gh` is run with no standard input.
 */
export interface GhPayloads {
  /** Writes the text to a file of its own and resolves to its path. */
  write(text: string): Promise<string>;
  /** Deletes a file `write` made. */
  remove(path: string): Promise<void>;
}

/** A review as it is submitted: what it decides, what it says, and its comments on lines of the commit. */
export interface ReviewSubmission {
  /** The commit the line comments are on. */
  commitId: string;
  event: ReviewEvent;
  body: string;
  comments: readonly ReviewLineComment[];
}

/** A run of `gh` that did not succeed, with what the person can do about it. */
export class GithubError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}

/** How many rows a list asks for; GitHub's search gives at most 100 per page. */
export const LIST_PAGE_SIZE = 50;

/** The fields a list row needs, cut out of a search result. */
const SEARCH_FIELDS =
  "{total: .total_count, items: [.items[] | {number, title, state, draft, comments, updated_at, user: .user.login, " +
  "labels: [.labels[] | {name, color}], pull: (.pull_request != null), merged: (.pull_request.merged_at != null)}]}";

/** The fields of an issue's or pull request's page that both have. */
const ITEM_FIELDS =
  "{number, title, state, draft, body, comments, created_at, updated_at, html_url, merged, additions, deletions, changed_files, " +
  "user: .user.login, assignees: [.assignees[].login], labels: [.labels[] | {name, color}], " +
  "pull: ((.pull_request != null) or (.head != null)), head: {ref: .head.ref, sha: .head.sha}, base: {ref: .base.ref, sha: .base.sha}}";

/** The fields of a comment, as the list of comments and a new comment both print them. */
const COMMENT_FIELDS = "{id, body, created_at, user: .user.login}";

/** The pull request a checked out branch belongs to. */
export interface BranchPull {
  /** `owner/name`. */
  repo: string;
  number: number;
}

/** The fields of a review thread that are read, as GraphQL names them. */
const THREAD_FIELDS =
  "id isResolved isOutdated path line originalLine diffSide comments(first: 100) { nodes { databaseId body createdAt author { login } } }";

/** Cuts a review thread's answer down to what `parseThreads` reads. */
const THREAD_PROGRAM =
  "{id, resolved: .isResolved, outdated: .isOutdated, path, line, originalLine, side: .diffSide, " +
  "comments: [.comments.nodes[] | {id: .databaseId, body, createdAt, author: .author.login}]}";

/** The JSON body GitHub's create-a-review endpoint takes. A comment on one line has no start line. */
export function reviewPayload(submission: ReviewSubmission): Record<string, unknown> {
  const comments = submission.comments.map((comment) => {
    const placed: Record<string, unknown> = { path: comment.path, body: comment.body, line: comment.line, side: "RIGHT" };
    if (comment.startLine < comment.line) {
      placed["start_line"] = comment.startLine;
      placed["start_side"] = "RIGHT";
    }
    return placed;
  });
  const payload: Record<string, unknown> = { commit_id: submission.commitId, event: submission.event, comments };
  if (submission.body !== "") {
    payload["body"] = submission.body;
  }
  return payload;
}

export class GithubClient {
  private authenticated = false;

  constructor(
    private run: GhRunner,
    private payloads?: GhPayloads,
  ) {}

  /** Fails with why GitHub cannot be read: `gh` is missing, or no one is logged in to it. Remembers a success. */
  async checkAccess(): Promise<void> {
    if (this.authenticated) {
      return;
    }
    await this.call(["auth", "status"]);
    this.authenticated = true;
  }

  /** Forgets that a login worked, so the next call looks again. */
  forgetAccess(): void {
    this.authenticated = false;
  }

  /** The repository (`owner/name`) a folder's remote points at. */
  async resolveRepo(directory: string): Promise<string> {
    await this.checkAccess();
    const text = await this.call(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], directory);
    const repo = text.trim();
    if (repo === "") {
      throw new GithubError("noRemote", failureSentence("noRemote", ""));
    }
    return repo;
  }

  /** Issues or pull requests matching a search query, newest change first. */
  async search(query: string): Promise<SearchResult> {
    await this.checkAccess();
    const text = await this.api(
      "search/issues",
      ["-X", "GET", "-f", `q=${query}`, "-f", `per_page=${LIST_PAGE_SIZE}`, "-f", "sort=updated", "-f", "order=desc"],
      SEARCH_FIELDS,
    );
    return parseSearch(text);
  }

  /** Whether an issue number is a pull request, for a number typed without saying which. */
  async kindOf(repo: string, number: number): Promise<ItemKind> {
    const detail = await this.fetchIssue(repo, number);
    return detail.kind;
  }

  /** An issue's page, which is also what GitHub answers for a pull request's number. */
  async fetchIssue(repo: string, number: number): Promise<ItemDetail> {
    await this.checkAccess();
    const text = await this.api(`repos/${repo}/issues/${number}`, [], ITEM_FIELDS);
    return parseDetail(repo, parseObject(text));
  }

  /** A pull request's page. */
  async fetchPull(repo: string, number: number): Promise<PullDetail> {
    await this.checkAccess();
    const text = await this.api(`repos/${repo}/pulls/${number}`, [], ITEM_FIELDS);
    return parsePull(repo, parseObject(text));
  }

  /** The comments under an issue or a pull request, oldest first. */
  async fetchComments(repo: string, number: number): Promise<Comment[]> {
    const text = await this.paged(`repos/${repo}/issues/${number}/comments`, COMMENT_FIELDS);
    return parseComments(parseLines(text));
  }

  /** The files a pull request changes. */
  async fetchFiles(repo: string, number: number): Promise<PullFile[]> {
    const text = await this.paged(
      `repos/${repo}/pulls/${number}/files`,
      "{filename, status, additions, deletions, previous_filename}",
    );
    return parseFiles(parseLines(text));
  }

  /** The reviews a pull request has had, oldest first. */
  async fetchReviews(repo: string, number: number): Promise<Review[]> {
    const text = await this.paged(`repos/${repo}/pulls/${number}/reviews`, "{id, body, state, submitted_at, user: .user.login}");
    return parseReviews(parseLines(text));
  }

  /** The check runs and commit statuses of a commit. */
  async fetchChecks(repo: string, sha: string): Promise<Check[]> {
    await this.checkAccess();
    const runs = await this.api(`repos/${repo}/commits/${sha}/check-runs?per_page=100`, [], ".check_runs[] | {name, status, conclusion, url: .html_url}");
    const statuses = await this.api(`repos/${repo}/commits/${sha}/status`, [], ".statuses[] | {context, state, url: .target_url}");
    return parseChecks(parseLines(runs), parseLines(statuses));
  }

  /** The commit a pull request branched from, which its diff is taken against. */
  async fetchMergeBase(repo: string, baseSha: string, headSha: string): Promise<string> {
    await this.checkAccess();
    const text = await this.api(`repos/${repo}/compare/${baseSha}...${headSha}`, [], ".merge_base_commit.sha");
    return text.trim();
  }

  /** A file's text at a commit; empty when the commit has no such file. */
  async fetchFileText(repo: string, path: string, ref: string): Promise<string> {
    await this.checkAccess();
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    try {
      return await this.call(["api", `repos/${repo}/contents/${encoded}?ref=${ref}`, "-H", "Accept: application/vnd.github.raw+json"]);
    } catch (error) {
      if (error instanceof GithubError && error.kind === "notFound") {
        return "";
      }
      throw error;
    }
  }

  /** Posts a comment under an issue or a pull request and returns it as GitHub stored it. */
  async postComment(repo: string, number: number, body: string): Promise<Comment> {
    await this.checkAccess();
    const text = await this.api(
      `repos/${repo}/issues/${number}/comments`,
      ["-X", "POST", "-f", `body=${body}`],
      COMMENT_FIELDS,
    );
    return parseComments([parseObject(text)])[0];
  }

  /** Closes or reopens an issue or a pull request, and returns its page as GitHub has it now. */
  async setItemState(repo: string, number: number, state: "open" | "closed"): Promise<ItemDetail> {
    await this.checkAccess();
    const text = await this.api(`repos/${repo}/issues/${number}`, ["-X", "PATCH", "-f", `state=${state}`], ITEM_FIELDS);
    return parseDetail(repo, parseObject(text));
  }

  /** Submits a review of a pull request, with its line comments, and returns it as GitHub stored it. */
  async submitReview(repo: string, number: number, submission: ReviewSubmission): Promise<Review> {
    await this.checkAccess();
    const payloads = this.payloads;
    if (payloads === undefined) {
      throw new GithubError("failed", "This window cannot send a review.");
    }
    const path = await payloads.write(JSON.stringify(reviewPayload(submission)));
    try {
      const text = await this.api(
        `repos/${repo}/pulls/${number}/reviews`,
        ["-X", "POST", "--input", path],
        "{id, body, state, submitted_at, user: .user.login}",
      );
      return parseReviews([parseObject(text)])[0];
    } finally {
      await payloads.remove(path).catch(() => {});
    }
  }

  /** The pull request the branch checked out in a directory belongs to, or null when it has none. */
  async findPullOfBranch(directory: string): Promise<BranchPull | null> {
    await this.checkAccess();
    let text: string;
    try {
      text = await this.call(["pr", "view", "--json", "number,url", "--jq", "{number, url}"], directory);
    } catch (error) {
      if (error instanceof GithubError && /no pull requests? found/i.test(error.message)) {
        return null;
      }
      throw error;
    }
    const answer = parseObject(text);
    const found = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(String(answer["url"]));
    if (found === null || typeof answer["number"] !== "number") {
      return null;
    }
    return { repo: found[1], number: answer["number"] };
  }

  /** The review threads of a pull request, in the order GitHub lists them. */
  async fetchThreads(repo: string, number: number): Promise<ReviewThread[]> {
    await this.checkAccess();
    const [owner, name] = repo.split("/");
    const query =
      "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) " +
      `{ pullRequest(number: $number) { reviewThreads(first: 100) { nodes { ${THREAD_FIELDS} } } } } }`;
    const text = await this.api(
      "graphql",
      ["-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`],
      `.data.repository.pullRequest.reviewThreads.nodes[] | ${THREAD_PROGRAM}`,
    );
    return parseThreads(parseLines(text));
  }

  /** Adds a reply to a review thread and returns it as GitHub stored it. */
  async replyToThread(threadId: string, body: string): Promise<ThreadComment> {
    await this.checkAccess();
    const query =
      "mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: " +
      "{pullRequestReviewThreadId: $thread, body: $body}) { comment { databaseId body createdAt author { login } } } }";
    const text = await this.api(
      "graphql",
      ["-f", `query=${query}`, "-f", `thread=${threadId}`, "-f", `body=${body}`],
      ".data.addPullRequestReviewThreadReply.comment | {id: .databaseId, body, createdAt, author: .author.login}",
    );
    return parseThreadComments([parseObject(text)])[0];
  }

  /** Marks a review thread resolved or open again, and returns whether GitHub now has it resolved. */
  async setThreadResolved(threadId: string, resolved: boolean): Promise<boolean> {
    await this.checkAccess();
    let mutation = "unresolveReviewThread";
    if (resolved) {
      mutation = "resolveReviewThread";
    }
    const query = `mutation($thread: ID!) { ${mutation}(input: {threadId: $thread}) { thread { isResolved } } }`;
    const text = await this.api("graphql", ["-f", `query=${query}`, "-f", `thread=${threadId}`], `.data.${mutation}.thread | {resolved: .isResolved}`);
    return parseObject(text)["resolved"] === true;
  }

  /** A `gh api` call whose answer is cut down by a `--jq` program. Parameters go in the path, since `-f` would make it a POST. */
  private api(path: string, extra: string[], program: string): Promise<string> {
    return this.call(["api", path, ...extra, "--jq", program]);
  }

  /** A list endpoint read whole by following its pages, one object per line. */
  private async paged(path: string, fields: string): Promise<string> {
    await this.checkAccess();
    return this.call(["api", `${path}?per_page=100`, "--paginate", "--jq", `.[] | ${fields}`]);
  }

  /** Runs `gh` and returns what it printed, or fails with a `GithubError`. */
  private async call(args: string[], directory?: string): Promise<string> {
    let answer: GhAnswer;
    try {
      answer = await this.run({ args, cwd: directory });
    } catch (error) {
      throw new GithubError("failed", String(error));
    }
    if (answer.error === null) {
      return answer.stdout;
    }
    const kind = classifyFailure(answer.error.kind, answer.error.message);
    if (kind === "unauthenticated") {
      this.authenticated = false;
    }
    throw new GithubError(kind, failureSentence(kind, answer.error.message));
  }
}
