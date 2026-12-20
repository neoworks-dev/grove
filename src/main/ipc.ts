// Central IPC surface. Registers every ipcMain.handle channel and pushes
// streamed events (logs, service/agent status) to the renderer. This is the
// single source of truth for the API exposed via preload.

import { dirname, join } from 'path'
import { mkdirSync } from 'fs'
import { stat } from 'fs/promises'
import { homedir } from 'os'
import { profileHash, profileSocketPath } from './socketPath'
import type { Context } from '@neoworks/extension-system'
import { mainContext } from './kernel/context'
import { platform } from './platform'
import { routePlugins } from './routes'
import type { WorkbenchService, NvimService, PluginsService, AppsService } from './kernel/services'
import type { WorkbenchConfig, Worktree, RepoInfo } from '../shared/types'
import type { AgentEditStep } from '../shared/agents'
import * as git from './git'
import { CheckpointManager, captureTree, diffTrees, pinTreePair, unpinTrees } from './checkpoints'
import { ConflictProposals } from './conflictResolution'
import * as config from './config'
import { LspManager } from './lsp'
import { EditorLanguageCatalog, readEditorLanguages } from './editorLanguages'
import * as worktrees from './worktrees'
import { ServiceSupervisor } from './services'
import { WorktreeWatcher } from './watcher'
import { WorktreeChannel } from './worktreeChannel'
import { ReviewService } from './review'
import { getRepoState, updateRepoState, setLastRepo } from './state'
import { EndpointsService } from './endpoints'
import { SecretsService } from './secrets'
import { SettingsService } from './settings'
import { ActionRunner } from './actions'
import { TerminalManager } from './terminals'
import { NeovimManager } from './nvim'
import { nvimBinary, nvimConfigArgs, nvimEnvOverlay } from './nvimPaths'
import { DebugService } from './debug/service'
import { DebugAdapterRegistry, pathDirectories } from './debug/registry'
import { masonBinDirectory, masonRoot } from './debug/mason'
import { buildWorktreeEnv, spawnEnv } from './env'
import { PermissionBroker, PermissionError } from './api/broker'
import { clientFromPlugin, type ClientRecord } from './api/clients'
import { RouteRegistry } from './api/registry'
import { ApiDispatcher } from './api/dispatcher'
import { registerWorkspaceRoutes } from './api/routes/workspace'
import { registerAiRoutes } from './api/routes/ai'
import { registerStorageRoutes } from './api/routes/storage'
import { registerClipboardRoutes } from './api/routes/clipboard'
import { registerEventRoutes } from './api/routes/events'
import { registerEditorRoutes } from './api/routes/editor'
import { registerDebugRoutes } from './api/routes/debug'
import { registerGitRoutes } from './api/routes/git'
import { registerLanguagesRoutes } from './api/routes/languages'
import { registerServicesRoutes } from './api/routes/services'
import { registerAgentsRoutes } from './api/routes/agents'
import { registerBrowserRoutes } from './api/routes/browser'
import { registerTerminalsRoutes, type TerminalsTap } from './api/routes/terminals'
import { DocumentRegistry } from './editorDocs'
import { EventHub } from './api/events'
import { VersionCounter } from './api/versions'
import { AppPairing } from './api/socket/pairing'
import { ApiSocketServer } from './api/socket/server'
import { PluginRegistry } from './plugins/loader'
import { AiBridge } from './plugins/aiBridge'
import { HarnessRegistry } from './agents/harness'
import { SwitchboardHost } from './agents/switchboard/host'
import { SessionStore } from './agents/store'
import { AgentService } from './agents/service'
import { AgentReviewBridge } from './agents/reviewBridge'
import { AgentHandoffBridge } from './agents/handoffBridge'
import { AgentRoster } from './agents/roster'
import { WakeGate, catalogPricing } from './agents/wakeGate'
import { EditStepRecorder, promptAt, stepsRef } from './agents/editSteps'
import { rationaleOf } from './agents/editRationale'
import { PromptBlame } from './promptBlame'
import type { AgentWorktrees } from './agents/tools/worktreeTools'
import { runSetup } from './routes/worktrees'
import { agentSection, section } from './agents/systemPrompt'
import { rootInstructionsSection } from './agents/projectInstructions'
import { groveTools } from './agents/tools'
import { browserTools } from './agents/tools/browserTools'
import { BrowserProviderService } from './browserProviders'
import { BrowserHostInstaller } from './browserHostInstaller'
import { refreshRepoWorktrees, type RepoContext } from './repoContext'

const context: RepoContext = { repoPath: null, config: null, worktrees: [] }

/** Pushes an event to every window the host shows. */
function send(channel: string, payload: unknown): void {
  platform().broadcast(channel, payload)
}

