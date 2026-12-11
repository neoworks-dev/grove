// What a tool call, a thought or a plan is, as the chat's work rows show it: which kind of work
// (a command, a read, an edit…), the label of its collapsed row, the parts its expanded form
// needs, and the summary of a group of them. The view items say little (a title, a state, a
// result), so the harness's own facts about the call (`ToolFacts`: its kind, tool and input,
// from the session's events) come first, and the title and the result are read when they are
// missing. An unknown tool is a wrench with its own title. Ported from neo-gui (neoworks-harness
// apps/gui, transcript/work.ts). Plain functions, so they are tested without a window.

import type { Component, DiffComponent, ViewItem } from "@suite/protocol/types";
import { blocksText, componentText, hasButtons, oneLine } from "./components";
import { diffStats } from "./diff";
import { count } from "./format";
import type { ToolFacts } from "./timeline";

export type WorkKind = "command" | "read" | "edit" | "search" | "web" | "plan" | "agent" | "tool" | "thought" | "question";

/** The changes one tool call, or a whole turn, made to one file. */
export interface FileChange {
  /** As the tool wrote it, normally absolute. */
  path: string;
  added: number;
  removed: number;
  /** Absent while the call has not said what it changed. */
  diff?: DiffComponent;
}

/** One line of a plan. */
export interface PlanLine {
  text: string;
  done: boolean;
  active: boolean;
}

/** One row of work, ready to draw. */
export interface WorkEntry {
  /** The item's ref. */
  id: string;
  kind: WorkKind;
  item: ViewItem;
  /** What the collapsed row says. */
  label: string;
  /** Still going: its state is pending or running while the turn is. */
  live: boolean;
  failed: boolean;
  /** When it started, in Unix milliseconds. */
  at?: number;
  /** Commands: what was run, what it printed and how it exited. */
  command?: string;
  output?: string;
  exit?: number;
  /** Reads, relative to the session's directory. */
  paths?: string[];
  /** Edits. */
  files?: FileChange[];
  plan?: PlanLine[];
  /** Other tools: the arguments as JSON. */
  input?: string;
  /** Subagents: where the work stands, in a word. */
  status?: string;
}

export interface ClassifyContext {
  facts?: ToolFacts;
  /** The session's directory, which paths are shown relative to. */
  cwd: string;
  /** Whether the turn the item belongs to is running (a pending item is not abandoned). */
  active: boolean;
  /** For a thought, which has no state: whether it is still being written. */
  writing?: boolean;
  at?: number;
}

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first of `keys` that `input` has as a non-empty string. */
function stringOf(input: unknown, keys: readonly string[]): string | undefined {
  if (!isRecord(input)) {
    return undefined;
  }
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") {
      return value;
    }
  }
  return undefined;
}

/** Strings under `keys` of `input`: a string, or a list of them. */
function stringsOf(input: unknown, keys: readonly string[]): string[] {
  if (!isRecord(input)) {
    return [];
  }
  const found: string[] = [];
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") {
      found.push(value);
      continue;
    }
    if (!Array.isArray(value)) {
      continue;
    }
    for (const entry of value) {
      if (typeof entry === "string" && entry !== "") {
        found.push(entry);
      }
    }
  }
  return found;
}

/** `path` relative to `cwd` when it is inside it. */
export function relativePath(path: string, cwd: string): string {
  const base = cwd.replace(/\/+$/, "");
  if (base !== "" && path.startsWith(`${base}/`)) {
    return path.slice(base.length + 1);
  }
  return path;
}

const SHELL_WRAPPER = /^(?:\S*\/)?(?:bash|sh|zsh|dash|fish)\s+-[a-z]*c\s+([\s\S]+)$/;

/** A text without the quotes around it, when it has a matching pair. */
function unquote(text: string): string {
  const first = text[0];
  if ((first === '"' || first === "'") && text.length >= 2 && text.endsWith(first)) {
    return text.slice(1, -1);
  }
  return text;
}

