// The `docker` service: what the Docker panes show and what can be done there.
//
// The lists are the engine's, read once for every pane and read again when its event stream says
// something changed. The events are only followed while a pane is shown, and a log or stats stream
// only while the pane showing that container is. A pane's tab and whether it shows stopped
// containers are kept in the layout's pane state; the rest is in a record per pane, as plain
// fields with a change signal. Every removal, and taking a project down, waits for a confirmation
// that names the thing.

import { Service, type Context } from "@neoworks/extension-system";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import { DockerClient, DockerError, type DockerEvent, type Failure } from "./client";
import { containerInspect, imageInspect, networkInspect, volumeInspect, type Inspect } from "./inspect";
import { LogBuffer, type LogLine } from "./logs";
import {
  TABS,
  composeCommand,
  containerEntries,
  containerGroups,
  containerRow,
  imageEntries,
  imageRows,
  imageTitle,
  networkEntries,
  networkRows,
  portUrl,
  shellCommand,
  toggleOf,
  usageOf,
  volumeEntries,
  volumeRows,
  type ApiContainer,
  type ApiImage,
  type ApiNetwork,
  type ApiVolume,
  type ComposeFile,
  type ContainerGroup,
  type ContainerRow,
  type Engine,
  type ImageRow,
  type ListEntry,
  type NetworkRow,
  type Port,
  type Tab,
  type Usage,
  type VolumeRow,
} from "./model";

declare module "@neoworks/extension-system" {
  interface Context {
    docker: DockerService;
  }
}

/** The pane type of the Docker pane, the key of its entry in the `main` slot. */
export const DOCKER_PANE_TYPE = "docker";

/** The key a Docker pane keeps its tab under in the layout's pane state. */
const STATE_KEY = "docker";

/** How long events are gathered before the lists are read again. */
const REFRESH_DELAY = 150;

/** How many log lines of the past are asked for. */
const LOG_TAIL = 2000;

export type ContainerAction = "start" | "stop" | "restart";

export type DetailTab = "info" | "logs";

/** What a pane asks the keyboard to go to. */
export type FocusTarget = "filter" | "search" | "list";

/** A question the pane waits on before doing something that cannot be undone. */
export interface Confirmation {
  message: string;
  /** What the button that goes ahead says; null when it cannot go ahead. */
  action: string | null;
}

/** The thing a pane has open. */
export interface Detail {
  kind: Tab;
  /** The container's or network's id, the image row's key, or the volume's name. */
  id: string;
  name: string;
  tab: DetailTab;
  status: "loading" | "ready" | "error";
  message: string;
  inspect: Inspect | null;
  /** The environment variables whose values are shown. */
  revealed: ReadonlySet<string>;
  usage: Usage | null;
}

/** The state of the open log. */
export interface LogView {
  follow: boolean;
  wrap: boolean;
  search: string;
  /** Which of the matches is the current one. */
  match: number;
  /** Set when the stream has ended, with why when it failed. */
  ended: string | null;
}

/** What a pane draws, apart from the list and the log lines. */
export interface DockerView {
  loading: boolean;
  failure: Failure | null;
  tab: Tab;
  showStopped: boolean;
  filter: string;
  selected: string | null;
  detail: Detail | null;
  log: LogView;
  confirmation: Confirmation | null;
  /** Why the last thing asked for failed, empty otherwise. */
  notice: string;
  /** The containers something is being done to. */
  busy: ReadonlySet<string>;
}

/** What the service needs from the layout. */
export interface DockerLayout {
  readonly focusedLeafId: string;
  leafIds(): string[];
  paneTypeOf(leafId: string): string | undefined;
  paneState(leafId: string): Record<string, unknown>;
  setPaneState(leafId: string, patch: Record<string, unknown>): void;
  splitFocused(direction: "row" | "column", paneTypeId?: string): void;
  focus(leafId: string): void;
  onPaneClosed(listener: (leafId: string) => void): () => void;
}

/** What the service asks of the app beyond its own plugins. */
export interface DockerDeps {
  client: DockerClient;
  layout: DockerLayout;
  /** The folder whose Compose files are offered, or null while none is open. */
  folder(): string | null;
  onFolderChange(listener: () => void): () => void;
  /** Runs a command in a new terminal pane. */
  runInTerminal(command: string[]): void;
  openUrl(url: string): void;
  copy(text: string): void;
  /** Runs something a little later; returns the function that calls it off. */
  schedule(run: () => void, delay: number): () => void;
}

/** What a pane keeps that is not worth saving with the layout. */
interface PaneRecord {
  filter: string;
  selected: string | null;
  detail: Detail | null;
  log: LogView;
  lines: LogBuffer;
  logStream: string | null;
  statsStream: string | null;
  confirmation: Confirmation | null;
  confirmed: (() => Promise<void>) | null;
  notice: string;
  focusRequest: FocusTarget | null;
  /** Whether a text box of the pane has the keyboard. */
  typing: boolean;
  /** Counts inspect reads, so an overtaken one is dropped. */
  generation: number;
}