const supervisor = new ServiceSupervisor({
  onStatus: (runtime) => send('event:service-status', runtime),
  onLog: (worktreeId, name, line) =>
    send('event:log', { worktreeId, source: 'service', name, line })
})

// The shared per-worktree chat channel. Agents post through grove's own chat
// tools, which append to the same file this reads.
const channel = new WorktreeChannel({
  onMessage: (message) => send('event:worktree-chat', message)
})

const checkpoints = new CheckpointManager({
  onChange: (all) => {
    send('event:checkpoints', all)
    if (context.repoPath) void updateRepoState(context.repoPath, { checkpoints: all })
  }
})

// Merge-conflict resolutions an agent proposed, waiting on the user.
const conflictProposals = new ConflictProposals({
  publish: (worktreePath) => send('event:conflict-proposals', { worktreeId: worktreePath }),
  file: join(platform().userDataPath(), 'conflict-proposals.json')
})

const watcher = new WorktreeWatcher((change) => {
  send('event:fs-change', change)
  eventHub.publish({ topic: 'files.didChange', payload: change })
  // Any working-tree change can flip git status: advance the generation the
  // git routes hand out as statusVersion.
  gitStatusVersions.bump(change.worktreeId)
  // Stage file writes made while an agent turn is open, so they can be reviewed
  // as a batch. Directory events carry no content to review.
  if (change.type === 'addDir' || change.type === 'unlinkDir') return
  review.noteWrite(change.worktreeId, change.relPath)
})

// Review is watcher-keyed: the watcher says which files changed, and a
// checkpoint taken when the batch opened supplies their pre-batch content.
const review = new ReviewService(
  {
    open: (worktreePath) => checkpoints.baselineTree(worktreePath, { note: 'review baseline' }),
    read: (worktreePath, tree, relPath) => checkpoints.readFromTree(worktreePath, tree, relPath)
  },
  {
    onReview: (batch) => {
      review.track(batch)
      send('event:agent-review', batch)
    },
    onStaged: (worktreeId, count) => send('event:agent-review-staged', { worktreeId, count }),
    // chatId is the agent session; feedback is delivered as a steer message so
    // it lands at the top of the next turn.
    onFeedback: (_worktreeId, _agent, chatId, text) => {
      void agentReviewBridge.sendMessage(chatId, text).catch(() => {})
    }
  },
  {
    postApprove: () => settings.get<string>('workbench.reviewMode') === 'post'
  }
)

const settings = new SettingsService({
  onChange: (snapshot) => send('event:settings-changed', snapshot)
})

// Provider keys, encrypted with the OS keychain. Kept apart from settings on
// purpose: those files are human-editable and one of them lives in the repo.
const secrets = new SecretsService()

// Gateways and local proxies the user pointed grove at themselves.
const endpoints = new EndpointsService()

// Agent sessions. The harnesses themselves are mounted as plugins, so the only
// thing constructed here is the state they share: the registry they register
// into, the store that persists sessions, and the service that drives them.
const harnesses = new HarnessRegistry()

// switchboard, which runs every harness, and the MCP server grove's tools reach
// them through.
const switchboard = new SwitchboardHost()

// Sessions are stored as switchboard reports them. The log grove kept before
// (`agents/`) is left on disk untouched; it is no longer read.
const sessionStore = new SessionStore(join(platform().userDataPath(), 'agent-sessions'), (message) =>
  console.error(`[agents] ${message}`)
)

// Tabs browser providers (Kit, the Chrome extension) hand over through the API
// socket, which agents drive through their browser tool.
const browserProviders = new BrowserProviderService()
// "Connect Chrome": the extension's native-messaging host, installed per browser
// only when the user asks.
const browserHostInstaller = new BrowserHostInstaller({
  platform: process.platform,
  home: homedir(),
  configHome: configHome(),
  userData: platform().userDataPath(),
  electronBinary: nodeRunnableBinary(),
  hostScript: shippedResource(
    join('browser-host', 'host.cjs'),
    join('browser-host', 'dist', 'host.cjs')
  ),
  extensionSource: shippedResource('chrome-extension', 'chrome-extension')
})
void browserHostInstaller.refresh().catch((error: Error) => {
  console.warn(`[browser-host] could not refresh the installed host: ${error.message}`)
})

/** Linux's per-user config root, where Chromium-family browsers keep theirs. */
function configHome(): string {
  const fromEnvironment = process.env.XDG_CONFIG_HOME
  if (fromEnvironment) return fromEnvironment
  return join(homedir(), '.config')
}

/**
 * The executable that runs a script as Node under ELECTRON_RUN_AS_NODE. An
 * AppImage's own binary sits on a mount that changes every launch, so it is
 * the AppImage file instead.
 */
function nodeRunnableBinary(): string {
  const appImage = process.env.APPIMAGE
  if (appImage) return appImage
  return process.execPath
}