/** A command without the shell it was run through: `bash -lc "ls -la"` is `ls -la`. */
export function stripShell(command: string): string {
  const trimmed = command.trim();
  const match = SHELL_WRAPPER.exec(trimmed);
  if (match === null || match[1] === undefined) {
    return trimmed;
  }
  return unquote(match[1].trim());
}

/** An argv as the command line it stands for, without a shell it was run through. */
function commandOfArgv(argv: readonly string[]): string {
  const shell = /(?:^|\/)(?:bash|sh|zsh|dash|fish)$/.test(argv[0] ?? "");
  const flag = /^-[a-z]*c$/.test(argv[1] ?? "");
  if (shell && flag && argv[2] !== undefined) {
    return argv[2].trim();
  }
  return argv.join(" ");
}

/** Whether a value is a non-empty list of strings. */
function isArgv(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every((part) => typeof part === "string");
}

/** The command a call's input holds: a string, or the argv a harness splits it into. */
function commandOf(input: unknown): string | undefined {
  if (!isRecord(input)) {
    return undefined;
  }
  for (const key of ["command", "cmd"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") {
      return stripShell(value);
    }
    if (isArgv(value)) {
      return commandOfArgv(value);
    }
  }
  return undefined;
}

/** Every component of a tree that `pick` accepts, in order. */
function collect<T>(component: Component, pick: (candidate: Component) => T | undefined, found: T[] = []): T[] {
  const picked = pick(component);
  if (picked !== undefined) {
    found.push(picked);
  }
  if (component.type === "card" || component.type === "row" || component.type === "stack") {
    for (const child of component.children) {
      collect(child, pick, found);
    }
  }
  return found;
}

/** The diffs in a component. */
function diffsOf(component: Component): DiffComponent[] {
  return collect(component, (candidate) => {
    if (candidate.type === "diff") {
      return candidate;
    }
    return undefined;
  });
}

/** The key-value lines in a component. */
function keyValuesOf(component: Component): { key: string; value: string }[] {
  const lists = collect(component, (candidate) => {
    if (candidate.type === "kv") {
      return candidate;
    }
    return undefined;
  });
  return lists.flatMap((list) => list.items);
}

/** The code blocks' text in a component, one after the other. */
function codeOf(component: Component): string {
  const codes = collect(component, (candidate) => {
    if (candidate.type === "code") {
      return candidate.code;
    }
    return undefined;
  });
  return codes.join("\n").replace(/\n+$/, "");
}

const PATH_KEYS = ["path", "file_path", "filePath", "file", "filename", "notebook_path"];
const PATHS_KEYS = ["paths", "files", "file_paths"];
const QUERY_KEYS = ["query", "pattern", "q", "regex", "search", "glob", "prompt"];
const TARGET_KEYS = ["path", "directory", "dir", "include", "cwd", "app"];
const URL_KEYS = ["url", "uri", "href"];

/** The kind of work each tool is, by the name harnesses give it. */
const TOOLS: Record<string, WorkKind> = {
  bash: "command",
  shell: "command",
  exec: "command",
  exec_command: "command",
  run_command: "command",
  terminal: "command",
  read: "read",
  read_file: "read",
  view: "read",
  write: "edit",
  edit: "edit",
  multiedit: "edit",
  apply_patch: "edit",
  str_replace_editor: "edit",
  notebookedit: "edit",
  grep: "search",
  glob: "search",
  search: "search",
  find: "search",
  tools_search: "search",
  websearch: "web",
  web_search: "web",
  webfetch: "web",
  web_fetch: "web",
  fetch: "web",
  todo_write: "plan",
  todowrite: "plan",
  update_plan: "plan",
  delegate: "agent",
  task: "agent",
  agent: "agent",
  subagent: "agent",
};

/** A title without the guest's name in front: `claude: Read x` is `Read x`, but `bash: ls` stays. */
function withoutGuest(title: string, agent: string | undefined): string {
  if (agent !== undefined && title.startsWith(`${agent}: `)) {
    return title.slice(agent.length + 2);
  }
  const match = /^([a-z][\w-]*): (.+)$/i.exec(title);
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return title;
  }
  if (match[1].toLowerCase() in TOOLS) {
    return title;
  }
  if (kindOfTitle(match[2]) === undefined) {
    return title;
  }
  return match[2];
}

