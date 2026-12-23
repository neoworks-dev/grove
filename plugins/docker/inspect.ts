// What the inspect page of a thing lists, from the Engine API's inspect answers. Environment
// variables are kept apart from the rest, because their values are only shown on request.

import { sizeText } from "./model";

export interface InspectRow {
  label: string;
  value: string;
}

export interface InspectSection {
  title: string;
  rows: InspectRow[];
}

/** A variable of the environment; its value may be a secret. */
export interface Variable {
  name: string;
  value: string;
}

export interface Inspect {
  sections: InspectSection[];
  environment: Variable[];
  /** Whether a container runs with a terminal, which decides how its log stream is read. */
  tty: boolean;
  running: boolean;
}

interface ApiContainerInspect {
  Id: string;
  Path?: string;
  Args?: string[];
  Created?: string;
  RestartCount?: number;
  State?: { Status?: string; Running?: boolean; ExitCode?: number; Error?: string; Health?: { Status?: string } };
  Config?: { Image?: string; Env?: string[] | null; Tty?: boolean; WorkingDir?: string; User?: string };
  HostConfig?: { RestartPolicy?: { Name?: string } };
  Mounts?: { Type: string; Name?: string; Source?: string; Destination: string; RW?: boolean }[];
  NetworkSettings?: {
    Ports?: Record<string, { HostIp: string; HostPort: string }[] | null> | null;
    Networks?: Record<string, { IPAddress?: string; Gateway?: string; Aliases?: string[] | null }> | null;
  };
}

interface ApiImageInspect {
  Id: string;
  RepoTags?: string[] | null;
  Created?: string;
  Size?: number;
  Architecture?: string;
  Os?: string;
  Config?: {
    Env?: string[] | null;
    Cmd?: string[] | null;
    Entrypoint?: string[] | null;
    WorkingDir?: string;
    ExposedPorts?: Record<string, unknown> | null;
  };
}

interface ApiVolumeInspect {
  Name: string;
  Driver?: string;
  Mountpoint?: string;
  CreatedAt?: string;
  Scope?: string;
  Labels?: Record<string, string> | null;
}

interface ApiNetworkInspect {
  Id: string;
  Name: string;
  Driver?: string;
  Scope?: string;
  Internal?: boolean;
  Created?: string;
  IPAM?: { Config?: { Subnet?: string; Gateway?: string }[] | null };
  Containers?: Record<string, { Name: string; IPv4Address?: string }> | null;
  Labels?: Record<string, string> | null;
}

/** Splits `NAME=value` lines; a value may hold `=` itself. */
export function variablesOf(lines: string[] | null | undefined): Variable[] {
  return (lines || []).map((line) => {
    const at = line.indexOf("=");
    if (at < 0) {
      return { name: line, value: "" };
    }
    return { name: line.slice(0, at), value: line.slice(at + 1) };
  });
}

/** The rows that have something to say. */
function rows(pairs: [string, string | number | undefined][]): InspectRow[] {
  const found: InspectRow[] = [];
  for (const [label, value] of pairs) {
    if (value !== undefined && value !== "") {
      found.push({ label, value: String(value) });
    }
  }
  return found;
}

/** A section, left out when it is empty. */
function section(title: string, content: InspectRow[]): InspectSection[] {
  if (content.length === 0) {
    return [];
  }
  return [{ title, rows: content }];
}