/** A file that ships beside the app: under resources/ packaged, in the repo's resources/ in dev. */
function shippedResource(packagedPath: string, developmentPath: string): string {
  if (platform().isPackaged()) return join(process.resourcesPath, packagedPath)
  return join(platform().appPath(), 'resources', developmentPath)
}

const agents = new AgentService({
  store: sessionStore,
  harnesses,
  // The service keeps the notes and knows the renderer's panes, so the tools it
  // runs reach back into it.
  // Plugins' MCP tools ride along with grove's own.
  tools: () => [
    ...groveTools({
      chat: channel,
      roster: agentRoster,
      notes: agents,
      screen: agents,
      worktrees: agentWorktrees,
      conflicts: conflictProposals,
      skills: () => aiBridge.skillList()
    }),
    ...browserTools(browserProviders, {
      helpersPath: join(platform().userDataPath(), 'browser-helpers.js')
    }),
    ...aiBridge.pluginTools()
  ],
  systemPrompt: (session) => buildSystemPrompt(session),
  sessionRemoved: async (session) => {
    await editSteps.forget(session).catch(() => {})
    await agentHandoffBridge.reportClosed(session)
  },
  promptSent: async (session, promptSeq) => {
    await checkpoints.snapshot(session.workspaceRoot, 'prompt-sent', {
      sessionId: session.id,
      promptSeq
    })
  },
  publish: (event) => send('event:agent-event', event),
  publishShellOutput: (update) => send('event:agent-shell-output', update),
  defaultHarness: () => settings.get<string>('workbench.agentHarness'),
  // fish consults its bundled completions before a directory with exactly this
  // name, so a man-page git.fish cannot shadow the real one.
  shellCompletionsDir: join(platform().userDataPath(), 'fish', 'generated_completions')
})

// No run outlives the app, so a turn the last one quit in the middle of is over.
void agents.settleInterruptedTurns()

// An agent's message to a session asleep past its prompt cache waits for the
// user rather than waking it to re-read its whole context.
const wakeGate = new WakeGate({
  agents,
  store: sessionStore,
  pricing: catalogPricing,
  log: (line) => console.warn(line)
})

// Addresses the sessions in a worktree, delivers between them, and starts new
// ones: what grove's inter-agent tools are built on.
const agentRoster = new AgentRoster({ agents, harnesses, gate: wakeGate })

// The worktrees agents can list, create and spawn into.
const agentWorktrees: AgentWorktrees = {
  list: () => refreshWorktrees(),
  create: (options) => createWorktreeForAgent(options.branch, options.base)
}

/**
 * Checks out a new branch in a new worktree for an agent, and runs its setup.
 *
 * The sidebar is told as soon as the worktree exists, since nothing the user
 * did will make it look. Unlike the dialog, the agent waits for setup: whatever
 * it starts there next expects the dependencies to be installed.
 */
async function createWorktreeForAgent(branch: string, base: string | undefined): Promise<Worktree> {
  const { repoPath, config: cfg } = requireRepo()
  let baseBranch = base
  if (baseBranch === undefined) baseBranch = cfg.workbench.default_base_branch

  const created = await worktrees.addWorktree(repoPath, cfg, {
    name: branch,
    baseBranch,
    newBranch: branch
  })
  send('event:worktrees-changed', await refreshWorktrees())
  await runSetup(send, repoPath, cfg, created)
  return created
}

/**
 * A session's context sections: who it is here, who else is, plugin skills,
 * and — in grove mode, where no harness reads them itself — the worktree
 * root's AGENTS.md / CLAUDE.md.
 */
async function buildSystemPrompt(session: {
  id: string
  title: string
  workspaceRoot: string
  groveMode?: boolean
}): Promise<string> {
  const [agentId, peers, relatives, instructions] = await Promise.all([
    agentRoster.agentIdOf(session.id),
    agentRoster.peers(session.workspaceRoot),
    agentRoster.relativesElsewhere(session.id),
    session.groveMode ? rootInstructionsSection(session.workspaceRoot) : Promise.resolve('')
  ])
  const agent = agentSection({ agentId, title: session.title, peers, relatives })
  // Skills plugins registered are listed to every agent run, read on demand.
  const skills = section('skills', aiBridge.skillListing())
  return [instructions, agent, skills].filter((part) => part.length > 0).join('\n\n')
}

// Hands a spawned agent's closing words back to the agent that started it.
const agentHandoffBridge = new AgentHandoffBridge({ store: sessionStore, roster: agentRoster })

// Each tool call that changed the worktree, with the trees either side of it:
// the steps a session replay walks.
const editSteps = new EditStepRecorder({
  store: sessionStore,
  trees: {
    capture: (worktreePath) => captureTree(worktreePath),
    pin: (worktreePath, sessionId, before, after) =>
      pinTreePair(worktreePath, stepsRef(sessionId), before, after),
    unpin: (worktreePath, sessionId) => unpinTrees(worktreePath, stepsRef(sessionId)),
    diff: (worktreePath, from, to) => diffTrees(worktreePath, from, to)
  },
  publish: (sessionId, step) => {
    send('event:agent-step', { sessionId, step })
    void recordPromptBlame(sessionId, step)
  }
})

