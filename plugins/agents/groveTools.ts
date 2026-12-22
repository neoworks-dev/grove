// The tools Grove offers the daemon's agents, which the buttons of its neoui components call
// (`hx-post="grove.openFile"`). The agents plugin answers them through the editor service and
// the GitHub plugin.

import type { AppTool } from "./contributions";
import type { GithubItemRequest } from "./service";

/** What the open-file tool needs of the agents service. */
export interface FileRevealer {
  /** The absolute path a tool call names; throws when a relative one has nothing to be taken from. */
  resolvePath(path: string): string;
  /** Shows the file in the editor with the cursor on a line, counted from one, and the lines down to `endLine` highlighted when it is given. */
  revealFile(path: string, line: number, endLine?: number): Promise<void>;
}

/** What the open-issue tool needs of the agents service. */
export interface GithubItemOpener {
  /** Shows an issue or a pull request in a GitHub pane; false when the app has none or it could not be made. */
  openGithubItem(request: GithubItemRequest): Promise<boolean>;
}

/** What the checkout tool needs of the agents service. */
export interface BranchCheckout {
  /** Checks a branch out in the shown worktree; resolves to the branch it is on, rejects with why it was refused. */
  checkoutBranch(name: string): Promise<string>;
  /** Checks a pull request's branch out in the shown worktree; resolves to the branch it is on, rejects with why it was refused. */
  checkoutPullRequest(number: number): Promise<string>;
}

/** The tools of Grove: `grove.openFile`, `grove.openIssue` and `grove.checkoutBranch`. */
export function groveTools(app: FileRevealer & GithubItemOpener & BranchCheckout): AppTool[] {
  return [openFileTool(app), openIssueTool(app), checkoutBranchTool(app)];
}

/** `grove.checkoutBranch`: switches the shown worktree to a branch, or to the branch of a pull request. */
function checkoutBranchTool(checkout: BranchCheckout): AppTool {
  return {
    name: "checkoutBranch",
    description:
      "Switches the worktree Grove shows to a branch, or to the branch of a pull request, so the user can review that code in the editor. Give either branch (a local branch, or a remote one such as origin/feature) or pullRequest (its number in the repository of the open folder; this fetches it, forks included). It refuses when the worktree has uncommitted changes, and says so: nothing is stashed or discarded, so tell the user instead of working around it.",
    inputSchema: {
      type: "object",
      properties: {
        branch: { type: "string", description: "The branch to check out, such as feature or origin/feature" },
        pullRequest: { type: "number", description: "The number of a pull request to check out" },
      },
    },
    async run(args) {
      const branch = args["branch"];
      const pullRequest = args["pullRequest"];
      if (typeof branch === "string" && branch !== "" && pullRequest === undefined) {
        const now = await checkout.checkoutBranch(branch);
        return `Checked out ${now}`;
      }
      if (typeof pullRequest === "number" && Number.isInteger(pullRequest) && pullRequest >= 1 && branch === undefined) {
        const now = await checkout.checkoutPullRequest(pullRequest);
        return `Checked out pull request #${pullRequest} as ${now}`;
      }
      throw new Error("checkoutBranch needs either a branch name or the number of a pull request, and not both");
    },
  };
}

/** A repository named `owner/name`. */
const REPOSITORY_PATTERN = /^[\w.-]+\/[\w.-]+$/;

/** `grove.openIssue`: shows an issue or a pull request in Grove's GitHub pane. */
function openIssueTool(github: GithubItemOpener): AppTool {
  return {
    name: "openIssue",
    description:
      "Shows a GitHub issue or pull request in Grove's GitHub pane, with its comments and, for a pull request, its checks, reviews and changed files. The repository is owner/name; kind is issue or pull, and when it is left out Grove looks it up.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "The repository as owner/name" },
        number: { type: "number", description: "The issue or pull request number" },
        kind: { type: "string", enum: ["issue", "pull"], description: "Whether it is an issue or a pull request" },
      },
      required: ["repo", "number"],
    },
    async run(args) {
      const request = itemRequestOf(args);
      if (!(await github.openGithubItem(request))) {
        throw new Error("Grove has no GitHub pane to show it in");
      }
      return `Opened ${describeItem(request)} in Grove`;
    },
  };
}

/** The item a call names, or an error that says what is wrong with it. */
function itemRequestOf(args: Record<string, unknown>): GithubItemRequest {
  const repo = args["repo"];
  if (typeof repo !== "string" || !REPOSITORY_PATTERN.test(repo)) {
    throw new Error("openIssue needs a repo written owner/name");
  }
  const number = args["number"];
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) {
    throw new Error("openIssue needs the number of an issue or pull request");
  }
  return { repo, number, kind: kindOf(args["kind"]) };
}

/** The kind a call names: issue or pull, or null for one it leaves out, which is looked up. */
function kindOf(value: unknown): "issue" | "pull" | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (value === "issue" || value === "pull") {
    return value;
  }
  throw new Error("openIssue takes a kind of issue or pull");
}

/** The words for an item in the tool's answer. */
function describeItem(request: GithubItemRequest): string {
  if (request.kind === "pull") {
    return `pull request ${request.repo}#${request.number}`;
  }
  if (request.kind === "issue") {
    return `issue ${request.repo}#${request.number}`;
  }
  return `${request.repo}#${request.number}`;
}

/** `grove.openFile`: shows a file in Grove's editor, at a line or a range of lines when they are given. */
function openFileTool(files: FileRevealer): AppTool {
  return {
    name: "openFile",
    description:
      "Shows a file in Grove's editor and puts the cursor on a line. The path is absolute or relative to the shown worktree; the line is counted from 1 and defaults to the first. Give endLine as well to point at a block of code: the lines from line to endLine are highlighted until the user edits the file or moves the cursor.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute, or relative to the shown worktree" },
        line: { type: "number", description: "Line to put the cursor on, or the first line of the block, from 1" },
        endLine: { type: "number", description: "The last line of the block to highlight, from 1, not before line" },
      },
      required: ["path"],
    },
    async run(args) {
      const path = args["path"];
      if (typeof path !== "string" || path === "") {
        throw new Error("openFile needs a path");
      }
      const absolute = files.resolvePath(path);
      const line = lineOf(args["line"]);
      const endLine = endLineOf(args["endLine"], line);
      await files.revealFile(absolute, line, endLine);
      if (endLine === undefined) {
        return `Opened ${absolute} at line ${line}`;
      }
      return `Opened ${absolute} with lines ${line} to ${endLine} highlighted`;
    },
  };
}

/** The last line of the range a call asks for, or undefined when it names none; rejects one before the first line. */
function endLineOf(value: unknown, line: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return undefined;
  }
  const endLine = Math.floor(value);
  if (endLine < line) {
    throw new Error(`openFile takes an endLine that is not before the line, and ${endLine} is before ${line}`);
  }
  return endLine;
}

/** The line a call asks for: a whole number from 1, or 1 when it names none. */
function lineOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return 1;
  }
  return Math.floor(value);
}
