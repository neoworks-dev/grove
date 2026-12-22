// Runs the setup commands of a repository's `grove.config.yaml` in a new worktree. The file is
// checked in, so its commands are whatever the repository's author wrote: none runs before the user
// has seen them and said yes. The yes holds until the commands change.

import type { Worktree } from "../../../src/shared/types";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { SetupCommands, WorktreesConfig } from "./config";
import type { SetupStore } from "./setupStore";

/** How a command ended, with the end of what it wrote. */
export interface CommandResult {
  succeeded: boolean;
  output: string;
}

/** What setting up asks of the native host. */
export interface SetupHost {
  /** Runs a line of shell in a directory with these variables added, and answers once it ends. */
  runCommand(command: string, directory: string, environment: Record<string, string>): Promise<CommandResult>;
}

/** A command that failed, with the end of what it wrote. */
export interface FailedCommand {
  command: string;
  output: string;
}

/** Where the setup of one worktree is. One that succeeded is gone. */
export type SetupState =
  | { step: "asking"; worktree: Worktree; commands: string[] }
  | { step: "running"; worktree: Worktree; command: string }
  | { step: "failed"; worktree: Worktree; failures: FailedCommand[] };

/** What a setup that waits for the user goes on with. */
interface WaitingSetup {
  repoPath: string;
  config: WorktreesConfig;
}

export class WorktreeSetup {
  private states = new Map<string, SetupState>();
  private waiting = new Map<string, WaitingSetup>();
  private changes: ChangeSignal = createChangeSignal();

  constructor(
    private host: SetupHost,
    private store: SetupStore,
  ) {}

  /** The setups of these worktrees that wait for the user, run, or failed. Reactive. */
  statesOf(worktrees: Worktree[]): SetupState[] {
    this.changes.track();
    const states: SetupState[] = [];
    for (const worktree of worktrees) {
      const state = this.states.get(worktree.id);
      if (state !== undefined) {
        states.push(state);
      }
    }
    return states;
  }

  /**
   * Sets a new worktree up: runs its commands when the user allowed exactly these before, and asks
   * otherwise. Resolves once they ended or the question is there. `worktrees` are all of the
   * repository's, which the ports are divided over.
   */
  async begin(repoPath: string, config: WorktreesConfig, worktree: Worktree, worktrees: Worktree[]): Promise<void> {
    const record = await this.store.recordFor(repoPath);
    if (commandsToRun(config.setup, record.onceDone).length === 0) {
      return;
    }
    await this.store.update(repoPath, { portSlots: assignPortSlots(record.portSlots, worktrees) });
    if (isSameSetup(record.trusted, config.setup)) {
      await this.run(repoPath, config, worktree);
      return;
    }
    this.waiting.set(worktree.id, { repoPath, config });
    // Saying yes allows all of them, so the ones that already ran for another worktree are shown too.
    this.show({ step: "asking", worktree, commands: commandsToRun(config.setup, false) });
  }

  /** The user allows the commands they were shown: remembers that and runs them. */
  async allow(worktree: Worktree): Promise<void> {
    const waiting = this.waiting.get(worktree.id);
    if (waiting === undefined) {
      return;
    }
    this.waiting.delete(worktree.id);
    await this.store.update(waiting.repoPath, { trusted: waiting.config.setup });
    await this.run(waiting.repoPath, waiting.config, worktree);
  }

  /** Takes a worktree's question or failure away. A question that is dismissed runs nothing, and the next new worktree asks again. */
  dismiss(worktreeId: string): void {
    this.waiting.delete(worktreeId);
    this.states.delete(worktreeId);
    this.changes.notify();
  }

  /** Runs the commands one after another. One that fails does not keep the next from running. */
  private async run(repoPath: string, config: WorktreesConfig, worktree: Worktree): Promise<void> {
    const record = await this.store.recordFor(repoPath);
    const commands = commandsToRun(config.setup, record.onceDone);
    if (config.setup.once.length > 0) {
      // Before they run, so that a second worktree made meanwhile does not run them as well.
      await this.store.update(repoPath, { onceDone: true });
    }
    const environment = worktreeEnvironment(worktree, config, record.portSlots[worktree.id]);
    const failures: FailedCommand[] = [];
    for (const command of commands) {
      this.show({ step: "running", worktree, command });
      const result = await this.runOne(command, worktree.path, environment);
      if (!result.succeeded) {
        failures.push({ command, output: result.output });
      }
    }
    if (failures.length > 0) {
      this.show({ step: "failed", worktree, failures });
      return;
    }
    this.dismiss(worktree.id);
  }

  /** Runs one command. One that cannot be started has failed, with the reason as its output. */
  private async runOne(command: string, directory: string, environment: Record<string, string>): Promise<CommandResult> {
    try {
      return await this.host.runCommand(command, directory, environment);
    } catch (error) {
      if (error instanceof Error) {
        return { succeeded: false, output: error.message };
      }
      return { succeeded: false, output: String(error) };
    }
  }

  /** Makes this the state of its worktree's setup. */
  private show(state: SetupState): void {
    this.states.set(state.worktree.id, state);
    this.changes.notify();
  }
}

/** The commands a new worktree gets, in order; the ones for the first worktree only until they were run. */
function commandsToRun(setup: SetupCommands, onceDone: boolean): string[] {
  if (onceDone) {
    return setup.perWorktree;
  }
  return [...setup.once, ...setup.perWorktree];
}

/** Whether the commands the user allowed are these, word for word. */
function isSameSetup(trusted: SetupCommands | null, setup: SetupCommands): boolean {
  if (trusted === null) {
    return false;
  }
  return JSON.stringify([trusted.once, trusted.perWorktree]) === JSON.stringify([setup.once, setup.perWorktree]);
}

/** Each worktree's block of ports: the one it has, or the lowest that is free. One that is gone gives its block back. */
export function assignPortSlots(existing: Record<string, number>, worktrees: Worktree[]): Record<string, number> {
  const slots: Record<string, number> = {};
  for (const { id } of worktrees) {
    if (existing[id] !== undefined) {
      slots[id] = existing[id];
    }
  }
  const used = new Set(Object.values(slots));
  for (const { id } of worktrees) {
    if (slots[id] === undefined) {
      slots[id] = lowestFree(used);
      used.add(slots[id]);
    }
  }
  return slots;
}

/** The lowest number from 0 that is not in a set. */
function lowestFree(used: Set<number>): number {
  let slot = 0;
  while (used.has(slot)) {
    slot += 1;
  }
  return slot;
}

/** The variables a worktree's commands get: what it is called and where it is, and its ports as `PORT_0` and on. */
export function worktreeEnvironment(worktree: Worktree, config: WorktreesConfig, portSlot: number): Record<string, string> {
  const environment: Record<string, string> = {
    WT_ID: worktree.id,
    WT_NAME: worktree.name,
    WT_PATH: worktree.path,
    WT_BRANCH: worktree.branch,
  };
  const firstPort = config.ports.start + portSlot * config.ports.count;
  for (let index = 0; index < config.ports.count; index += 1) {
    environment[`PORT_${index}`] = String(firstPort + index);
  }
  return environment;
}