// Which prompt wrote which lines, kept apart from the sessions so blame still
// answers once a session is deleted.
const promptBlame = new PromptBlame({
  directory: join(platform().userDataPath(), 'prompt-blame'),
  sessionExists: (sessionId) => sessionStore.peek(sessionId) !== undefined,
  // Declared by the git plugin's settings in the renderer.
  sharingNotes: () => settings.get<boolean>('git.sharePromptBlame') === true
})

/** Hands a new step, with the prompt its turn answered and the agent's reasons, to prompt blame. */
async function recordPromptBlame(sessionId: string, step: AgentEditStep): Promise<void> {
  const session = sessionStore.peek(sessionId)
  if (!session) return
  const events = sessionStore.peekEvents(sessionId)
  const turn = promptAt(events, step.turnSeq)
  await promptBlame
    .recordStep(session.workspaceRoot, session, step, turn, rationaleOf(events, step))
    .catch((error: Error) => console.error(`[blame] recording a step failed: ${error.message}`))
}

// Watches the event log so a review keeps blocking the agent whether or not the
// agent pane is open.
const agentReviewBridge = new AgentReviewBridge({
  review,
  agents,
  store: sessionStore,
  reviewMode: () => settings.get<string>('workbench.reviewMode') ?? 'pre'
})

const actionRunner = new ActionRunner({
  onLog: (worktreeId, line) =>
    send('event:log', { worktreeId, source: 'service', name: 'keybind', line })
})

// API-owned terminals also feed the terminals route module (assigned when
// routes register below).
let terminalsTap: TerminalsTap | null = null

const terminals = new TerminalManager(
  {
    onData: (id, data) => {
      send('event:terminal-data', { id, data })
      terminalsTap?.onData(id, data)
    },
    onExit: (id, exitCode) => {
      send('event:terminal-exit', { id, exitCode })
      terminalsTap?.onExit(id, exitCode)
    },
    onTitle: (id, title) => send('event:terminal-title', { id, title })
  },
  { socketPath: terminalSocketPath(platform().userDataPath()) }
)

/**
 * The terminal daemon's socket for this profile. The daemon binds it without
 * creating its directory, so a short fallback directory is made here.
 */
function terminalSocketPath(userData: string): string {
  const path = profileSocketPath(userData, join(userData, 'terminals.sock'), 'terminals.sock')
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  return path
}

// Session → worktree tracking so the editor API can pick the canonical
// (most recently active) nvim session for a worktree.
const nvimSessionWorktrees = new Map<string, string | null>()
const lastActiveNvimByWorktree = new Map<string, string>()

function trackNvimActivity(sessionId: string): void {
  const worktreeId = nvimSessionWorktrees.get(sessionId)
  if (worktreeId) lastActiveNvimByWorktree.set(worktreeId, sessionId)
}

function nvimSessionFor(worktreeId: string): string | null {
  const preferred = lastActiveNvimByWorktree.get(worktreeId)
  if (preferred && nvimSessionWorktrees.get(preferred) === worktreeId) return preferred
  for (const [sessionId, sessionWorktree] of nvimSessionWorktrees) {
    if (sessionWorktree === worktreeId) return sessionId
  }
  return null
}

const nvims = new NeovimManager({
  onRedraw: (id, events) => send('event:nvim-redraw', { id, events }),
  onExit: (id, exitCode) => {
    nvimSessionWorktrees.delete(id)
    send('event:nvim-exit', { id, exitCode })
  },
  onNotify: (id, method, args) => {
    if (debugService.handleNvimNotify(id, method, args)) return
    editorDocs.handleNotify(nvimSessionWorktrees.get(id) ?? null, method, args)
    send('event:nvim-notify', { id, method, args })
  },
  onSetupStep: (step) => send('event:nvim-setup', { step }),
  onSetupFailed: (failedSteps) => send('event:nvim-setup-failed', { failedSteps })
})

// The debugger. Adapters are mounted as plugins into the registry; the service
// draws breakpoints into every nvim session and keeps them per repository.
const debugAdapters = new DebugAdapterRegistry(() => [
  masonBinDirectory(masonRoot(nvimEnvOverlay().XDG_DATA_HOME)),
  ...pathDirectories()
])
const debugService = new DebugService({
  registry: debugAdapters,
  nvim: nvims,
  send,
  environmentFor: debugEnvironmentFor,
  masonRoot: () => masonRoot(nvimEnvOverlay().XDG_DATA_HOME),
  headlessNvim: () => ({
    binary: nvimBinary(),
    args: nvimConfigArgs(),
    env: { ...process.env, ...nvimEnvOverlay() }
  }),
  load: async (repoPath) => {
    const repoState = await getRepoState(repoPath)
    return {
      breakpoints: repoState.debugBreakpoints || [],
      watches: repoState.debugWatches || []
    }
  },
  save: async (repoPath, debugState) => {
    await updateRepoState(repoPath, {
      debugBreakpoints: debugState.breakpoints,
      debugWatches: debugState.watches
    })
  }
})

