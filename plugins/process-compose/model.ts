// What process-compose says about a project and how the pane words it. No state and no host.

/** A process's state as the API sends it. */
export interface ApiProcessState {
  name: string;
  namespace: string;
  status: string;
  /** "Ready", "Not Ready" or "-" without a probe. */
  is_ready: string;
  has_ready_probe: boolean;
  restarts: number;
  exit_code: number;
  pid: number;
  /** Bytes. */
  mem: number;
  /** Percent of one core. */
  cpu: number;
  is_running: boolean;
  /** Nanoseconds since the process started. */
  age: number;
}

/** What a process waits for before it starts. */
export type DependencyCondition = "started" | "healthy" | "completed" | "completed_successfully" | "log_ready";

export interface Dependency {
  name: string;
  condition: DependencyCondition;
}

/** A node of the API's dependency graph, which nests what each process depends on. */
export interface ApiGraphNode {
  name: string;
  dependency_type?: DependencyCondition;
  depends_on?: Record<string, ApiGraphNode>;
}

/** The colour family of a status. */
export type Tone = "good" | "waiting" | "bad" | "quiet";

/** One process as the list shows it. */
export interface ProcessRow {
  name: string;
  namespace: string;
  /** The status in words; a completed process that failed reads "Failed". */
  status: string;
  tone: Tone;
  /** "Ready", "Not ready" or empty without a probe. */
  health: string;
  restarts: number;
  /** The exit code of a process that ended, else null. */
  exitCode: number | null;
  isRunning: boolean;
  /** Seconds since it started, 0 when it is not running. */
  uptime: number;
  /** Percent of one core. */
  cpu: number;
  /** Bytes. */
  memory: number;
  /** What it waits for or why it did not run; empty otherwise. */
  note: string;
}

/** A line of the list: a namespace heading or a process. */
export type ListEntry = { kind: "namespace"; name: string } | { kind: "process"; row: ProcessRow };

const DEFAULT_NAMESPACE = "default";

/** The statuses in which a process has ended. */
const ENDED = new Set(["Completed", "Error", "Skipped"]);

/** The words for what a dependency has to reach. */
const CONDITION_WORDS: Record<DependencyCondition, string> = {
  started: "to start",
  healthy: "to be healthy",
  completed: "to complete",
  completed_successfully: "to complete successfully",
  log_ready: "to print its ready line",
};

/** The status as words, telling a failed completion from a successful one. */
export function statusLabel(state: ApiProcessState): string {
  // A process ended by a signal, as by a stop, has no exit code of its own, which the server sends as -1.
  if (state.status === "Completed" && state.exit_code === -1) {
    return "Stopped";
  }
  if (state.status === "Completed" && state.exit_code !== 0) {
    return "Failed";
  }
  return state.status;
}

/** The colour family of a process's state. */
export function toneOf(state: ApiProcessState): Tone {
  const label = statusLabel(state);
  if (label === "Failed" || label === "Error" || label === "Skipped") {
    return "bad";
  }
  if (label === "Running" && state.is_ready === "Not Ready") {
    return "waiting";
  }
  if (label === "Running" || label === "Launched" || label === "Foreground") {
    return "good";
  }
  if (label === "Completed" || label === "Disabled" || label === "Stopped") {
    return "quiet";
  }
  return "waiting";
}

/** Whether a dependency has reached what its condition asks for. */
function isMet(condition: DependencyCondition, state: ApiProcessState): boolean {
  if (condition === "started") {
    return state.is_running || ENDED.has(state.status);
  }
  if (condition === "healthy" || condition === "log_ready") {
    return state.is_ready === "Ready";
  }
  if (condition === "completed") {
    return state.status === "Completed";
  }
  return state.status === "Completed" && state.exit_code === 0;
}

/** Why a dependency kept a process from running, or empty when it did not. */
function skipCause(dependency: Dependency, state: ApiProcessState): string {
  if (state.status === "Skipped") {
    return `${dependency.name} was skipped`;
  }
  if (state.status === "Error") {
    return `${dependency.name} could not be run`;
  }
  if (state.status === "Completed" && state.exit_code !== 0) {
    return `${dependency.name} exited with ${state.exit_code}`;
  }
  if (state.status === "Completed" && !isMet(dependency.condition, state)) {
    return `${dependency.name} ended before it was ${readinessWord(dependency.condition)}`;
  }
  return "";
}

/** The word for the state a dependency was waited for to reach. */
function readinessWord(condition: Dependency["condition"]): string {
  if (condition === "healthy") {
    return "healthy";
  }
  return "ready";
}

/** What a process waits for, why it was skipped, or that the file disables it. */
export function noteFor(state: ApiProcessState, dependencies: readonly Dependency[], states: ReadonlyMap<string, ApiProcessState>): string {
  if (state.status === "Disabled") {
    return "Disabled in the file";
  }
  if (state.status !== "Pending" && state.status !== "Skipped") {
    return "";
  }
  const parts: string[] = [];
  for (const dependency of dependencies) {
    const other = states.get(dependency.name);
    if (other === undefined) {
      continue;
    }
    if (state.status === "Skipped") {
      const cause = skipCause(dependency, other);
      if (cause !== "") {
        parts.push(cause);
      }
      continue;
    }
    if (!isMet(dependency.condition, other)) {
      parts.push(`${dependency.name} ${CONDITION_WORDS[dependency.condition]}`);
    }
  }
  if (parts.length === 0) {
    return "";
  }
  if (state.status === "Skipped") {
    return `Skipped: ${parts.join(", ")}`;
  }
  return `Waits for ${parts.join(", ")}`;
}