/** A log that has just been opened. */
function freshLog(wrap: boolean): LogView {
  return { follow: true, wrap, search: "", match: 0, ended: null };
}

/** The sentence of an error. */
function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export class DockerService extends Service {
  private records = new Map<string, PaneRecord>();
  private attached = new Set<string>();
  private changes: ChangeSignal = createChangeSignal();
  private logChanges: ChangeSignal = createChangeSignal();
  private engine: Engine = { cli: null, socket: null };
  private failure: Failure | null = null;
  private loading = true;
  private containers: ContainerRow[] = [];
  private images: ImageRow[] = [];
  private volumes: VolumeRow[] = [];
  private networks: NetworkRow[] = [];
  private composeFiles: ComposeFile[] = [];
  private volumeSizes = new Map<string, number>();
  private sizesWanted = true;
  private busy = new Set<string>();
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  private cancelRefresh: (() => void) | null = null;
  private streamCount = 0;
  private stopEvents: (() => void) | null = null;

  constructor(
    ctx: Context,
    private deps: DockerDeps,
  ) {
    super(ctx, "docker");
    ctx.effect(() => deps.layout.onPaneClosed((leafId) => this.forget(leafId)), "docker.paneClosed");
    ctx.effect(() => deps.onFolderChange(() => this.folderChanged()), "docker.folder");
    ctx.effect(
      () => () => {
        for (const leafId of [...this.attached]) {
          this.detach(leafId);
        }
      },
      "docker.streams",
    );
  }

  // ── A pane coming and going ─────────────────────────────────────

  /** A pane is shown: events are followed and the lists read. Returns the function for when it goes. */
  attach(leafId: string): () => void {
    this.attached.add(leafId);
    if (this.attached.size === 1) {
      this.stopEvents = this.deps.client.host.onEvent((event) => this.handle(event));
      void this.deps.client.host.watch(true);
    }
    void this.refresh();
    this.startStreams(leafId);
    return () => this.detach(leafId);
  }

  private detach(leafId: string): void {
    if (!this.attached.delete(leafId)) {
      return;
    }
    this.stopStreams(leafId);
    if (this.attached.size > 0) {
      return;
    }
    this.cancelRefresh?.();
    this.cancelRefresh = null;
    this.stopEvents?.();
    this.stopEvents = null;
    void this.deps.client.host.watch(false);
  }

  private forget(leafId: string): void {
    this.detach(leafId);
    this.records.delete(leafId);
  }

  // ── Reading ─────────────────────────────────────────────────────

  /** Reads the lists again. A read asked for while one runs happens after it. */
  refresh(): Promise<void> {
    if (this.refreshing !== null) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = this.readUntilCurrent();
    return this.refreshing;
  }

  private async readUntilCurrent(): Promise<void> {
    do {
      this.refreshAgain = false;
      await this.read();
    } while (this.refreshAgain);
    this.refreshing = null;
  }

  private async read(): Promise<void> {
    try {
      const status = await this.deps.client.host.status();
      this.engine = { cli: status.cli, socket: status.socket };
      if (status.error !== null) {
        this.fail(status.error);
        return;
      }
      await this.readLists();
      this.failure = null;
    } catch (error) {
      let kind: Failure["kind"] = "failed";
      if (error instanceof DockerError) {
        kind = error.kind;
      }
      this.fail({ kind, message: describe(error) });
      return;
    }
    this.loading = false;
    this.settleDetails();
    this.changes.notify();
  }

  private fail(failure: Failure): void {
    this.failure = failure;
    this.loading = false;
    this.changes.notify();
  }

  private async readLists(): Promise<void> {
    const client = this.deps.client;
    const [containers, images, volumes, networks, files] = await Promise.all([
      client.get<ApiContainer[]>("/containers/json?all=1"),
      client.get<ApiImage[]>("/images/json"),
      client.get<{ Volumes: ApiVolume[] | null }>("/volumes"),
      client.get<ApiNetwork[]>("/networks"),
      this.readComposeFiles(),
    ]);
    this.containers = containers.map(containerRow);
    this.images = imageRows(images, this.containers);
    this.volumes = volumeRows(volumes.Volumes || [], this.containers, this.volumeSizes);
    this.networks = networkRows(networks, this.containers);
    this.composeFiles = files;
    if (this.showsVolumes()) {
      void this.measureVolumes();
    }
  }

  private async readComposeFiles(): Promise<ComposeFile[]> {
    const folder = this.deps.folder();
    if (folder === null) {
      return [];
    }
    return this.deps.client.host.composeFiles(folder);
  }

  private showsVolumes(): boolean {
    return [...this.attached].some((leafId) => this.tabOf(leafId) === "volumes");
  }

  /** Asks the daemon what the volumes hold, which it may take a while over. */
  private async measureVolumes(): Promise<void> {
    if (!this.sizesWanted) {
      return;
    }
    this.sizesWanted = false;
    try {
      const answer = await this.deps.client.get<{ Volumes: ApiVolume[] | null }>("/system/df?type=volume");
      for (const volume of answer.Volumes || []) {
        if (volume.UsageData) {
          this.volumeSizes.set(volume.Name, volume.UsageData.Size);
        }
      }
    } catch (error) {
      this.ctx.logger.warn(`docker: could not measure the volumes: ${describe(error)}`);
      return;
    }
    this.volumes = this.volumes.map((row) => {
      const size = this.volumeSizes.get(row.name);
      if (size === undefined || size < 0) {
        return row;
      }
      return { ...row, size };
    });
    this.changes.notify();
  }

  private folderChanged(): void {
    if (this.attached.size > 0) {
      void this.refresh();
    }
  }

  // ── What the host pushes ────────────────────────────────────────

  private handle(event: DockerEvent): void {
    if (event.type === "lines") {
      this.addLines(event.stream, event.lines);
      return;
    }
    if (event.type === "end") {
      this.streamEnded(event.stream, event.message);
      return;
    }
    if (event.type === "connection") {
      this.connectionChanged(event.connected, event.error);
      return;
    }
    if (event.kind === "volume" || event.kind === "container") {
      this.sizesWanted = true;
    }
    this.scheduleRefresh();
    this.followContainer(event.action, event.id);
  }

  private connectionChanged(connected: boolean, error: Failure | null): void {
    if (!connected) {
      if (error !== null) {
        this.fail(error);
      }
      return;
    }
    this.sizesWanted = true;
    void this.refresh().then(() => {
      for (const leafId of this.attached) {
        this.restartStreams(leafId);
      }
    });
  }

  private scheduleRefresh(): void {
    if (this.cancelRefresh !== null) {
      return;
    }
    this.cancelRefresh = this.deps.schedule(() => {
      this.cancelRefresh = null;
      void this.refresh();
    }, REFRESH_DELAY);
  }

  /** Keeps an open container's page current: its details, and its streams when it starts again. */
  private followContainer(action: string, id: string): void {
    for (const leafId of this.attached) {
      const detail = this.recordOf(leafId).detail;
      if (detail === null || detail.kind !== "containers" || detail.id !== id || action === "destroy") {
        continue;
      }
      if (action === "start") {
        this.restartStreams(leafId);
      }
      void this.readDetail(leafId);
    }
  }

  /** Closes the pages of things that are gone. */
  private settleDetails(): void {
    for (const record of this.records.values()) {
      const detail = record.detail;
      if (detail !== null && !this.exists(detail)) {
        record.notice = `${detail.name} was removed.`;
        record.detail = null;
      }
    }
    for (const leafId of this.attached) {
      if (this.recordOf(leafId).detail === null) {
        this.stopStreams(leafId);
      }
    }
  }

  private exists(detail: Detail): boolean {
    if (detail.kind === "containers") {
      return this.containers.some((row) => row.id === detail.id);
    }
    if (detail.kind === "images") {
      return this.images.some((row) => row.key === detail.id);
    }
    if (detail.kind === "volumes") {
      return this.volumes.some((row) => row.name === detail.id);
    }
    return this.networks.some((row) => row.id === detail.id);
  }

  // ── What a pane draws ───────────────────────────────────────────

  /** What a pane draws. Reactive. */
  view(leafId: string): DockerView {
    this.changes.track();
    const record = this.recordOf(leafId);
    let detail: Detail | null = null;
    if (record.detail !== null) {
      detail = { ...record.detail };
    }
    return {
      loading: this.loading,
      failure: this.failure,
      tab: this.tabOf(leafId),
      showStopped: this.showStoppedOf(leafId),
      filter: record.filter,
      selected: record.selected,
      detail,
      log: { ...record.log },
      confirmation: record.confirmation,
      notice: record.notice,
      busy: new Set(this.busy),
    };
  }

  /** The lines of a pane's list. Reactive. */
  entries(leafId: string): ListEntry[] {
    this.changes.track();
    const tab = this.tabOf(leafId);
    const filter = this.recordOf(leafId).filter;
    if (tab === "containers") {
      const groups = containerGroups(this.containers, this.composeFiles);
      return containerEntries(groups, filter, this.showStoppedOf(leafId));
    }
    if (tab === "images") {
      return imageEntries(this.images, filter);
    }
    if (tab === "volumes") {
      return volumeEntries(this.volumes, filter);
    }
    return networkEntries(this.networks, filter);
  }

  /** A container by id. Reactive. */
  container(id: string): ContainerRow | null {
    this.changes.track();
    return this.containers.find((row) => row.id === id) || null;
  }

  /** The kept lines of a pane's log, and which of them hold the search. Reactive. */
  logLines(leafId: string): { lines: LogLine[]; matches: number[] } {
    this.logChanges.track();
    this.changes.track();
    const record = this.recordOf(leafId);
    return { lines: record.lines.all(), matches: record.lines.matches(record.log.search) };
  }

  /** The title of a pane. Reactive. */
  paneTitle(leafId: string): string {
    this.changes.track();
    const detail = this.recordOf(leafId).detail;
    if (detail !== null) {
      return detail.name;
    }
    return "Docker";
  }

  // ── Moving around ───────────────────────────────────────────────

  setTab(leafId: string, tab: Tab): void {
    const record = this.recordOf(leafId);
    // A filter is written for the list it was typed over.
    if (tab !== this.tabOf(leafId)) {
      record.filter = "";
    }
    this.patchState(leafId, { tab });
    this.closeDetail(leafId);
    record.selected = null;
    record.confirmation = null;
    record.notice = "";
    this.changes.notify();
    if (tab === "volumes") {
      void this.measureVolumes();
    }
  }

  toggleStopped(leafId: string): void {
    this.patchState(leafId, { showStopped: !this.showStoppedOf(leafId) });
    this.changes.notify();
  }

  setFilter(leafId: string, filter: string): void {
    this.recordOf(leafId).filter = filter;
    this.changes.notify();
  }

  /** A text box of the pane took or gave up the keyboard. */
  setTyping(leafId: string, typing: boolean): void {
    this.recordOf(leafId).typing = typing;
  }

  /** Whether space should start a leader sequence: a Docker pane has the focus and no box is typed in. */
  acceptsLeaderKey(): boolean {
    const leafId = this.deps.layout.focusedLeafId;
    return this.deps.layout.paneTypeOf(leafId) === DOCKER_PANE_TYPE && !this.recordOf(leafId).typing;
  }

  select(leafId: string, key: string): void {
    this.recordOf(leafId).selected = key;
    this.changes.notify();
  }

  /** The lines of the list the keyboard can stand on: things, and projects with a file. */
  private selectable(leafId: string): ListEntry[] {
    return this.entries(leafId).filter((entry) => entry.type !== "group" || entry.group.file !== null);
  }

  /** The line the keyboard stands on, if it is still shown. */
  selectedEntry(leafId: string): ListEntry | null {
    const selected = this.recordOf(leafId).selected;
    return this.entries(leafId).find((entry) => entry.key === selected) || null;
  }

  moveSelection(leafId: string, step: number): void {
    const entries = this.selectable(leafId);
    if (entries.length === 0) {
      return;
    }
    const at = entries.findIndex((entry) => entry.key === this.recordOf(leafId).selected);
    let next = 0;
    if (at >= 0) {
      next = Math.max(0, Math.min(entries.length - 1, at + step));
    }
    this.select(leafId, entries[next].key);
  }

  /** Opens the page of a line of the list. */
  async open(leafId: string, entry: ListEntry, tab: DetailTab = "info"): Promise<void> {
    if (entry.type === "group") {
      return;
    }
    const record = this.recordOf(leafId);
    this.stopStreams(leafId);
    record.selected = entry.key;
    record.typing = false;
    record.confirmation = null;
    record.notice = "";
    record.lines.clear();
    record.log = freshLog(record.log.wrap);
    let id = "";
    let name = "";
    let kind: Tab = "containers";
    if (entry.type === "container") {
      id = entry.row.id;
      name = entry.row.name;
    } else if (entry.type === "image") {
      id = entry.row.key;
      name = imageTitle(entry.row);
      kind = "images";
    } else if (entry.type === "volume") {
      id = entry.row.name;
      name = entry.row.name;
      kind = "volumes";
    } else {
      id = entry.row.id;
      name = entry.row.name;
      kind = "networks";
    }
    record.detail = { kind, id, name, tab, status: "loading", message: "", inspect: null, revealed: new Set(), usage: null };
    record.focusRequest = "list";
    this.changes.notify();
    await this.readDetail(leafId);
  }

  private async readDetail(leafId: string): Promise<void> {
    const record = this.recordOf(leafId);
    const detail = record.detail;
    if (detail === null) {
      return;
    }
    record.generation += 1;
    const generation = record.generation;
    try {
      const inspect = await this.inspect(detail);
      if (generation !== record.generation || record.detail !== detail) {
        return;
      }
      detail.inspect = inspect;
      detail.status = "ready";
      if (!inspect.running) {
        detail.usage = null;
      }
    } catch (error) {
      if (generation !== record.generation || record.detail !== detail) {
        return;
      }
      detail.status = "error";
      detail.message = describe(error);
    }
    this.changes.notify();
    this.startStreams(leafId);
  }

  private async inspect(detail: Detail): Promise<Inspect> {
    const client = this.deps.client;
    const name = encodeURIComponent(detail.id);
    if (detail.kind === "containers") {
      return containerInspect(await client.get(`/containers/${name}/json`));
    }
    if (detail.kind === "images") {
      const row = this.images.find((image) => image.key === detail.id);
      if (row === undefined) {
        throw new Error(`${detail.name} is gone.`);
      }
      return imageInspect(await client.get(`/images/${encodeURIComponent(row.id)}/json`), row.usedBy);
    }
    if (detail.kind === "volumes") {
      const row = this.volumes.find((volume) => volume.name === detail.id);
      if (row === undefined) {
        throw new Error(`${detail.name} is gone.`);
      }
      return volumeInspect(await client.get(`/volumes/${name}`), row.usedBy, row.size);
    }
    const row = this.networks.find((network) => network.id === detail.id);
    if (row === undefined) {
      throw new Error(`${detail.name} is gone.`);
    }
    return networkInspect(await client.get(`/networks/${name}`), row.usedBy);
  }

  back(leafId: string): void {
    this.closeDetail(leafId);
    this.recordOf(leafId).focusRequest = "list";
    this.changes.notify();
  }

  private closeDetail(leafId: string): void {
    this.stopStreams(leafId);
    const record = this.recordOf(leafId);
    record.detail = null;
    record.lines.clear();
    record.typing = false;
  }

  setDetailTab(leafId: string, tab: DetailTab): void {
    const record = this.recordOf(leafId);
    if (record.detail === null || record.detail.tab === tab) {
      return;
    }
    record.detail.tab = tab;
    record.typing = false;
    if (tab === "logs") {
      this.startStreams(leafId);
    } else {
      this.stopLog(leafId);
    }
    this.changes.notify();
  }

  toggleReveal(leafId: string, name: string): void {
    const detail = this.recordOf(leafId).detail;
    if (detail === null) {
      return;
    }
    const revealed = new Set(detail.revealed);
    if (!revealed.delete(name)) {
      revealed.add(name);
    }
    detail.revealed = revealed;
    this.changes.notify();
  }

  // ── Streams ─────────────────────────────────────────────────────

  /** Follows the stats of a running container, and its log when the pane is on it. */
  private startStreams(leafId: string): void {
    const record = this.recordOf(leafId);
    const detail = record.detail;
    if (!this.attached.has(leafId) || detail === null || detail.kind !== "containers" || detail.inspect === null) {
      return;
    }
    const id = encodeURIComponent(detail.id);
    if (detail.inspect.running && record.statsStream === null) {
      record.statsStream = this.nextStream("stats");
      void this.deps.client.host.follow(record.statsStream, `/containers/${id}/stats?stream=true`, false);
    }
    if (detail.tab === "logs" && record.logStream === null) {
      record.lines.clear();
      record.log.ended = null;
      record.logStream = this.nextStream("logs");
      const path = `/containers/${id}/logs?follow=true&stdout=true&stderr=true&tail=${LOG_TAIL}`;
      void this.deps.client.host.follow(record.logStream, path, !detail.inspect.tty);
      this.logChanges.notify();
    }
  }

  private nextStream(kind: string): string {
    this.streamCount += 1;
    return `${kind}-${Date.now().toString(36)}-${this.streamCount}`;
  }

  private stopLog(leafId: string): void {
    const record = this.recordOf(leafId);
    if (record.logStream !== null) {
      void this.deps.client.host.unfollow(record.logStream);
      record.logStream = null;
    }
  }

  private stopStreams(leafId: string): void {
    this.stopLog(leafId);
    const record = this.recordOf(leafId);
    if (record.statsStream !== null) {
      void this.deps.client.host.unfollow(record.statsStream);
      record.statsStream = null;
    }
  }

  private restartStreams(leafId: string): void {
    this.stopStreams(leafId);
    this.startStreams(leafId);
  }

  private addLines(stream: string, lines: ["out" | "error", string][]): void {
    for (const record of this.records.values()) {
      if (record.logStream === stream) {
        record.lines.add(lines);
        this.logChanges.notify();
        return;
      }
      if (record.statsStream === stream && record.detail !== null) {
        const usage = usageOf(lines[lines.length - 1][1]);
        record.detail.usage = usage;
        this.changes.notify();
        return;
      }
    }
  }

  private streamEnded(stream: string, message: string | null): void {
    for (const record of this.records.values()) {
      if (record.logStream === stream) {
        record.log.ended = message || "The log stream ended.";
        this.changes.notify();
      }
      if (record.statsStream === stream && record.detail !== null) {
        record.statsStream = null;
        record.detail.usage = null;
        this.changes.notify();
      }
    }
  }

  // ── The log ─────────────────────────────────────────────────────

  setFollow(leafId: string, follow: boolean): void {
    const log = this.recordOf(leafId).log;
    if (log.follow !== follow) {
      log.follow = follow;
      this.changes.notify();
    }
  }

  toggleWrap(leafId: string): void {
    const log = this.recordOf(leafId).log;
    log.wrap = !log.wrap;
    this.changes.notify();
  }

  setSearch(leafId: string, search: string): void {
    const record = this.recordOf(leafId);
    record.log.search = search;
    // The newest match is the one looked for first.
    record.log.match = Math.max(0, record.lines.matches(search).length - 1);
    if (search !== "") {
      record.log.follow = false;
    }
    this.changes.notify();
  }

  /** Goes to the next or the previous match, round the ends. */
  nextMatch(leafId: string, step: number): void {
    const record = this.recordOf(leafId);
    const count = record.lines.matches(record.log.search).length;
    if (count === 0) {
      return;
    }
    record.log.match = (((record.log.match + step) % count) + count) % count;
    record.log.follow = false;
    this.changes.notify();
  }

  copyLog(leafId: string): void {
    this.deps.copy(this.recordOf(leafId).lines.text());
  }

  // ── Doing things ────────────────────────────────────────────────

  /** Starts, stops or restarts a container. */
  async containerAction(leafId: string, id: string, action: ContainerAction): Promise<void> {
    if (this.busy.has(id)) {
      return;
    }
    const record = this.recordOf(leafId);
    record.notice = "";
    this.busy.add(id);
    this.changes.notify();
    try {
      await this.deps.client.post(`/containers/${encodeURIComponent(id)}/${action}`);
    } catch (error) {
      record.notice = describe(error);
    }
    this.busy.delete(id);
    await this.refresh();
    this.changes.notify();
  }

  /** Asks before removing the thing of a line. */
  askRemove(leafId: string, entry: ListEntry): void {
    if (entry.type === "group") {
      return;
    }
    if (entry.type === "container") {
      this.askRemoveContainer(leafId, entry.row);
      return;
    }
    if (entry.type === "image") {
      this.askRemoveImage(leafId, entry.row);
      return;
    }
    if (entry.type === "volume") {
      const row = entry.row;
      const question = `Remove the volume ${row.name}? Everything in it is deleted.`;
      this.askUnused(leafId, row.name, row.usedBy, question, `/volumes/${encodeURIComponent(row.name)}`);
      return;
    }
    const row = entry.row;
    if (row.builtin) {
      this.ask(leafId, { message: `${row.name} is one of Docker's own networks and cannot be removed.`, action: null }, null);
      return;
    }
    this.askUnused(leafId, row.name, row.usedBy, `Remove the network ${row.name}?`, `/networks/${encodeURIComponent(row.id)}`);
  }

  private askRemoveContainer(leafId: string, row: ContainerRow): void {
    let message = `Remove the container ${row.name}?`;
    let query = "";
    if (row.state === "running" || row.state === "paused" || row.state === "restarting") {
      message = `${message} It is ${row.state} and will be killed.`;
      query = "?force=true";
    }
    message = `${message} Its volumes are kept.`;
    this.ask(leafId, { message, action: "Remove" }, () =>
      this.deps.client.remove(`/containers/${encodeURIComponent(row.id)}${query}`),
    );
  }

  private askRemoveImage(leafId: string, row: ImageRow): void {
    const title = imageTitle(row);
    let question = `Remove the image ${title}?`;
    let target = row.id;
    if (row.tag !== null) {
      target = row.tag;
    }
    const path = `/images/${encodeURIComponent(target)}`;
    // Taking one of several tags away leaves the image, so containers do not hold it back.
    if (row.tagCount > 1) {
      question = `Remove the tag ${title}? The image keeps its other tags.`;
      this.ask(leafId, { message: question, action: "Remove" }, () => this.deps.client.remove(path));
      return;
    }
    this.askUnused(leafId, title, row.usedBy, question, path);
  }

  /** Asks about removing something, or says who uses it. */
  private askUnused(leafId: string, name: string, usedBy: string[], question: string, path: string): void {
    if (usedBy.length > 0) {
      let holders = "those containers";
      if (usedBy.length === 1) {
        holders = "that container";
      }
      const message = `${name} is in use by ${usedBy.join(", ")}. Remove ${holders} first.`;
      this.ask(leafId, { message, action: null }, null);
      return;
    }
    this.ask(leafId, { message: question, action: "Remove" }, () => this.deps.client.remove(path));
  }

  private ask(leafId: string, confirmation: Confirmation, confirmed: (() => Promise<void>) | null): void {
    const record = this.recordOf(leafId);
    record.confirmation = confirmation;
    record.confirmed = confirmed;
    record.notice = "";
    record.focusRequest = "list";
    this.changes.notify();
  }

  async confirm(leafId: string): Promise<void> {
    const record = this.recordOf(leafId);
    const confirmed = record.confirmed;
    this.cancel(leafId);
    if (confirmed === null) {
      return;
    }
    try {
      await confirmed();
    } catch (error) {
      record.notice = describe(error);
    }
    await this.refresh();
    this.changes.notify();
  }

  cancel(leafId: string): void {
    const record = this.recordOf(leafId);
    record.confirmation = null;
    record.confirmed = null;
    this.changes.notify();
  }

  dismissNotice(leafId: string): void {
    this.recordOf(leafId).notice = "";
    this.changes.notify();
  }

  openPort(port: Port): void {
    const url = portUrl(port);
    if (url !== null) {
      this.deps.openUrl(url);
    }
  }

  /** Opens a shell in a container in a new terminal pane. */
  shell(leafId: string, id: string): void {
    const record = this.recordOf(leafId);
    const row = this.containers.find((container) => container.id === id);
    if (row === undefined) {
      return;
    }
    if (row.state !== "running") {
      record.notice = `${row.name} is not running, so it has no shell to open.`;
      this.changes.notify();
      return;
    }
    if (this.engine.cli === null) {
      record.notice = "Neither docker nor podman is on the PATH, which a shell needs.";
      this.changes.notify();
      return;
    }
    this.deps.layout.focus(leafId);
    this.deps.runInTerminal(shellCommand(this.engine, id));
  }

  /** Brings a project of the open folder up, or asks before taking it down. */
  compose(leafId: string, group: ContainerGroup, action: "up" | "down"): void {
    if (group.file === null) {
      return;
    }
    if (this.engine.cli === null) {
      this.recordOf(leafId).notice = "Neither docker nor podman is on the PATH, which Compose needs.";
      this.changes.notify();
      return;
    }
    const command = composeCommand(this.engine, group, action);
    const run = () => {
      this.deps.layout.focus(leafId);
      this.deps.runInTerminal(command);
    };
    if (action === "up") {
      run();
      return;
    }
    const message = `Take the project ${group.project} down? Its containers and networks are removed. Volumes are kept.`;
    this.ask(leafId, { message, action: "Down" }, async () => run());
  }

  // ── The keyboard ────────────────────────────────────────────────

  /** Asks for the keyboard to go to a box or back to the list. */
  requestFocus(leafId: string, target: FocusTarget): void {
    this.recordOf(leafId).focusRequest = target;
    this.changes.notify();
  }

  /** What was asked to take the keyboard. Reactive. */
  focusRequest(leafId: string): FocusTarget | null {
    this.changes.track();
    return this.recordOf(leafId).focusRequest;
  }

  focusServed(leafId: string): void {
    this.recordOf(leafId).focusRequest = null;
    // Told too, or asking for the same target again would look like nothing changed.
    this.changes.notify();
  }

  /** Acts on a key pressed in the pane, outside its text boxes; true when it was one of the pane's. */
  handleKey(leafId: string, key: string): boolean {
    const record = this.recordOf(leafId);
    // A box's keys reach the pane too, and are only the box's.
    if (record.typing) {
      return false;
    }
    if (record.confirmation !== null) {
      return this.handleConfirmKey(leafId, key);
    }
    const number = Number(key);
    if (number >= 1 && number <= TABS.length) {
      this.setTab(leafId, TABS[number - 1]);
      return true;
    }
    if (record.detail !== null) {
      return this.handleDetailKey(leafId, record.detail, key);
    }
    return this.handleListKey(leafId, key);
  }

  private handleConfirmKey(leafId: string, key: string): boolean {
    if (key === "y") {
      void this.confirm(leafId);
      return true;
    }
    if (key === "n" || key === "Escape") {
      this.cancel(leafId);
      return true;
    }
    return false;
  }

  private handleListKey(leafId: string, key: string): boolean {
    if (key === "j" || key === "ArrowDown") {
      this.moveSelection(leafId, 1);
      return true;
    }
    if (key === "k" || key === "ArrowUp") {
      this.moveSelection(leafId, -1);
      return true;
    }
    if (key === "/") {
      this.requestFocus(leafId, "filter");
      return true;
    }
    if (key === "h") {
      this.toggleStopped(leafId);
      return true;
    }
    const entry = this.selectedEntry(leafId);
    if (entry === null) {
      return false;
    }
    if (entry.type === "group") {
      return this.handleGroupKey(leafId, entry.group, key);
    }
    if (key === "Enter") {
      void this.open(leafId, entry);
      return true;
    }
    if (key === "x" || key === "Delete") {
      this.askRemove(leafId, entry);
      return true;
    }
    if (entry.type !== "container") {
      return false;
    }
    if (key === "l") {
      void this.open(leafId, entry, "logs");
      return true;
    }
    return this.handleContainerKey(leafId, entry.row, key);
  }

  private handleGroupKey(leafId: string, group: ContainerGroup, key: string): boolean {
    if (key === "u") {
      this.compose(leafId, group, "up");
      return true;
    }
    if (key === "d") {
      this.compose(leafId, group, "down");
      return true;
    }
    return false;
  }

  private handleContainerKey(leafId: string, row: ContainerRow, key: string): boolean {
    if (key === "s") {
      void this.containerAction(leafId, row.id, toggleOf(row.state));
      return true;
    }
    if (key === "r") {
      void this.containerAction(leafId, row.id, "restart");
      return true;
    }
    if (key === "e") {
      this.shell(leafId, row.id);
      return true;
    }
    if (key === "o") {
      const port = row.ports.find((candidate) => portUrl(candidate) !== null);
      if (port !== undefined) {
        this.openPort(port);
      }
      return true;
    }
    return false;
  }

  private handleDetailKey(leafId: string, detail: Detail, key: string): boolean {
    if (key === "Escape" || key === "Backspace") {
      this.back(leafId);
      return true;
    }
    if (key === "x" || key === "Delete") {
      const entry = this.selectedEntry(leafId);
      if (entry !== null) {
        this.askRemove(leafId, entry);
      }
      return true;
    }
    if (detail.kind !== "containers") {
      return false;
    }
    if (key === "l") {
      this.setDetailTab(leafId, "logs");
      return true;
    }
    if (key === "i") {
      this.setDetailTab(leafId, "info");
      return true;
    }
    if (detail.tab === "logs" && this.handleLogKey(leafId, key)) {
      return true;
    }
    const row = this.containers.find((container) => container.id === detail.id);
    if (row === undefined) {
      return false;
    }
    return this.handleContainerKey(leafId, row, key);
  }

  private handleLogKey(leafId: string, key: string): boolean {
    if (key === "/") {
      this.requestFocus(leafId, "search");
      return true;
    }
    if (key === "n") {
      this.nextMatch(leafId, 1);
      return true;
    }
    if (key === "N") {
      this.nextMatch(leafId, -1);
      return true;
    }
    if (key === "f") {
      this.setFollow(leafId, !this.recordOf(leafId).log.follow);
      return true;
    }
    if (key === "w") {
      this.toggleWrap(leafId);
      return true;
    }
    if (key === "c") {
      this.copyLog(leafId);
      return true;
    }
    return false;
  }

  // ── Commands ────────────────────────────────────────────────────

  /** The focused Docker pane, else the first, else a new one beside the focused pane. */
  openPane(): string | null {
    const layout = this.deps.layout;
    const ids = layout.leafIds().filter((leafId) => layout.paneTypeOf(leafId) === DOCKER_PANE_TYPE);
    let leafId = ids[0];
    if (ids.includes(layout.focusedLeafId)) {
      leafId = layout.focusedLeafId;
    }
    if (leafId === undefined) {
      layout.splitFocused("row", DOCKER_PANE_TYPE);
      leafId = layout.focusedLeafId;
      if (layout.paneTypeOf(leafId) !== DOCKER_PANE_TYPE) {
        return null;
      }
    }
    layout.focus(leafId);
    this.requestFocus(leafId, "list");
    return leafId;
  }

  /** Opens the pane on a list. */
  show(tab: Tab): void {
    const leafId = this.openPane();
    if (leafId !== null) {
      this.setTab(leafId, tab);
    }
  }

  /** The container a command acts on: the open one, else the selected one, of the focused pane. */
  focusedContainer(): { leafId: string; row: ContainerRow } | null {
    this.changes.track();
    const leafId = this.deps.layout.focusedLeafId;
    if (this.deps.layout.paneTypeOf(leafId) !== DOCKER_PANE_TYPE || this.tabOf(leafId) !== "containers") {
      return null;
    }
    const record = this.recordOf(leafId);
    let id = "";
    if (record.selected !== null) {
      id = record.selected.replace(/^container:/, "");
    }
    if (record.detail !== null) {
      id = record.detail.id;
    }
    const row = this.containers.find((container) => container.id === id);
    if (row === undefined) {
      return null;
    }
    return { leafId, row };
  }

  // ── Inside ──────────────────────────────────────────────────────

  private recordOf(leafId: string): PaneRecord {
    let record = this.records.get(leafId);
    if (record === undefined) {
      record = {
        filter: "",
        selected: null,
        detail: null,
        log: freshLog(true),
        lines: new LogBuffer(),
        logStream: null,
        statsStream: null,
        confirmation: null,
        confirmed: null,
        notice: "",
        focusRequest: null,
        typing: false,
        generation: 0,
      };
      this.records.set(leafId, record);
    }
    return record;
  }

  private stateOf(leafId: string): { tab?: Tab; showStopped?: boolean } {
    const state = this.deps.layout.paneState(leafId)[STATE_KEY];
    if (typeof state !== "object" || state === null) {
      return {};
    }
    return state as { tab?: Tab; showStopped?: boolean };
  }

  private patchState(leafId: string, patch: { tab?: Tab; showStopped?: boolean }): void {
    this.deps.layout.setPaneState(leafId, { [STATE_KEY]: { ...this.stateOf(leafId), ...patch } });
  }

  private tabOf(leafId: string): Tab {
    const tab = this.stateOf(leafId).tab;
    if (tab !== undefined && TABS.includes(tab)) {
      return tab;
    }
    return "containers";
  }

  private showStoppedOf(leafId: string): boolean {
    return this.stateOf(leafId).showStopped !== false;
  }
}