/** A worktree's WT_* and PORT_n variables over the app's environment, for a debug adapter. */
function debugEnvironmentFor(worktreePath: string): NodeJS.ProcessEnv {
  const worktree = context.worktrees.find((candidate) => candidate.path === worktreePath)
  if (!worktree || !context.config) {
    return spawnEnv({})
  }
  const ports = worktrees.portsForWorktree(context.config, worktree.portSlot)
  return spawnEnv(buildWorktreeEnv(worktree, ports))
}

const pluginBroker = new PermissionBroker({
  onPermissionRequest: (request) => send('event:plugin-permission', request)
})
const pluginRegistry = new PluginRegistry(pluginBroker)
const aiBridge = new AiBridge({
  broker: pluginBroker,
  registry: pluginRegistry,
  switchboard,
  send
})
const eventHub = new EventHub()
const gitStatusVersions = new VersionCounter()
eventHub.registerTopicScope('editor.', 'editor.read')
eventHub.registerTopicScope('git.', 'git.read')
eventHub.registerTopicScope('worktrees.', 'git.read')
eventHub.registerTopicScope('checkpoints.', 'git.read')
eventHub.registerTopicScope('agents.', 'agents.read')
eventHub.registerTopicScope('terminal.', 'terminal.exec')
eventHub.registerTopicScope('services.', 'services.read')

const apiRegistry = new RouteRegistry()
registerWorkspaceRoutes(apiRegistry)
registerBrowserRoutes(apiRegistry, {
  providers: browserProviders,
  worktrees: () => context.worktrees
})
registerAiRoutes(apiRegistry, { aiBridge })
registerStorageRoutes(apiRegistry, {
  storagePath: () => join(platform().userDataPath(), 'plugin-storage.json')
})
registerClipboardRoutes(apiRegistry, {
  writeText: (text) => platform().clipboard.writeText(text),
  readText: () => platform().clipboard.readText()
})
const editorDocs = new DocumentRegistry({
  nvim: { request: (id, method, args) => nvims.request(id, method, args) },
  sessionFor: (worktreeId) => nvimSessionFor(worktreeId),
  allSessions: () => {
    const sessions: { sessionId: string; worktreeId: string }[] = []
    for (const [sessionId, worktreeId] of nvimSessionWorktrees) {
      if (worktreeId) sessions.push({ sessionId, worktreeId })
    }
    return sessions
  },
  activeSession: () => {
    for (const [worktreeId, sessionId] of lastActiveNvimByWorktree) {
      if (nvimSessionWorktrees.get(sessionId) === worktreeId) {
        return { sessionId, worktreeId }
      }
    }
    return null
  },
  worktreePathOf: (worktreeId) => findWorktree(worktreeId).path,
  publish: (topic, payload, worktreeId) => eventHub.publish({ topic, payload, worktreeId })
})

// Debug harness: arbitrary Lua in the editor and arbitrary JS in the renderer.
// Only registered under GROVE_DEBUG, so a normal build never carries it.
if (process.env.GROVE_DEBUG === '1') {
  registerDebugRoutes(apiRegistry, {
    nvimSessionIds: () => nvims.sessionIds(),
    nvimRequest: (id, method, args) => nvims.request(id, method, args),
    rendererEval: async (expression) => {
      return platform().evaluateInRenderer(expression)
    }
  })
  console.warn('[grove] GROVE_DEBUG=1 — debug.* API routes are registered')
}

