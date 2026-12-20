// Orchestrates worktree lifecycle: git add/remove, port-slot assignment,
// and setup command execution. Ties together git, config, ports, and state.

import { exec } from 'child_process'
import { promisify } from 'util'
import { basename, resolve, join } from 'path'
import type { Worktree, WorkbenchConfig } from '../shared/types'
import * as git from './git'
import { assignSlots, portsForSlot } from './ports'
import { buildWorktreeEnv, spawnEnv } from './env'
import { askToTrustSetupNatively, ensureSetupTrusted, type AskToTrustSetup } from './setupTrust'
import { getRepoState, updateRepoState } from './state'
import { copyEnvFiles } from './worktreeBootstrap'

const execAsync = promisify(exec)

export interface SetupLogger {
  (worktreeId: string, line: string): void
}

// Resolve the configured worktrees_dir relative to the repo root.
export function worktreesDir(repoPath: string, config: WorkbenchConfig): string {
  return resolve(repoPath, config.workbench.worktrees_dir)
}

// List worktrees and attach persisted port slots (assigning any missing ones).
// A folder outside git is its own one worktree.
export async function listWithPorts(
  repoPath: string,
  _config: WorkbenchConfig
): Promise<Worktree[]> {
  let worktrees: Worktree[] = [plainFolderWorktree(repoPath)]
  if (await git.isGitRepo(repoPath)) {
    worktrees = await git.listWorktrees(repoPath)
  }
  const repoState = await getRepoState(repoPath)
  const slots = assignSlots(
    repoState.portSlots,
    worktrees.map((worktree) => worktree.id)
  )
  await updateRepoState(repoPath, { portSlots: slots })
  return worktrees.map((worktree) => ({ ...worktree, portSlot: slots[worktree.id] }))
}

/** The one worktree of a folder that is in no git repository: the folder, with no branch. */
export function plainFolderWorktree(folderPath: string): Worktree {
  return {
    id: folderPath,
    name: basename(folderPath),
    path: folderPath,
    branch: '',
    isMain: true,
    isDetached: false,
    locked: false,
    dirty: false,
    portSlot: 0
  }
}

export function portsForWorktree(config: WorkbenchConfig, slot: number): number[] {
  return portsForSlot(
    { start: config.ports.start, countPerWorktree: config.ports.count_per_worktree },
    slot
  )
}

/**
 * Runs shell commands one after another in a cwd, streaming their output.
 * A failing command is logged and the rest still run; the result says whether
 * every one succeeded. The worktree variables reach a command only through its
 * environment, so a branch name is never parsed as shell syntax.
 */
async function runCommands(
  commands: string[],
  cwd: string,
  vars: Record<string, string>,
  log: (line: string) => void
): Promise<boolean> {
  let succeeded = true
  for (const command of commands) {
    log(`$ ${command}`)
    try {
      const { stdout, stderr } = await execAsync(command, { cwd, env: spawnEnv(vars) })
      if (stdout) log(stdout.trimEnd())
      if (stderr) log(stderr.trimEnd())
    } catch (error) {
      log(`[setup] command failed: ${(error as Error).message}`)
      succeeded = false
    }
  }
  return succeeded
}

/** Creates a worktree, runs its setup, and resolves once both are done. */
export async function createWorktree(
  repoPath: string,
  config: WorkbenchConfig,
  options: { name: string; baseBranch?: string; newBranch?: string; checkoutBranch?: string },
  log: SetupLogger
): Promise<Worktree> {
  const created = await addWorktree(repoPath, config, options)
  await setupWorktree(repoPath, config, created, log)
  return created
}

/**
 * Checks out a new worktree and assigns it a port slot, without running any
 * setup — so a caller can show and use it while `setupWorktree` runs.
 */
export async function addWorktree(
  repoPath: string,
  config: WorkbenchConfig,
  options: { name: string; baseBranch?: string; newBranch?: string; checkoutBranch?: string }
): Promise<Worktree> {
  const worktreePath = join(worktreesDir(repoPath, config), options.name)
  await git.addWorktree(repoPath, worktreePath, {
    newBranch: options.newBranch,
    baseBranch: options.baseBranch,
    checkoutBranch: options.checkoutBranch
  })

  const worktrees = await listWithPorts(repoPath, config)
  const created = worktrees.find((worktree) => worktree.path === worktreePath)
  if (!created) {
    throw new Error('worktree created but not found in list')
  }
  return created
}

/**
 * Prepares a freshly added worktree: copies the main worktree's env files,
 * then runs the configured `setup.once` (first worktree only) and
 * `setup.per_worktree` commands. Nothing runs that grove.config.yaml does not
 * list, and nothing runs before the user has trusted those commands — `ask`
 * is how they are asked. Resolves to whether every command that ran succeeded.
 */
export async function setupWorktree(
  repoPath: string,
  config: WorkbenchConfig,
  worktree: Worktree,
  log: SetupLogger,
  ask: AskToTrustSetup = askToTrustSetupNatively
): Promise<boolean> {
  const vars = buildWorktreeEnv(worktree, portsForWorktree(config, worktree.portSlot))
  const logLine = (line: string): void => log(worktree.id, line)

  if (config.setup.copy_env) {
    const mainPath = mainWorktreePath(repoPath, await git.listWorktrees(repoPath))
    await copyEnvFiles(mainPath, worktree.path, logLine).catch((error: Error) =>
      logLine(`[setup] copying env files failed: ${error.message}`)
    )
  }

  const repoState = await getRepoState(repoPath)
  const runsOnce = !repoState.setupOnceDone && config.setup.once.length > 0
  if (!runsOnce && config.setup.per_worktree.length === 0) {
    return true
  }
  if (!(await ensureSetupTrusted(repoPath, config, ask))) {
    logLine('[setup] not run: the setup commands in grove.config.yaml were not trusted')
    return true
  }

  let succeeded = true
  if (runsOnce) {
    succeeded = await runCommands(config.setup.once, worktree.path, vars, logLine)
    await updateRepoState(repoPath, { setupOnceDone: true })
  }
  if (config.setup.per_worktree.length > 0) {
    const perWorktreeSucceeded = await runCommands(
      config.setup.per_worktree,
      worktree.path,
      vars,
      logLine
    )
    succeeded = succeeded && perWorktreeSucceeded
  }
  return succeeded
}

/** The main worktree's path, where untracked files like `.env` live. */
function mainWorktreePath(repoPath: string, worktrees: Worktree[]): string {
  const main = worktrees.find((worktree) => worktree.isMain)
  if (!main) return repoPath
  return main.path
}

export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  force: boolean
): Promise<void> {
  await git.removeWorktree(repoPath, worktreePath, force)
}

// Archive a finished worktree: remove the worktree directory and, when
// requested, delete its (now-merged) branch. Service teardown is handled by the
// IPC caller, mirroring removeWorktree.
export async function archiveWorktree(
  repoPath: string,
  worktreePath: string,
  options: { branch?: string; deleteBranch: boolean; force: boolean; forceBranch?: boolean }
): Promise<void> {
  await git.removeWorktree(repoPath, worktreePath, options.force)
  if (options.deleteBranch && options.branch) {
    const forceBranch = options.force || options.forceBranch === true
    await git.deleteBranch(repoPath, options.branch, forceBranch)
  }
}