/** A title as `verb rest`, with the guest's name in front taken off. */
function splitTitle(label: string, agent: string | undefined): { verb: string; rest: string } {
  const text = withoutGuest(oneLine(label), agent);
  const match = /^(\S+?)(?::\s*|\s+|$)(.*)$/.exec(text);
  if (match === null) {
    return { verb: "", rest: "" };
  }
  return { verb: (match[1] ?? "").toLowerCase(), rest: match[2] ?? "" };
}

/** The kind of work a title reads as, by its first word; undefined when it says nothing. */
function kindOfTitle(title: string): WorkKind | undefined {
  const verbMatch = /^([a-z_$]+)/i.exec(title);
  let verb = "";
  if (verbMatch !== null && verbMatch[1] !== undefined) {
    verb = verbMatch[1].toLowerCase();
  }
  if (/^update todos?$/i.test(title)) {
    return "plan";
  }
  if (/^(?:bash|sh|shell|zsh|run|exec|execute|\$)$/.test(verb) || title.startsWith("$")) {
    return "command";
  }
  if (/^(?:read|cat|view|open)$/.test(verb)) {
    return "read";
  }
  if (/^(?:edit|write|create|update|delete|remove|move|rename|patch|apply)$/.test(verb)) {
    return "edit";
  }
  if (/^(?:fetch|webfetch|websearch|curl|browse)$/.test(verb)) {
    return "web";
  }
  if (!/^(?:search|grep|glob|find|rg)$/.test(verb)) {
    return undefined;
  }
  if (/\bweb\b/i.test(title)) {
    return "web";
  }
  return "search";
}

/** Whether a search call searches the web rather than code. */
function looksWeb(facts: ToolFacts | undefined, label: string): boolean {
  let tool = "";
  if (facts !== undefined && facts.tool !== undefined) {
    tool = facts.tool;
  }
  return /web|fetch|http|url|browse/i.test(`${tool} ${label}`);
}

/** The kind of work the harness's own word for a call stands for. */
function kindOfFacts(facts: ToolFacts | undefined, label: string): WorkKind | undefined {
  if (facts === undefined) {
    return undefined;
  }
  if (facts.tool !== undefined) {
    const byTool = TOOLS[facts.tool.toLowerCase()];
    if (byTool !== undefined) {
      return byTool;
    }
  }
  switch (facts.kind) {
    case "execute":
      return "command";
    case "read":
      return "read";
    case "edit":
    case "delete":
    case "move":
      return "edit";
    case "fetch":
      return "web";
    case "search":
      if (looksWeb(facts, label)) {
        return "web";
      }
      return "search";
    default:
      return undefined;
  }
}

/** Which kind of work a tool call is: the harness's word for it, else its title, else its result. */
function kindOfCall(facts: ToolFacts | undefined, label: string, component: Component): WorkKind {
  const byFacts = kindOfFacts(facts, label);
  if (byFacts !== undefined) {
    return byFacts;
  }
  const { verb, rest } = splitTitle(label, facts?.agent);
  const byTitle = kindOfTitle(`${verb} ${rest}`);
  if (byTitle !== undefined) {
    return byTitle;
  }
  if (/^\S+ · /.test(label)) {
    return "agent";
  }
  if (diffsOf(component).length > 0) {
    return "edit";
  }
  return "tool";
}

/** A question to answer, or an answered one: a permission request or a choice. */
export function isQuestion(item: ViewItem): boolean {
  if (item.kind !== "tool") {
    return false;
  }
  return item.ref.startsWith("p-") || item.ref.startsWith("q-") || hasButtons(item.component);
}

/**
 * A permission request that was allowed: the call it asked about runs and has a row of its own,
 * so the answer would only say "yes" twice. A denied one stays, since it says why the call failed.
 */
export function isAllowedPermission(item: ViewItem): boolean {
  return item.kind === "tool" && item.ref.startsWith("p-") && item.state === "done";
}

