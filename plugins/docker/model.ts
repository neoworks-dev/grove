// What the Docker pane shows, built from the Engine API's answers: the rows of the four lists,
// their grouping by Compose project, the text of ages, sizes and ports, the figures of a stats
// sample and the commands that run in a terminal. No state and no host.

/** The lists of the pane. */
export type Tab = "containers" | "images" | "volumes" | "networks";

export const TABS: readonly Tab[] = ["containers", "images", "volumes", "networks"];

/** The containers, as `GET /containers/json` gives them, as far as they are read. */
export interface ApiContainer {
  Id: string;
  Names?: string[];
  Image: string;
  ImageID: string;
  Created: number;
  State: string;
  Status: string;
  Ports?: ApiPort[];
  Labels?: Record<string, string> | null;
  Mounts?: { Type: string; Name?: string }[];
  NetworkSettings?: { Networks?: Record<string, unknown> | null };
}

export interface ApiPort {
  IP?: string;
  PrivatePort: number;
  PublicPort?: number;
  Type: string;
}

export interface ApiImage {
  Id: string;
  RepoTags?: string[] | null;
  Size: number;
  Created: number;
}

export interface ApiVolume {
  Name: string;
  Driver: string;
  Mountpoint: string;
  CreatedAt?: string;
  Labels?: Record<string, string> | null;
  UsageData?: { Size: number } | null;
}

export interface ApiNetwork {
  Id: string;
  Name: string;
  Driver: string;
  Scope: string;
  IPAM?: { Config?: { Subnet?: string; Gateway?: string }[] | null };
}

export type Health = "healthy" | "unhealthy" | "starting";

/** A port of a container; `publicPort` is null while it is not published. */
export interface Port {
  privatePort: number;
  publicPort: number | null;
  protocol: string;
  hostAddress: string;
}

export interface ContainerRow {
  id: string;
  name: string;
  image: string;
  imageId: string;
  /** `running`, `exited`, `paused`, `created`, `restarting` or `dead`. */
  state: string;
  status: string;
  health: Health | null;
  ports: Port[];
  /** Seconds since 1970. */
  created: number;
  /** The Compose project, or null for a container outside one. */
  project: string | null;
  service: string;
  configFiles: string[];
  workingDirectory: string;
  volumes: string[];
  networks: string[];
}

export interface ImageRow {
  /** What the row is told apart by: the tag, or the id of an untagged image. */
  key: string;
  id: string;
  /** Null for an image with no tag. */
  tag: string | null;
  /** How many tags the image has in all. */
  tagCount: number;
  size: number;
  created: number;
  usedBy: string[];
}

export interface VolumeRow {
  name: string;
  driver: string;
  created: string;
  /** Bytes, or null while not measured. */
  size: number | null;
  usedBy: string[];
}

export interface NetworkRow {
  id: string;
  name: string;
  driver: string;
  scope: string;
  subnet: string;
  /** One of the networks the daemon makes itself, which cannot be removed. */
  builtin: boolean;
  usedBy: string[];
}

/** A Compose file of the open folder, as the host finds it. */
export interface ComposeFile {
  path: string;
  directory: string;
  name: string;
}

/** A group of the containers list: a Compose project, or everything outside one. */
export interface ContainerGroup {
  /** The project's name, or null for containers outside a project. */
  project: string | null;
  /** The file of the open folder that describes it, when there is one. */
  file: ComposeFile | null;
  /** Whether the project's name is the one its containers carry, not one guessed from the file. */
  named: boolean;
  running: number;
  total: number;
  containers: ContainerRow[];
}

/** One line of a list: a group's heading or a thing. */
export type ListEntry =
  | { type: "group"; key: string; group: ContainerGroup }
  | { type: "container"; key: string; row: ContainerRow }
  | { type: "image"; key: string; row: ImageRow }
  | { type: "volume"; key: string; row: VolumeRow }
  | { type: "network"; key: string; row: NetworkRow };

const BUILTIN_NETWORKS = ["bridge", "host", "none", "podman"];

/** What the one start-or-stop control does to a container in a state. */
export function toggleOf(state: string): "start" | "stop" {
  if (state === "running") {
    return "stop";
  }
  return "start";
}