registerEventRoutes(apiRegistry, { hub: eventHub })
registerEditorRoutes(apiRegistry, {
  documents: editorDocs,
  openInEditor: (worktreeId, path, line) => send('event:api-open-file', { worktreeId, path, line })
})
registerGitRoutes(apiRegistry, {
  versions: gitStatusVersions,
  hub: eventHub,
  checkpoints,
  repo: () => requireRepo(),
  listWorktrees: () => refreshWorktrees(),
  createWorktree: async (options) => {
    const { repoPath, config: cfg } = requireRepo()
    const created = await worktrees.createWorktree(
      repoPath,
      cfg,
      {
        name: options.branch,
        baseBranch: options.base ?? (await git.currentBranch(repoPath)),
        newBranch: options.branch
      },
      (worktreeId, line) =>
        send('event:log', { worktreeId, source: 'service', name: 'setup', line })
    )
    await refreshWorktrees()
    return created
  },
  removeWorktree: async (worktree) => {
    const { repoPath } = requireRepo()
    await supervisor.stopAllForWorktree(worktree.id)
    await worktrees.removeWorktree(repoPath, worktree.path, false)
    await refreshWorktrees()
  },
  archiveWorktree: async (worktree) => {
    const { repoPath } = requireRepo()
    await supervisor.stopAllForWorktree(worktree.id)
    await worktrees.archiveWorktree(repoPath, worktree.path, {
      branch: worktree.branch,
      deleteBranch: true,
      force: false
    })
    await refreshWorktrees()
  },
  // Native dialog: the calling client cannot see or answer it.
  confirmDangerous: async (title, detail) => {
    const response = await platform().showMessageBox({
      type: 'warning',
      title,
      message: title,
      detail,
      buttons: ['Cancel', 'Proceed'],
      defaultId: 0,
      cancelId: 0
    })
    return response === 1
  }
})
registerServicesRoutes(apiRegistry, {
  listServices: (worktreeId) => {
    const { config: cfg } = requireRepo()
    const worktree = findWorktree(worktreeId)
    const ports = worktrees.portsForWorktree(cfg, worktree.portSlot)
    return Object.entries(cfg.services).map(([name, service]) => {
      const live = supervisor.getRuntime(worktreeId, name)
      return live || supervisor.buildIdleRuntime(worktree, name, service, ports)
    })
  },
  startService: (worktreeId, name) => {
    const { config: cfg } = requireRepo()
    const worktree = findWorktree(worktreeId)
    const service = cfg.services[name]
    if (!service) throw new Error(`unknown service: ${name}`)
    const ports = worktrees.portsForWorktree(cfg, worktree.portSlot)
    return supervisor.start(worktree, name, service, ports)
  },
  stopService: async (worktreeId, name) => supervisor.stop(worktreeId, name)
})
registerAgentsRoutes(apiRegistry, {
  listSessions: () => agents.listSessions(),
  listModels: () => agents.allModels(),
  listEvents: (sessionId, after) => agents.listEvents(sessionId, after),
  createSession: (workspace, title) => agents.createSession({ workspace, title }),
  send: (sessionId, text) =>
    agents
      .send(sessionId, [{ type: 'user.message', content: [{ type: 'text', text }] }])
      .then(() => undefined),
  interrupt: (sessionId) =>
    agents.send(sessionId, [{ type: 'user.interrupt' }]).then(() => undefined),
  unqueue: (sessionId, messageId) =>
    agents.send(sessionId, [{ type: 'user.unqueue', messageId }]).then(() => undefined),
  observe: (sessionId, onEvent) => agents.observe(sessionId, onEvent),
  sendChatAs: (worktreeId, from, text) => channel.post(worktreeId, from, text),
  chatHistory: (worktreeId, since) => channel.list(worktreeId, since)
})
terminalsTap = registerTerminalsRoutes(apiRegistry, {
  create: ({ worktreeId, cols, rows }) => {
    const { config: cfg } = requireRepo()
    const worktree = findWorktree(worktreeId)
    const vars = buildWorktreeEnv(worktree, worktrees.portsForWorktree(cfg, worktree.portSlot))
    if (apiSocketPath) vars.GROVE_SOCK = apiSocketPath
    return terminals.create({ cwd: worktree.path, env: spawnEnv(vars), cols, rows })
  },
  write: (terminalId, data) => terminals.write(terminalId, data),
  resize: (terminalId, cols, rows) => terminals.resize(terminalId, cols, rows),
  kill: (terminalId) => terminals.kill(terminalId),
  announce: (worktreeId, terminalId, clientName) => {
    send('event:log', {
      worktreeId,
      source: 'service',
      name: 'api',
      line: `${clientName} opened terminal ${terminalId}`
    })
    send('event:api-terminal-created', { worktreeId, terminalId, clientName })
  }
})
const apiDispatcher = new ApiDispatcher({
  registry: apiRegistry,
  broker: pluginBroker,
  findWorktree: (worktreeId) => findWorktree(worktreeId)
})

// Host-stamped identity for a worker-transport call; refuses non-ready plugins.
function pluginClient(pluginId: string): ClientRecord {
  const record = pluginRegistry.get(pluginId)
  if (!record || record.status !== 'ready') {
    throw new PermissionError(`plugin not available: ${pluginId}`)
  }
  return clientFromPlugin(record)
}

// ── External app socket ─────────────────────────────────────────
const appPairing = new AppPairing({
  onPairingRequest: (request) => send('event:app-pairing', request)
})
let apiSocketServer: ApiSocketServer | null = null
let apiSocketPath: string | null = null