/** The agent's todo list as an item (the daemon keeps one per agent). */
export function isPlanItem(item: ViewItem): boolean {
  return item.kind === "tool" && (item.ref === "plan" || item.ref.startsWith("plan-"));
}

/** The call that wrote a plan: the plan has an item of its own, so showing the call as well would say the same twice. */
export function isPlanCall(item: ViewItem, facts: ToolFacts | undefined): boolean {
  if (item.kind !== "tool" || isPlanItem(item) || isQuestion(item)) {
    return false;
  }
  return kindOfCall(facts, item.label ?? "", item.component) === "plan";
}

/** One task line of a plan, as the daemon draws it: the current one marked `◐`. */
function planLine(raw: string, checked: boolean | undefined): PlanLine {
  const active = raw.startsWith("◐");
  let text = raw;
  if (active) {
    text = raw.replace(/^◐\s*/, "");
  }
  return { text, done: checked === true, active };
}

/** The lines of a plan item, as the daemon draws them: a task list. */
function planLines(component: Component): PlanLine[] {
  const lines: PlanLine[] = [];
  const texts = collect(component, (candidate) => {
    if (candidate.type === "text") {
      return candidate;
    }
    return undefined;
  });
  for (const text of texts) {
    for (const block of text.blocks) {
      if (block.type !== "list") {
        continue;
      }
      for (const entry of block.items) {
        lines.push(planLine(blocksText(entry.blocks).trim(), entry.checked));
      }
    }
  }
  return lines;
}

/** The changes the diffs of a result make, one per file (a file changed twice is summed). */
function changesOf(component: Component): FileChange[] {
  const changes = diffsOf(component).map((diff) => {
    const stats = diffStats(diff.lines);
    return { path: diff.path ?? "", added: stats.added, removed: stats.removed, diff };
  });
  return mergeChanges(changes);
}

/** Adds a later change of the same file to what is known of it: counts summed, the diffs' lines one after the other. */
function addChange(seen: FileChange, change: FileChange): void {
  seen.added += change.added;
  seen.removed += change.removed;
  if (change.diff === undefined) {
    return;
  }
  let earlier: DiffComponent["lines"] = [];
  if (seen.diff !== undefined) {
    earlier = seen.diff.lines;
  }
  seen.diff = { type: "diff", path: change.path, lines: [...earlier, ...change.diff.lines] };
}

/** Changes to the same file in one. */
export function mergeChanges(changes: readonly FileChange[]): FileChange[] {
  const byPath = new Map<string, FileChange>();
  for (const change of changes) {
    const seen = byPath.get(change.path);
    if (seen === undefined) {
      byPath.set(change.path, { ...change });
      continue;
    }
    addChange(seen, change);
  }
  return [...byPath.values()];
}

/** Every file the entries of a turn changed, in the order they were first touched. */
export function changedFiles(entries: readonly WorkEntry[]): FileChange[] {
  const all: FileChange[] = [];
  for (const entry of entries) {
    if (entry.kind === "edit" && !entry.failed && entry.files !== undefined) {
      all.push(...entry.files);
    }
  }
  return mergeChanges(all).filter((change) => change.diff !== undefined);
}

const EXIT_CODE = /\bexit(?:ed)?(?:\s+with)?(?:\s+(?:status|code))?[\s:=]+(-?\d+)\b/gi;

/** The exit status a command's result mentions: a `kv` line, or `Exit code 1` in its output. */
function exitOf(keyValues: readonly { key: string; value: string }[], output: string): number | undefined {
  for (const entry of keyValues) {
    if (!/^exit/i.test(entry.key)) {
      continue;
    }
    const code = Number.parseInt(entry.value, 10);
    if (!Number.isNaN(code)) {
      return code;
    }
  }
  let found: number | undefined;
  for (const match of output.slice(-600).matchAll(EXIT_CODE)) {
    found = Number(match[1]);
  }
  return found;
}

/** The label of a collapsed read: the first path, and how many more there are. */
function readLabel(paths: readonly string[]): string {
  const [first, ...more] = paths;
  if (first === undefined) {
    return "Read file";
  }
  if (more.length === 0) {
    return `Read ${first}`;
  }
  return `Read ${first} (+${more.length} more)`;
}