/** A container's row, from the list answer. */
export function containerRow(api: ApiContainer): ContainerRow {
  const labels = api.Labels || {};
  let name = api.Id.slice(0, 12);
  if (api.Names !== undefined && api.Names.length > 0) {
    name = api.Names[0].replace(/^\//, "");
  }
  const volumes: string[] = [];
  for (const mount of api.Mounts || []) {
    if (mount.Type === "volume" && mount.Name !== undefined) {
      volumes.push(mount.Name);
    }
  }
  let networks: string[] = [];
  if (api.NetworkSettings && api.NetworkSettings.Networks) {
    networks = Object.keys(api.NetworkSettings.Networks);
  }
  let configFiles: string[] = [];
  const declared = labels["com.docker.compose.project.config_files"];
  if (declared !== undefined && declared !== "") {
    configFiles = declared.split(",");
  }
  let project: string | null = null;
  if (labels["com.docker.compose.project"]) {
    project = labels["com.docker.compose.project"];
  }
  return {
    id: api.Id,
    name,
    image: imageName(api.Image),
    imageId: api.ImageID,
    state: api.State,
    status: api.Status,
    health: healthOf(api.Status),
    ports: portsOf(api.Ports || []),
    created: api.Created,
    project,
    service: labels["com.docker.compose.service"] || "",
    configFiles,
    workingDirectory: labels["com.docker.compose.project.working_dir"] || "",
    volumes,
    networks,
  };
}

/** An image reference as it reads in a row: a digest is cut to its start. */
export function imageName(reference: string): string {
  if (reference.startsWith("sha256:")) {
    return reference.slice(7, 19);
  }
  return reference.split("@")[0];
}

/** The health a status line mentions. */
export function healthOf(status: string): Health | null {
  if (status.includes("(healthy)")) {
    return "healthy";
  }
  if (status.includes("(unhealthy)")) {
    return "unhealthy";
  }
  if (status.includes("(health: starting)")) {
    return "starting";
  }
  return null;
}

/** The ports without the doubles the daemon lists for IPv4 and IPv6, ordered by port. */
export function portsOf(ports: ApiPort[]): Port[] {
  const found = new Map<string, Port>();
  for (const port of ports) {
    let publicPort: number | null = null;
    if (port.PublicPort !== undefined) {
      publicPort = port.PublicPort;
    }
    const key = `${port.PrivatePort}/${port.Type}/${publicPort}`;
    if (!found.has(key)) {
      found.set(key, { privatePort: port.PrivatePort, publicPort, protocol: port.Type, hostAddress: port.IP || "" });
    }
  }
  return [...found.values()].sort((a, b) => a.privatePort - b.privatePort);
}

/** How a port reads: `8080:80` when published, else `80`. */
export function portLabel(port: Port): string {
  let label = String(port.privatePort);
  if (port.publicPort !== null) {
    label = `${port.publicPort}:${port.privatePort}`;
  }
  if (port.protocol !== "tcp") {
    label = `${label}/${port.protocol}`;
  }
  return label;
}

/** The address a published port is opened at, or null when it cannot be opened in a browser. */
export function portUrl(port: Port): string | null {
  if (port.publicPort === null || port.protocol !== "tcp") {
    return null;
  }
  let host = port.hostAddress;
  if (host === "" || host === "0.0.0.0" || host === "::") {
    host = "localhost";
  } else if (host.includes(":")) {
    host = `[${host}]`;
  }
  let scheme = "http";
  if (port.privatePort === 443 || port.privatePort === 8443) {
    scheme = "https";
  }
  return `${scheme}://${host}:${port.publicPort}`;
}

/** The rows of the images list: one per tag, and one per untagged image. */
export function imageRows(images: ApiImage[], containers: ContainerRow[]): ImageRow[] {
  const rows: ImageRow[] = [];
  for (const image of images) {
    const tags = (image.RepoTags || []).filter((tag) => tag !== "<none>:<none>");
    const users = containers.filter((container) => container.imageId === image.Id);
    const shared = { id: image.Id, size: image.Size, created: image.Created, tagCount: tags.length };
    if (tags.length === 0) {
      rows.push({ ...shared, key: image.Id, tag: null, usedBy: users.map((user) => user.name) });
    }
    for (const tag of tags) {
      rows.push({ ...shared, key: tag, tag, usedBy: users.map((user) => user.name) });
    }
  }
  return rows.sort((a, b) => imageTitle(a).localeCompare(imageTitle(b)));
}

/** What an image row is called. */
export function imageTitle(row: ImageRow): string {
  if (row.tag !== null) {
    return row.tag;
  }
  return `<untagged> ${row.id.replace("sha256:", "").slice(0, 12)}`;
}

/** The rows of the volumes list, with the measured sizes when there are any. */
export function volumeRows(volumes: ApiVolume[], containers: ContainerRow[], sizes: Map<string, number>): VolumeRow[] {
  const rows = volumes.map((volume) => {
    let size: number | null = null;
    const measured = sizes.get(volume.Name);
    if (measured !== undefined && measured >= 0) {
      size = measured;
    }
    return {
      name: volume.Name,
      driver: volume.Driver,
      created: volume.CreatedAt || "",
      size,
      usedBy: containers.filter((container) => container.volumes.includes(volume.Name)).map((user) => user.name),
    };
  });
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** The rows of the networks list. */
export function networkRows(networks: ApiNetwork[], containers: ContainerRow[]): NetworkRow[] {
  const rows = networks.map((network) => {
    const config = network.IPAM?.Config || [];
    const subnets = config.map((entry) => entry.Subnet || "").filter((subnet) => subnet !== "");
    return {
      id: network.Id,
      name: network.Name,
      driver: network.Driver,
      scope: network.Scope,
      subnet: subnets.join(", "),
      builtin: BUILTIN_NETWORKS.includes(network.Name),
      usedBy: containers.filter((container) => container.networks.includes(network.Name)).map((user) => user.name),
    };
  });
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether a container belongs to the project of a file. */
function fromFile(container: ContainerRow, file: ComposeFile): boolean {
  if (container.configFiles.length > 0) {
    return container.configFiles.includes(file.path);
  }
  return container.workingDirectory === file.directory;
}

/**
 * The containers grouped by Compose project: the projects of the open folder first, then the other
 * projects, then the containers outside one. A file with no containers still has its group.
 */
export function containerGroups(containers: ContainerRow[], files: ComposeFile[]): ContainerGroup[] {
  const groups = new Map<string, ContainerGroup>();
  const standalone: ContainerGroup = emptyGroup(null);
  for (const container of containers) {
    let group = standalone;
    if (container.project !== null) {
      group = groups.get(container.project) || emptyGroup(container.project);
      group.named = true;
      groups.set(container.project, group);
    }
    group.containers.push(container);
  }
  for (const file of files) {
    let group = [...groups.values()].find((candidate) => candidate.containers.some((container) => fromFile(container, file)));
    if (group === undefined) {
      group = groups.get(file.name);
      // A project of the same name that came from somewhere else is not this file's.
      if (group !== undefined && group.containers.length > 0) {
        group = emptyGroup(file.name);
        groups.set(`${file.name}\n${file.path}`, group);
      }
    }
    if (group === undefined) {
      group = emptyGroup(file.name);
      groups.set(file.name, group);
    }
    if (group.file === null) {
      group.file = file;
    }
  }
  const all = [...groups.values()].sort(compareGroups);
  if (standalone.containers.length > 0) {
    all.push(standalone);
  }
  for (const group of all) {
    group.total = group.containers.length;
    group.running = group.containers.filter((container) => container.state === "running").length;
    group.containers.sort((a, b) => a.name.localeCompare(b.name));
  }
  return all;
}

/** A group with nothing in it yet. */
function emptyGroup(project: string | null): ContainerGroup {
  return { project, file: null, named: false, running: 0, total: 0, containers: [] };
}

/** Projects of the open folder before others, then by name. */
function compareGroups(a: ContainerGroup, b: ContainerGroup): number {
  if ((a.file === null) !== (b.file === null)) {
    if (a.file === null) {
      return 1;
    }
    return -1;
  }
  return String(a.project).localeCompare(String(b.project));
}

/** Whether any of the texts holds the filter, ignoring case. */
export function matches(filter: string, texts: string[]): boolean {
  const wanted = filter.trim().toLowerCase();
  if (wanted === "") {
    return true;
  }
  return texts.some((text) => text.toLowerCase().includes(wanted));
}

/** The texts a container is found by. */
function containerTexts(row: ContainerRow): string[] {
  return [row.name, row.image, row.project || "", row.state, ...row.ports.map(portLabel)];
}

/** The containers list: group headings and the containers the filter and the stopped toggle leave. */
export function containerEntries(groups: ContainerGroup[], filter: string, showStopped: boolean): ListEntry[] {
  const entries: ListEntry[] = [];
  for (const group of groups) {
    const shown = group.containers.filter(
      (row) => (showStopped || row.state !== "exited") && matches(filter, containerTexts(row)),
    );
    const named = group.project !== null && matches(filter, [group.project]);
    if (shown.length === 0 && filter.trim() !== "" && !named) {
      continue;
    }
    entries.push({ type: "group", key: `group:${group.project}:${group.file?.path}`, group });
    for (const row of shown) {
      entries.push({ type: "container", key: `container:${row.id}`, row });
    }
  }
  return entries;
}

/** The images the filter leaves. */
export function imageEntries(rows: ImageRow[], filter: string): ListEntry[] {
  return rows
    .filter((row) => matches(filter, [imageTitle(row), ...row.usedBy]))
    .map((row) => ({ type: "image", key: `image:${row.key}`, row }));
}

/** The volumes the filter leaves. */
export function volumeEntries(rows: VolumeRow[], filter: string): ListEntry[] {
  return rows
    .filter((row) => matches(filter, [row.name, ...row.usedBy]))
    .map((row) => ({ type: "volume", key: `volume:${row.name}`, row }));
}

/** The networks the filter leaves. */
export function networkEntries(rows: NetworkRow[], filter: string): ListEntry[] {
  return rows
    .filter((row) => matches(filter, [row.name, row.driver, ...row.usedBy]))
    .map((row) => ({ type: "network", key: `network:${row.id}`, row }));
}

/** How long ago, in the largest whole unit: `5s`, `12m`, `3h`, `4d`, `7w`, `2y`. */
export function ageText(createdSeconds: number, nowMilliseconds: number): string {
  const seconds = Math.max(0, Math.floor(nowMilliseconds / 1000 - createdSeconds));
  const units: [number, string][] = [
    [31536000, "y"],
    [604800, "w"],
    [86400, "d"],
    [3600, "h"],
    [60, "m"],
  ];
  for (const [length, suffix] of units) {
    if (seconds >= length) {
      return `${Math.floor(seconds / length)}${suffix}`;
    }
  }
  return `${seconds}s`;
}

/** A size in decimal units, as the Docker CLI writes them. */
export function sizeText(bytes: number): string {
  const units = ["B", "kB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  let digits = 0;
  if (unit > 0 && value < 10) {
    digits = 1;
  }
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** What one sample of a container's stats comes to. */
export interface Usage {
  /** Percent of one processor, so two busy ones are 200. */
  cpu: number;
  /** Bytes, without the cached files. */
  memory: number;
  limit: number;
}

interface ApiStats {
  cpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number; online_cpus?: number };
  precpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number };
  memory_stats?: { usage?: number; limit?: number; stats?: Record<string, number> };
}

/** The figures of one line of the stats stream, or null when it carries none, as for a stopped container. */
export function usageOf(line: string): Usage | null {
  let stats: ApiStats;
  try {
    stats = JSON.parse(line) as ApiStats;
  } catch {
    return null;
  }
  const memory = stats.memory_stats;
  if (memory === undefined || memory.usage === undefined) {
    return null;
  }
  const now = stats.cpu_stats;
  const before = stats.precpu_stats;
  let cpu = 0;
  const used = (now?.cpu_usage?.total_usage || 0) - (before?.cpu_usage?.total_usage || 0);
  const system = (now?.system_cpu_usage || 0) - (before?.system_cpu_usage || 0);
  // The first sample has nothing before it, which would read as the whole time since boot.
  if (before?.system_cpu_usage !== undefined && before.system_cpu_usage > 0 && system > 0 && used > 0) {
    cpu = (used / system) * (now?.online_cpus || 1) * 100;
  }
  const cached = memory.stats?.inactive_file || memory.stats?.total_inactive_file || 0;
  return { cpu, memory: memory.usage - cached, limit: memory.limit || 0 };
}

/** Where the command line tool finds the engine. */
export interface Engine {
  /** `docker`, `podman`, or null when neither is installed. */
  cli: string | null;
  socket: string | null;
}

/** The start of a command line for the engine the pane reads. */
function program(engine: Engine): string[] {
  if (engine.cli === "docker" && engine.socket !== null) {
    return ["docker", "-H", `unix://${engine.socket}`];
  }
  return [String(engine.cli)];
}

/** Runs a shell inside a container, and keeps the terminal open to say so when none can be started. */
export function shellCommand(engine: Engine, containerId: string): string[] {
  const script =
    '"$@"; status=$?; if [ $status -ge 125 ] && [ $status -le 127 ]; then ' +
    'echo "Could not start a shell in this container. Press Enter to close."; read -r line; fi';
  const inside = "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi";
  return ["sh", "-c", script, "sh", ...program(engine), "exec", "-it", containerId, "sh", "-c", inside];
}

/** Brings a project up or down, showing the output, and leaves a shell behind so it stays readable. */
export function composeCommand(engine: Engine, group: ContainerGroup, action: "up" | "down"): string[] {
  if (group.file === null) {
    return [];
  }
  const args = [...program(engine), "compose"];
  if (group.named && group.project !== null) {
    args.push("-p", group.project);
  }
  args.push("-f", group.file.path);
  if (action === "up") {
    args.push("up", "-d");
  } else {
    args.push("down");
  }
  const script = 'echo "\\$ $*"; "$@"; status=$?; echo; echo "[exit $status]"; exec "${SHELL:-/bin/sh}" -i';
  return ["sh", "-c", script, "sh", ...args];
}