// Per-profile socket location: unix socket in a 0700 dir under userData (or a
// short fallback when that path is too long for sun_path); a hashed named pipe
// on Windows (pipes have no fs permissions there — the pairing token is the
// boundary).
function socketPathFor(userData: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\grove-${profileHash(userData)}`
  }
  return profileSocketPath(userData, join(userData, 'sock', 'grove.sock'), 'grove.sock')
}

function startApiSocket(): void {
  const userData = platform().userDataPath()
  apiSocketPath = socketPathFor(userData)
  apiSocketServer = new ApiSocketServer({
    dispatcher: apiDispatcher,
    pairing: appPairing,
    socketPath: apiSocketPath,
    discoveryPath: join(userData, 'grove-api.json'),
    log: (line) => console.warn(line),
    onHello: (connection) => browserProviders.connected(connection)
  })
  void apiSocketServer.listen().catch((error: Error) => {
    apiSocketServer = null
    apiSocketPath = null
    console.error('api socket failed to start:', error.message)
  })
}

// Language servers are the editor's, found where the editor's are: Mason first,
// then PATH. Which ones exist is read from the editor's own profile, headless.
const lsp = new LspManager(
  {
    onDiagnostics: (uri, diagnostics) => send('event:lsp-diagnostics', { uri, diagnostics })
  },
  () => [masonBinDirectory(masonRoot(nvimEnvOverlay().XDG_DATA_HOME)), ...pathDirectories()],
  new EditorLanguageCatalog(
    () =>
      readEditorLanguages({
        binary: nvimBinary(),
        args: nvimConfigArgs(),
        env: { ...process.env, ...nvimEnvOverlay() }
      }),
    (line) => console.warn(line)
  )
)
// Registered here (not with the other route modules) because it needs the
// LspManager instance above.
registerLanguagesRoutes(apiRegistry, { lsp, documents: editorDocs })

function findWorktree(worktreeId: string): Worktree {
  const worktree = context.worktrees.find((entry) => entry.id === worktreeId)
  if (!worktree) throw new Error(`unknown worktree: ${worktreeId}`)
  return worktree
}

function requireRepo(): { repoPath: string; config: WorkbenchConfig } {
  if (!context.repoPath || !context.config) {
    throw new Error('no repository opened')
  }
  return { repoPath: context.repoPath, config: context.config }
}

// Serializable plugin list for the renderer host.
function pluginList(): unknown[] {
  return pluginRegistry.list().map((record) => ({
    id: record.id,
    manifest: record.manifest,
    source: record.source,
    status: record.status,
    errors: record.errors
  }))
}

/** Re-lists the open repo's worktrees; repoContext.ts says why this is not a plain assignment. */
function refreshWorktrees(): Promise<Worktree[]> {
  return refreshRepoWorktrees(context, worktrees.listWithPorts)
}

// Open a repo: validate, load config, remember it, list worktrees. A path inside
// a repository opens the repository; a folder in none opens as a plain folder.
async function openRepo(repoPath: string): Promise<{
  info: RepoInfo
  worktrees: Worktree[]
}> {
  const plainFolder = !(await git.isGitRepo(repoPath))
  if (plainFolder && !(await isDirectory(repoPath))) {
    throw new Error(`${repoPath} is not a folder`)
  }
  let root = repoPath
  if (!plainFolder) {
    root = await git.repoRoot(repoPath)
  }
  context.repoPath = root
  context.config = await config.loadConfig(root)
  send('event:recent-repos', await setLastRepo(root))
  await settings.attachRepo(root)
  await pluginRegistry.loadAll(root)
  send('event:plugins-changed', pluginList())
  const repoState = await getRepoState(root)
  checkpoints.hydrate(repoState.checkpoints || {})
  await debugService.openRepo(root)
  const list = await refreshWorktrees()
  const info: RepoInfo = { path: root, name: root.split('/').pop() || root, currentBranch: '' }
  if (plainFolder) {
    info.plainFolder = true
  } else {
    info.currentBranch = await git.currentBranch(root)
  }
  return { info, worktrees: list }
}

/** Whether a path is a directory that exists. */
async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

// The subsystems above, published as kernel services. Route plugins inject
// these instead of importing this module, so each domain of the IPC surface can
// live in its own file and state stays owned by one place.
const mainServices = {
  name: 'main/services',

  apply(ctx: Context): void {
    ctx.provide('workbench', {
      send,
      requireRepo,
      findWorktree,
      refreshWorktrees,
      openRepo,
      reloadConfig: async () => {
        const { repoPath } = requireRepo()
        context.config = await config.loadConfig(repoPath)
        return context.config
      },
      get repoPath() {
        return context.repoPath
      },
      get worktrees() {
        return context.worktrees
      }
    } satisfies WorkbenchService)

    ctx.provide('nvim', {
      manager: nvims,
      bind: (sessionId, worktreeId) => {
        nvimSessionWorktrees.set(sessionId, worktreeId)
        if (worktreeId && !lastActiveNvimByWorktree.has(worktreeId)) {
          lastActiveNvimByWorktree.set(worktreeId, sessionId)
        }
      },
      trackActivity: trackNvimActivity
    } satisfies NvimService)

    ctx.provide('plugins', {
      registry: pluginRegistry,
      broker: pluginBroker,
      aiBridge,
      dispatcher: apiDispatcher,
      apiRoutes: apiRegistry,
      list: pluginList,
      client: pluginClient,
      grantClients
    } satisfies PluginsService)

    ctx.provide('apps', {
      pairing: appPairing,
      socketPath: () => apiSocketPath,
      dropClient: (clientId) => apiSocketServer?.dropClient(clientId)
    } satisfies AppsService)

    ctx.provide('supervisor', supervisor)
    ctx.provide('checkpoints', checkpoints)
    ctx.provide('review', review)
    ctx.provide('settings', settings)
    ctx.provide('secrets', secrets)
    ctx.provide('endpoints', endpoints)
    ctx.provide('terminals', terminals)
    ctx.provide('lsp', lsp)
    ctx.provide('documents', editorDocs)
    ctx.provide('watcher', watcher)
    ctx.provide('chat', channel)
    ctx.provide('actions', actionRunner)
    ctx.provide('harnesses', harnesses)
    ctx.provide('switchboard', switchboard)
    ctx.provide('agents', agents)
    ctx.provide('browserHost', browserHostInstaller)
    ctx.provide('agentReview', agentReviewBridge)
    ctx.provide('editSteps', editSteps)
    ctx.provide('promptBlame', promptBlame)
    ctx.provide('debug', debugService)
    ctx.provide('debugAdapters', debugAdapters)
    ctx.provide('conflictProposals', conflictProposals)

    // The review bridge follows the log for the life of the process: a gated
    // write blocks the agent whether or not any pane is watching.
    ctx.effect(() => agentReviewBridge.watch(), 'agents:review-bridge')

    // A spawned agent reports back when it finishes a turn, whether or not
    // anyone is looking at either pane.
    ctx.effect(() => agentHandoffBridge.watch(), 'agents:handoff-bridge')
    ctx.effect(() => wakeGate.watch(), 'agents:wake-gate')

    // Edits are recorded as they happen, whether or not a replay is open.
    ctx.effect(() => editSteps.watch(), 'agents:edit-steps')

    // One-time startup work that belongs to no single route domain: the local
    // API socket external apps connect over, and the user settings file.
    startApiSocket()
    void settings.loadUser()
    void secrets.load()
    void endpoints.load()
  }
}

/** Every client that can hold a grant: plugins and paired external apps. */
async function grantClients(): Promise<ClientRecord[]> {
  const pluginClients = pluginRegistry.list().map(clientFromPlugin)
  const apps = await appPairing.list()
  const appClients: ClientRecord[] = apps.map((record) => ({
    key: `app:${record.appId}`,
    kind: 'app',
    id: record.appId,
    name: record.name,
    source: 'external',
    declaredScopes: record.grantedScopes
  }))
  return [...pluginClients, ...appClients]
}

/**
 * Mount the main kernel: the subsystem services first, then every route plugin.
 * Each route plugin injects what it needs, so ordering beyond this is the
 * kernel's problem, not ours.
 */
export async function registerIpc(): Promise<void> {
  await mainContext.plugin(mainServices)
  await Promise.all(routePlugins.map((plugin) => mainContext.plugin(plugin)))
}

/**
 * Kill every embedded-Neovim sidecar. Called when the renderer is about to be
 * replaced (reload, dev hot restart, crash recovery): those processes are driven
 * entirely from the renderer, so a document that goes away leaves them
 * unreachable — still running, still holding their buffers, and still pushing
 * diagnostics that no pane can correct. The fresh renderer respawns whatever its
 * panes need.
 */
export function reapNvimSessions(): void {
  const orphaned = nvims.sessionIds()
  if (orphaned.length === 0) return
  console.warn(`[nvim] renderer replaced; reaping ${orphaned.length} orphaned session(s)`)
  nvims.killAll()
}

// Clean shutdown: drop the IPC surface, then kill every child process.
export async function shutdown(): Promise<void> {
  await mainContext.fiber.dispose().catch(() => {})
  await apiSocketServer?.close().catch(() => {})
  await agents.stopAll().catch(() => {})
  await debugService.stopAll().catch(() => {})
  await switchboard.close().catch(() => {})
  await sessionStore.flush().catch(() => {})
  await supervisor.stopAll()
  await watcher.closeAll()
  channel.closeAll()
  lsp.stopAll()
  // Terminals outlive grove on purpose — the daemon keeps them running, so
  // shutdown only drops the connection to it.
  terminals.detach()
  nvims.killAll()
  settings.close()
  actionRunner.stopAll()
}