/** The label of a search: what for, and where. */
function searchLabel(query: string | undefined, target: string | undefined): string {
  if (query === undefined) {
    return "Searched code";
  }
  if (target === undefined) {
    return `Searched ${query}`;
  }
  return `Searched ${query} in ${target}`;
}

/** The label of a web call: the address fetched, else what was searched for. */
function webLabel(facts: ToolFacts | undefined, rest: string): string {
  const input = facts?.rawInput;
  const url = stringOf(input, URL_KEYS);
  if (url !== undefined) {
    return `Fetched ${url}`;
  }
  let query = stringOf(input, QUERY_KEYS);
  if (query === undefined && rest !== "") {
    query = rest;
  }
  if (query === undefined) {
    return "Searched the web";
  }
  return `Searched the web for ${query}`;
}

/** The state of a subagent's work in a word. */
function statusWord(item: ViewItem, active: boolean): string {
  switch (item.state) {
    case "running":
      return "running";
    case "pending":
      if (active) {
        return "starting";
      }
      return "stopped";
    case "failed":
      return "failed";
    default:
      return "done";
  }
}

/** The arguments of a call as JSON for the expanded form, cut so one call cannot fill the window. */
function inputText(input: unknown): string | undefined {
  if (input === undefined) {
    return undefined;
  }
  let text: string | undefined;
  if (typeof input === "string") {
    text = input;
  } else {
    text = JSON.stringify(input, null, 2);
  }
  if (text === undefined || text === "{}") {
    return undefined;
  }
  return text.slice(0, 4000);
}

/** The paths a call's input names, else the one its title ends with. */
function pathsOf(input: unknown, rest: string): string[] {
  const named = [...stringsOf(input, PATH_KEYS), ...stringsOf(input, PATHS_KEYS)];
  if (named.length > 0 || rest === "") {
    return named;
  }
  return [rest];
}

/** What was run: the input's command, else the result's `command` line, else the title's. */
function commandText(input: unknown, keyValues: readonly { key: string; value: string }[], verb: string, rest: string, label: string): string {
  const given = commandOf(input);
  if (given !== undefined) {
    return given;
  }
  const listed = keyValues.find((entry) => entry.key.toLowerCase() === "command");
  if (listed !== undefined) {
    return listed.value;
  }
  if (/^(?:bash|sh|shell|zsh|run|exec|execute)$/.test(verb)) {
    return rest;
  }
  return label;
}

/** A key-value result's output lines, when a command's result has no code. */
function keyValueOutput(items: readonly { key: string; value: string }[]): string {
  const output = items.find((entry) => /^(?:output|stdout|stderr)$/i.test(entry.key));
  if (output === undefined) {
    return "";
  }
  return output.value;
}

