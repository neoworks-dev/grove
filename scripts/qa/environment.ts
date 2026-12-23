// Where a QA session keeps everything, and the environment its app runs in.
//
// The session must never reach the user's own Grove: their settings, their data,
// their suite daemon and its agents. Every place Grove reads or writes is chosen
// by an environment variable, so the session gets its own value for each of them,
// under one profile directory the harness owns.

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export interface SessionPaths {
  /** The profile: config, data, state, cache and temp, plus the demo repo. */
  profile: string
  /** The demo repository the app opens. */
  demoRepo: string
  /**
   * A short directory for sockets, under the user's runtime directory. Unix
   * socket paths are limited to about a hundred bytes, which a worktree path
   * already comes close to, so this one is named after a hash of the checkout.
   */
  runtime: string
}

/** The paths of the session a checkout runs, given its QA directory. */
export function sessionPaths(checkout: string, qaRoot: string, runtimeBase: string): SessionPaths {
  const profile = join(qaRoot, 'profile')
  const hash = createHash('sha1').update(checkout).digest('hex').slice(0, 10)
  return {
    profile,
    demoRepo: join(profile, 'demo'),
    runtime: join(runtimeBase, `grove-qa-${hash}`)
  }
}

/** Where a runtime directory can go: the user's, or the system temp directory without one. */
export function runtimeBase(environment: Record<string, string | undefined>): string {
  const runtime = environment.XDG_RUNTIME_DIR
  if (runtime !== undefined && runtime.length > 0) {
    return runtime
  }
  return '/tmp'
}

/**
 * The folder the app opens at start: the demo repo, or `GROVE_QA_FOLDER` when it is set, which is
 * absolute or relative to the demo repo. Opening a folder through the app needs the system's
 * dialog, which the headless display cannot show. `last` names none, and the app then reopens the
 * folder it had in the session before.
 */
export function startingFolder(environment: Record<string, string | undefined>, demoRepo: string): string {
  const folder = environment.GROVE_QA_FOLDER
  if (folder === undefined || folder.length === 0) {
    return demoRepo
  }
  if (folder === 'last') {
    return ''
  }
  return resolve(demoRepo, folder)
}

/**
 * The file the app opens at start: the demo repo's README, or none when `GROVE_QA_FOLDER` is
 * `last`, so that session starts the way an installed Grove does.
 */
function startingFile(environment: Record<string, string | undefined>, demoRepo: string): string {
  if (environment.GROVE_QA_FOLDER === 'last') {
    return ''
  }
  return join(demoRepo, 'README.md')
}

export interface AppEnvironmentOptions {
  paths: SessionPaths
  display: string
  /** The `neo` executable the app starts its daemon with. */
  suite: string
}

/**
 * The environment the app runs in: the caller's, with every directory the app
 * and its suite daemon use moved into the profile, and the window
 * sent to the session's display over X11.
 */
export function appEnvironment(
  base: Record<string, string | undefined>,
  options: AppEnvironmentOptions
): Record<string, string> {
  const { paths, display, suite } = options
  const environment: Record<string, string> = {}
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined) {
      continue
    }
    environment[name] = value
  }
  // Without these GPUI would open on the user's Wayland session instead of X11.
  delete environment.WAYLAND_DISPLAY
  delete environment.WAYLAND_SOCKET
  delete environment.HYPRLAND_INSTANCE_SIGNATURE
  delete environment.SWAYSOCK

  return {
    ...environment,
    DISPLAY: display,
    XDG_SESSION_TYPE: 'x11',
    XDG_CONFIG_HOME: join(paths.profile, 'config'),
    XDG_DATA_HOME: join(paths.profile, 'data'),
    XDG_STATE_HOME: join(paths.profile, 'state'),
    XDG_CACHE_HOME: join(paths.profile, 'cache'),
    XDG_RUNTIME_DIR: paths.runtime,
    TMPDIR: join(paths.profile, 'tmp'),
    GROVE_DATA: join(paths.profile, 'data', 'grove-native'),
    GROVE_NEO: suite,
    NEO_SOCKET: join(paths.runtime, 'neo', 'bus.sock'),
    NEO_DATA_DIR: join(paths.profile, 'data', 'neo'),
    GROVE_REPO: startingFolder(base, paths.demoRepo),
    GROVE_OPEN: startingFile(base, paths.demoRepo),
    // `gh` keeps its login under XDG_CONFIG_HOME, which has just moved; without
    // this every GitHub surface reads as logged out. The demo repo's remote is a
    // sandbox for exactly this reason.
    GH_CONFIG_DIR: githubConfig(base),
    GROVE_DEBUG: '1'
  }
}

/** Where `gh` keeps its login: wherever the caller's points, else its default. */
function githubConfig(base: Record<string, string | undefined>): string {
  const configured = base.GH_CONFIG_DIR
  if (configured !== undefined && configured.length > 0) {
    return configured
  }
  return join(homedir(), '.config', 'gh')
}