/** The page of a container. */
export function containerInspect(api: ApiContainerInspect): Inspect {
  const state = api.State || {};
  let exit: number | undefined;
  if (state.Status === "exited") {
    exit = state.ExitCode;
  }
  const command = [api.Path || "", ...(api.Args || [])].join(" ").trim();
  const general = rows([
    ["Id", api.Id.slice(0, 12)],
    ["Image", api.Config?.Image],
    ["Command", command],
    ["State", state.Status],
    ["Health", state.Health?.Status],
    ["Exit code", exit],
    ["Error", state.Error],
    ["Created", api.Created],
    ["Restart policy", api.HostConfig?.RestartPolicy?.Name],
    ["Restarts", api.RestartCount],
    ["User", api.Config?.User],
    ["Working directory", api.Config?.WorkingDir],
  ]);
  const mounts = (api.Mounts || []).map((mount) => {
    let source = mount.Name || mount.Source || mount.Type;
    if (mount.RW === false) {
      source = `${source} (read only)`;
    }
    return { label: mount.Destination, value: source };
  });
  const networks = Object.entries(api.NetworkSettings?.Networks || {}).map(([name, network]) => {
    return { label: name, value: network.IPAddress || "no address" };
  });
  const ports = Object.entries(api.NetworkSettings?.Ports || {}).map(([port, bindings]) => {
    const published = (bindings || []).map((binding) => `${binding.HostIp}:${binding.HostPort}`);
    return { label: port, value: published.join(", ") || "not published" };
  });
  return {
    sections: [
      ...section("Container", general),
      ...section("Ports", ports),
      ...section("Networks", networks),
      ...section("Mounts", mounts),
    ],
    environment: variablesOf(api.Config?.Env),
    tty: api.Config?.Tty === true,
    running: state.Running === true,
  };
}

/** The page of an image. */
export function imageInspect(api: ApiImageInspect, usedBy: string[]): Inspect {
  const config = api.Config || {};
  let size: string | undefined;
  if (api.Size !== undefined) {
    size = sizeText(api.Size);
  }
  const general = rows([
    ["Id", api.Id.replace("sha256:", "").slice(0, 12)],
    ["Tags", (api.RepoTags || []).join(", ")],
    ["Size", size],
    ["Created", api.Created],
    ["Platform", [api.Os, api.Architecture].filter(Boolean).join("/")],
    ["Entrypoint", (config.Entrypoint || []).join(" ")],
    ["Command", (config.Cmd || []).join(" ")],
    ["Working directory", config.WorkingDir],
    ["Exposed ports", Object.keys(config.ExposedPorts || {}).join(", ")],
  ]);
  return {
    sections: [...section("Image", general), usedSection(usedBy)],
    environment: variablesOf(config.Env),
    tty: false,
    running: false,
  };
}

/** The page of a volume. */
export function volumeInspect(api: ApiVolumeInspect, usedBy: string[], size: number | null): Inspect {
  let measured: string | undefined;
  if (size !== null) {
    measured = sizeText(size);
  }
  const general = rows([
    ["Name", api.Name],
    ["Driver", api.Driver],
    ["Scope", api.Scope],
    ["Size", measured],
    ["Mount point", api.Mountpoint],
    ["Created", api.CreatedAt],
  ]);
  return {
    sections: [...section("Volume", general), usedSection(usedBy), ...section("Labels", labelRows(api.Labels))],
    environment: [],
    tty: false,
    running: false,
  };
}

/** The page of a network. */
export function networkInspect(api: ApiNetworkInspect, usedBy: string[]): Inspect {
  const config = api.IPAM?.Config || [];
  let internal = "no";
  if (api.Internal === true) {
    internal = "yes";
  }
  const general = rows([
    ["Id", api.Id.slice(0, 12)],
    ["Name", api.Name],
    ["Driver", api.Driver],
    ["Scope", api.Scope],
    ["Internal", internal],
    ["Subnet", config.map((entry) => entry.Subnet || "").join(", ")],
    ["Gateway", config.map((entry) => entry.Gateway || "").join(", ")],
    ["Created", api.Created],
  ]);
  const attached = Object.values(api.Containers || {}).map((container) => {
    return { label: container.Name, value: container.IPv4Address || "" };
  });
  return {
    sections: [
      ...section("Network", general),
      ...section("Running containers", attached),
      usedSection(usedBy),
      ...section("Labels", labelRows(api.Labels)),
    ],
    environment: [],
    tty: false,
    running: false,
  };
}

/** Which containers use the thing, also when none does. */
function usedSection(usedBy: string[]): InspectSection {
  if (usedBy.length === 0) {
    return { title: "Used by", rows: [{ label: "Containers", value: "none" }] };
  }
  return { title: "Used by", rows: usedBy.map((name) => ({ label: "Container", value: name })) };
}

/** Labels as rows. */
function labelRows(labels: Record<string, string> | null | undefined): InspectRow[] {
  return Object.entries(labels || {}).map(([label, value]) => ({ label, value }));
}
