// The compose files of a worktree: which there are, which one overrides it, and what a project
// that is not running would have, read from its YAML. The names are the ones process-compose
// discovers itself (`src/loader/loader.go`).

import { load } from "js-yaml";
import type { Dependency, DependencyCondition } from "./model";

/** The names process-compose loads by itself, in its order of preference. */
const DEFAULT_NAMES = ["compose.yml", "compose.yaml", "process-compose.yml", "process-compose.yaml"];

/** The override names process-compose adds to a default file, in its order of preference. */
const OVERRIDE_NAMES = [
  "compose.override.yml",
  "compose.override.yaml",
  "process-compose.override.yml",
  "process-compose.override.yaml",
];

/** A variant such as `process-compose.dev.yaml`, which is loaded when it is picked. */
const VARIANT_NAME = /^process-compose\.[\w-]+\.ya?ml$/;

/** The names Docker uses too, so such a file counts only when it lists processes. */
const DOCKER_NAMES = new Set(["compose.yml", "compose.yaml"]);

/** What a compose file says about one process. */
export interface ComposeProcess {
  name: string;
  namespace: string;
  disabled: boolean;
  command: string;
  directory: string;
  description: string;
  environment: string[];
  dependencies: Dependency[];
}

/** A compose file the person can start, with the override that goes with it. */
export interface ComposeChoice {
  name: string;
  override: string | null;
}

/** Whether a file is one a project is made of, so a change to it matters. */
export function isProjectFile(name: string): boolean {
  return DEFAULT_NAMES.includes(name) || OVERRIDE_NAMES.includes(name) || VARIANT_NAME.test(name) || name === ".env";
}

/** The files of a directory that may hold a project, the preferred one first. */
export function candidateNames(names: readonly string[]): string[] {
  const preferred = [...DEFAULT_NAMES].sort((first, second) => Number(DOCKER_NAMES.has(first)) - Number(DOCKER_NAMES.has(second)));
  const found = preferred.filter((name) => names.includes(name));
  const variants = names.filter((name) => VARIANT_NAME.test(name) && !OVERRIDE_NAMES.includes(name)).sort();
  return [...found, ...variants];
}

/** The choices among candidates, leaving out Docker's files, each with its override. */
export function composeChoices(names: readonly string[], texts: ReadonlyMap<string, string>): ComposeChoice[] {
  let override: string | null = null;
  const found = OVERRIDE_NAMES.find((name) => names.includes(name));
  if (found !== undefined) {
    override = found;
  }
  const usable = candidateNames(names).filter((name) => !DOCKER_NAMES.has(name) || listsProcesses(texts.get(name)));
  return usable.map((name) => ({ name, override }));
}

/** Whether a file has a `processes` map. A file that does not parse counts, so its error is shown. */
function listsProcesses(text: string | undefined): boolean {
  if (text === undefined) {
    return false;
  }
  try {
    return isRecord(asRecord(load(text)).processes);
  } catch {
    return true;
  }
}

/** Whether a value is a mapping. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A value as a mapping, empty when it is none. */
function asRecord(value: unknown): Record<string, unknown> {
  if (isRecord(value)) {
    return value;
  }
  return {};
}

/** A value as text, empty when it is none. */
function asText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return "";
}

/**
 * The processes of a project's files, later files laid over earlier ones. Throws when one does
 * not parse.
 */
export function composeProcesses(texts: readonly string[]): ComposeProcess[] {
  const merged = new Map<string, Record<string, unknown>>();
  for (const text of texts) {
    for (const [name, definition] of Object.entries(asRecord(asRecord(load(text)).processes))) {
      merged.set(name, { ...merged.get(name), ...asRecord(definition) });
    }
  }
  return [...merged].map(([name, definition]) => processOf(name, definition));
}

/** One process as its definition says. */
function processOf(name: string, definition: Record<string, unknown>): ComposeProcess {
  let namespace = asText(definition.namespace);
  if (namespace === "") {
    namespace = "default";
  }
  let environment: string[] = [];
  if (Array.isArray(definition.environment)) {
    environment = definition.environment.map(String);
  }
  return {
    name,
    namespace,
    disabled: definition.disabled === true,
    command: asText(definition.command),
    directory: asText(definition.working_dir),
    description: asText(definition.description),
    environment,
    dependencies: dependenciesOf(definition.depends_on),
  };
}

/** The `depends_on` of a definition. */
function dependenciesOf(value: unknown): Dependency[] {
  return Object.entries(asRecord(value)).map(([name, entry]) => {
    const condition = asText(asRecord(entry).condition).replace(/^process_/, "");
    if (condition === "") {
      return { name, condition: "started" };
    }
    return { name, condition: condition as DependencyCondition };
  });
}