/** The row for a state the server reported. */
export function rowOf(state: ApiProcessState, dependencies: readonly Dependency[], states: ReadonlyMap<string, ApiProcessState>): ProcessRow {
  let health = "";
  if (state.has_ready_probe && state.is_running) {
    health = "Not ready";
    if (state.is_ready === "Ready") {
      health = "Ready";
    }
  }
  let exitCode: number | null = null;
  if (ENDED.has(state.status) && state.status !== "Skipped" && state.exit_code !== -1) {
    exitCode = state.exit_code;
  }
  let uptime = 0;
  if (state.is_running) {
    uptime = Math.floor(state.age / 1e9);
  }
  return {
    name: state.name,
    namespace: state.namespace,
    status: statusLabel(state),
    tone: toneOf(state),
    health,
    restarts: state.restarts,
    exitCode,
    isRunning: state.is_running,
    uptime,
    cpu: state.cpu,
    memory: state.mem,
    note: noteFor(state, dependencies, states),
  };
}

/** The row of a process of a project that is not running, from its file. */
export function idleRow(name: string, namespace: string, disabled: boolean): ProcessRow {
  let status = "Not started";
  let note = "";
  if (disabled) {
    status = "Disabled";
    note = "Disabled in the file";
  }
  return {
    name,
    namespace,
    status,
    tone: "quiet",
    health: "",
    restarts: 0,
    exitCode: null,
    isRunning: false,
    uptime: 0,
    cpu: 0,
    memory: 0,
    note,
  };
}

/** The dependencies of every process, from the nested graph the API answers with. */
export function dependenciesFromGraph(nodes: Record<string, ApiGraphNode>): Map<string, Dependency[]> {
  const found = new Map<string, Dependency[]>();
  const pending = Object.values(nodes);
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined || node.depends_on === undefined) {
      continue;
    }
    const dependencies: Dependency[] = [];
    for (const child of Object.values(node.depends_on)) {
      let condition: DependencyCondition = "started";
      if (child.dependency_type !== undefined) {
        condition = child.dependency_type;
      }
      dependencies.push({ name: child.name, condition });
      pending.push(child);
    }
    found.set(node.name, dependencies);
  }
  return found;
}

/** The rows that match a filter, under namespace headings when there are several namespaces. */
export function listEntries(rows: readonly ProcessRow[], filter: string): ListEntry[] {
  const needle = filter.trim().toLowerCase();
  const matching = rows.filter((row) => {
    return needle === "" || `${row.name} ${row.namespace} ${row.status}`.toLowerCase().includes(needle);
  });
  const sorted = [...matching].sort(compareRows);
  const namespaces = new Set(rows.map((row) => row.namespace));
  const entries: ListEntry[] = [];
  let heading: string | null = null;
  for (const row of sorted) {
    if (namespaces.size > 1 && row.namespace !== heading) {
      heading = row.namespace;
      entries.push({ kind: "namespace", name: heading });
    }
    entries.push({ kind: "process", row });
  }
  return entries;
}

/** Orders rows by namespace, the default one first, then by name with numbers counted as numbers. */
function compareRows(first: ProcessRow, second: ProcessRow): number {
  if (first.namespace !== second.namespace) {
    if (first.namespace === DEFAULT_NAMESPACE) {
      return -1;
    }
    if (second.namespace === DEFAULT_NAMESPACE) {
      return 1;
    }
    return first.namespace.localeCompare(second.namespace);
  }
  return first.name.localeCompare(second.name, undefined, { numeric: true });
}

/**
 * The row a pane shows for the name it selected: that one; else, since scaling renames a process
 * to `name-0`, `name-1` and back, the one of the same process; else the first of the list.
 */
export function selectedRow(rows: readonly ProcessRow[], selected: string): ProcessRow | null {
  const exact = rows.find((row) => row.name === selected);
  if (exact !== undefined) {
    return exact;
  }
  const sorted = [...rows].sort(compareRows);
  if (selected !== "") {
    const base = baseName(selected);
    const renamed = sorted.find((row) => baseName(row.name) === base);
    if (renamed !== undefined) {
      return renamed;
    }
  }
  if (sorted.length === 0) {
    return null;
  }
  return sorted[0];
}

/** A replica's name without its number. */
function baseName(name: string): string {
  return name.replace(/-\d+$/, "");
}

/** A time running, in its two largest units. */
export function formatUptime(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}s`;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  }
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
}

/** A size in memory. */
export function formatMemory(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (megabytes < 1024) {
    return `${megabytes.toFixed(1)} MB`;
  }
  return `${(megabytes / 1024).toFixed(2)} GB`;
}

/**
 * Where the lines a log stream sends first overlap the end of the history read before it, so
 * they are not shown twice. Returns the lines that are new.
 */
export function linesAfter(history: readonly string[], streamed: readonly string[]): string[] {
  const longest = Math.min(history.length, streamed.length);
  for (let length = longest; length > 0; length -= 1) {
    if (overlaps(history, streamed, length)) {
      return streamed.slice(length);
    }
  }
  return [...streamed];
}

/** Whether the last `length` lines of the history are the first of the streamed ones. */
function overlaps(history: readonly string[], streamed: readonly string[], length: number): boolean {
  const start = history.length - length;
  for (let offset = 0; offset < length; offset += 1) {
    if (history[start + offset] !== streamed[offset]) {
      return false;
    }
  }
  return true;
}
