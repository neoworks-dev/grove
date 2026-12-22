// The setup of new worktrees over a host that records the commands instead of running them.

import { WorktreeSetup, type CommandResult } from "../../plugins/worktrees/setup";
import { SetupStore } from "../../plugins/worktrees/setupStore";
import { FakeDataFiles } from "./fakeWorkspace";

export interface FakeSetup {
  setup: WorktreeSetup;
  runs: { command: string; directory: string; environment: Record<string, string> }[];
  /** What a command answers, by its text; the others succeed. */
  results: Record<string, CommandResult>;
}

/** A setup whose memory is in `data`, so that two of them can stand for two runs of the app. */
export function createFakeSetup(data: FakeDataFiles = new FakeDataFiles()): FakeSetup {
  const runs: FakeSetup["runs"] = [];
  const results: FakeSetup["results"] = {};
  const host = {
    async runCommand(command: string, directory: string, environment: Record<string, string>): Promise<CommandResult> {
      runs.push({ command, directory, environment });
      if (command in results) {
        return results[command];
      }
      return { succeeded: true, output: "" };
    },
  };
  return { setup: new WorktreeSetup(host, new SetupStore(data)), runs, results };
}