/** A thought as one line: its first heading, else its first sentence. */
export function thoughtPreview(component: Component): string | undefined {
  const text = componentText(component).trim();
  if (text === "") {
    return undefined;
  }
  const firstLine = oneLine(text.split(/\n+/)[0] ?? "")
    .replace(/^#+\s*/, "")
    .replace(/^\*\*(.+)\*\*$/, "$1");
  const sentenceMatch = /^(.+?[.!?])(?:\s|$)/.exec(firstLine);
  let sentence = firstLine;
  if (sentenceMatch !== null && sentenceMatch[1] !== undefined) {
    sentence = sentenceMatch[1];
  }
  if (sentence.length > 100) {
    return `${sentence.slice(0, 99)}…`;
  }
  return sentence;
}

/** Whether an item is still going: a thought being written, or a call pending or running in a live turn. */
function isLive(item: ViewItem, context: ClassifyContext): boolean {
  if (item.kind === "thought") {
    return context.writing === true;
  }
  return context.active && (item.state === "running" || item.state === "pending");
}

/** A command's entry: what was run, its output and exit, under what it was for when the agent said. */
function commandEntry(entry: WorkEntry, input: unknown, verb: string, rest: string): WorkEntry {
  const item = entry.item;
  const keyValues = keyValuesOf(item.component);
  const command = commandText(input, keyValues, verb, rest, entry.label);
  let output = codeOf(item.component);
  if (output === "") {
    output = keyValueOutput(keyValues);
  }
  const shown = stripShell(command.replace(/^`|`$/g, ""));
  let heading = oneLine(shown);
  const description = item.description;
  if (description !== undefined && description.trim() !== "") {
    heading = oneLine(description);
  } else if (entry.live) {
    heading = `Running ${heading}`;
  }
  return { ...entry, kind: "command", command: shown, label: heading, output, exit: exitOf(keyValues, output) };
}

/** An edit's entry: the files its diffs changed, else the file its input names. */
function editEntry(entry: WorkEntry, input: unknown, rest: string, cwd: string): WorkEntry {
  const changes = changesOf(entry.item.component).map((change) => ({ ...change, path: relativePath(change.path, cwd) }));
  let files = changes;
  if (files.length === 0) {
    files = pathsOf(input, rest)
      .slice(0, 1)
      .map((path) => ({ path: relativePath(path, cwd), added: 0, removed: 0 }));
  }
  return { ...entry, kind: "edit", files, label: `Changed ${count(Math.max(files.length, 1), "file")}` };
}

/** A search's entry: what for, and where. */
function searchEntry(entry: WorkEntry, input: unknown, rest: string, cwd: string): WorkEntry {
  let query = stringOf(input, QUERY_KEYS);
  if (query === undefined && rest !== "") {
    query = rest;
  }
  let target = stringOf(input, TARGET_KEYS);
  if (target !== undefined) {
    target = relativePath(target, cwd);
  }
  return { ...entry, kind: "search", label: searchLabel(query, target), output: componentText(entry.item.component) };
}

/** A plan item's entry, with its lines. */
function planEntry(entry: WorkEntry): WorkEntry {
  const owner = /^(.+): /.exec(entry.label);
  let label = "Plan updated";
  if (owner !== null && owner[1] !== undefined) {
    label = `${owner[1]}: Plan updated`;
  }
  return { ...entry, live: false, kind: "plan", label, plan: planLines(entry.item.component) };
}

/** A thought's entry: its first sentence, or "Thinking" while it is written. */
function thoughtEntry(entry: WorkEntry): WorkEntry {
  let label = thoughtPreview(entry.item.component) ?? "Thought";
  if (entry.live) {
    label = "Thinking";
  }
  return { ...entry, kind: "thought", label };
}

/** The entry of a call no other kind fits: its title, its arguments and its output. */
function toolEntry(entry: WorkEntry, input: unknown): WorkEntry {
  let label = entry.label;
  if (label === "") {
    label = "Tool call";
  }
  return { ...entry, kind: "tool", label, input: inputText(input), output: componentText(entry.item.component) };
}

/** The entry of a call of a known kind that is neither a question, a plan nor a thought. */
function callEntry(entry: WorkEntry, context: ClassifyContext): WorkEntry {
  const { facts, cwd, active } = context;
  const item = entry.item;
  const kind = kindOfCall(facts, entry.label, item.component);
  const { verb, rest } = splitTitle(entry.label, facts?.agent);
  const input = facts?.rawInput;
  switch (kind) {
    case "command":
      return commandEntry(entry, input, verb, rest);
    case "read": {
      const paths = pathsOf(input, rest).map((path) => relativePath(path, cwd));
      return { ...entry, kind, paths, label: readLabel(paths) };
    }
    case "edit":
      return editEntry(entry, input, rest, cwd);
    case "search":
      return searchEntry(entry, input, rest, cwd);
    case "web":
      return { ...entry, kind, label: webLabel(facts, rest), output: componentText(item.component) };
    case "agent":
      return { ...entry, kind, label: entry.label || "Subagent", status: statusWord(item, active), output: componentText(item.component) };
    case "plan":
      return { ...entry, kind: "tool", label: entry.label || "Plan" };
    default:
      return toolEntry(entry, input);
  }
}

/** Makes the entry of one view item: a tool call, a thought, a plan or a question. */
export function classify(item: ViewItem, context: ClassifyContext): WorkEntry {
  const entry: WorkEntry = {
    id: item.ref,
    kind: "tool",
    item,
    label: item.label ?? "",
    live: isLive(item, context),
    failed: item.state === "failed",
    at: context.at,
  };
  if (item.kind === "thought") {
    return thoughtEntry(entry);
  }
  if (isQuestion(item)) {
    return { ...entry, kind: "question", label: entry.label || "a question" };
  }
  if (isPlanItem(item)) {
    return planEntry(entry);
  }
  return callEntry(entry, context);
}

/** How each kind of work reads in a summary, most important first. */
const SUMMARY: readonly {
  kind: WorkKind;
  /** How many of it a group holds. */
  amount: (entries: readonly WorkEntry[]) => number;
  say: (amount: number) => string;
}[] = [
  { kind: "command", amount: (entries) => entries.length, say: (amount) => `ran ${count(amount, "command")}` },
  {
    kind: "edit",
    amount: (entries) => new Set(entries.flatMap((entry) => (entry.files ?? []).map((file) => file.path))).size,
    say: (amount) => `changed ${count(amount, "file")}`,
  },
  { kind: "agent", amount: (entries) => entries.length, say: (amount) => `delegated ${count(amount, "task")}` },
  { kind: "search", amount: (entries) => entries.length, say: (amount) => `searched code ${count(amount, "time")}` },
  { kind: "web", amount: (entries) => entries.length, say: (amount) => `searched the web ${count(amount, "time")}` },
  {
    kind: "read",
    amount: (entries) => new Set(entries.flatMap((entry) => entry.paths ?? [])).size,
    say: (amount) => `read ${count(amount, "file")}`,
  },
  { kind: "tool", amount: (entries) => entries.length, say: (amount) => `used ${count(amount, "tool")}` },
  { kind: "plan", amount: (entries) => entries.length, say: () => "updated the plan" },
];

/** The kind of work that stands for a group: its most important, whose icon its header wears. */
export function leadKind(entries: readonly WorkEntry[]): WorkKind {
  for (const spec of SUMMARY) {
    if (entries.some((entry) => entry.kind === spec.kind)) {
      return spec.kind;
    }
  }
  const first = entries[0];
  if (first === undefined) {
    return "tool";
  }
  return first.kind;
}

/** `A and B`, `A, B, and C`. */
function joinParts(parts: readonly string[]): string {
  if (parts.length <= 2) {
    return parts.join(" and ");
  }
  return `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
}

/**
 * What a group of entries did, from its two most important kinds of work: `Ran 3 commands and
 * changed 2 files`. Whatever else it did is `performed 4 other actions`.
 */
export function groupSummary(entries: readonly WorkEntry[]): string {
  const present = SUMMARY.map((spec) => ({ spec, own: entries.filter((entry) => entry.kind === spec.kind) })).filter(
    (kind) => kind.own.length > 0,
  );
  if (present.length === 0) {
    return "Thought";
  }
  const parts = present.slice(0, 2).map((kind) => kind.spec.say(kind.spec.amount(kind.own)));
  const rest = present.slice(2).reduce((sum, kind) => sum + kind.own.length, 0);
  if (rest > 0) {
    parts.push(`performed ${count(rest, "other action")}`);
  }
  const text = joinParts(parts);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The entry a running group is busy with: the latest that is live, else the last. */
export function activeEntry(entries: readonly WorkEntry[]): WorkEntry | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry !== undefined && entry.live) {
      return entry;
    }
  }
  return entries.at(-1);
}

/** What a group's header says: its one entry's label, the live entry's while it runs, else the summary. */
export function groupLabel(entries: readonly WorkEntry[], live: boolean): string {
  if (entries.length === 1 && entries[0] !== undefined) {
    return entries[0].label;
  }
  if (!live) {
    return groupSummary(entries);
  }
  const active = activeEntry(entries);
  if (active === undefined) {
    return "";
  }
  return active.label;
}
