import { describe, expect, test } from "bun:test";
import { ansiRuns, plainText, wrapRuns } from "../plugins/docker/ansi";
import { containerInspect, variablesOf } from "../plugins/docker/inspect";
import {
  ageText,
  composeCommand,
  containerEntries,
  containerGroups,
  containerRow,
  imageRows,
  portUrl,
  portsOf,
  shellCommand,
  sizeText,
  usageOf,
  type ApiContainer,
  type ComposeFile,
} from "../plugins/docker/model";

/** A container as the list answers it. */
function container(name: string, extra: Partial<ApiContainer> = {}): ApiContainer {
  return { Id: `id-${name}`, Names: [`/${name}`], Image: "redis:7", ImageID: "sha256:1", Created: 100, State: "running", Status: "Up 1 hour", ...extra };
}

/** The labels Compose puts on a project's containers. */
function labels(project: string, file: string): Record<string, string> {
  return { "com.docker.compose.project": project, "com.docker.compose.project.config_files": file };
}

const file: ComposeFile = { path: "/work/shop/compose.yaml", directory: "/work/shop", name: "shop" };

describe("grouping", () => {
  const rows = [
    containerRow(container("loose")),
    containerRow(container("other-db", { Labels: labels("other", "/elsewhere/compose.yaml") })),
    containerRow(container("shop-web", { Labels: labels("custom", file.path), State: "exited", Status: "Exited (0)" })),
  ];

  test("the open folder's project comes first, under the name its containers carry, and loose ones last", () => {
    const groups = containerGroups(rows, [file]);
    expect(groups.map((group) => group.project)).toEqual(["custom", "other", null]);
    expect(groups[0].file).toBe(file);
    expect(groups[0].named).toBe(true);
    expect(groups[1].file).toBeNull();
  });

  test("a file with no containers still has a group", () => {
    const groups = containerGroups([], [file]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ project: "shop", named: false, total: 0 });
  });

  test("a project of the same name from another place is not the file's", () => {
    const elsewhere = containerRow(container("shop-db", { Labels: labels("shop", "/elsewhere/compose.yaml") }));
    const groups = containerGroups([elsewhere], [file]);
    expect(groups.find((group) => group.file !== null)?.total).toBe(0);
  });

  test("stopped containers can be hidden and the filter drops groups it leaves empty", () => {
    const groups = containerGroups(rows, [file]);
    const names = (entries: ReturnType<typeof containerEntries>) =>
      entries.filter((entry) => entry.type === "container").map((entry) => entry.row.name);
    expect(names(containerEntries(groups, "", false))).toEqual(["other-db", "loose"]);
    const filtered = containerEntries(groups, "loose", true);
    expect(filtered.map((entry) => entry.type)).toEqual(["group", "container"]);
  });
});

test("ports listed for IPv4 and IPv6 are one, and only published TCP ports open", () => {
  const ports = portsOf([
    { IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8080, Type: "tcp" },
    { IP: "::", PrivatePort: 80, PublicPort: 8080, Type: "tcp" },
    { PrivatePort: 6379, Type: "tcp" },
  ]);
  expect(ports).toHaveLength(2);
  expect(portUrl(ports[0])).toBe("http://localhost:8080");
  expect(portUrl(ports[1])).toBeNull();
});

test("an image has a row per tag, and knows who uses it", () => {
  const users = [containerRow(container("web"))];
  const rows = imageRows([{ Id: "sha256:1", RepoTags: ["a:1", "a:2"], Size: 5, Created: 1 }, { Id: "sha256:2", RepoTags: null, Size: 1, Created: 1 }], users);
  expect(rows.map((row) => [row.tag, row.tagCount, row.usedBy])).toEqual([[null, 0, []], ["a:1", 2, ["web"]], ["a:2", 2, ["web"]]]);
});

test("ages and sizes read in their largest unit", () => {
  expect(ageText(0, 90_000)).toBe("1m");
  expect(ageText(0, 3 * 86400_000)).toBe("3d");
  expect(sizeText(512)).toBe("512 B");
  expect(sizeText(58_900_000)).toBe("59 MB");
  expect(sizeText(1_440_000_000)).toBe("1.4 GB");
});

test("a stats sample gives processor percent and memory without the cache", () => {
  const sample = {
    cpu_stats: { cpu_usage: { total_usage: 300 }, system_cpu_usage: 2000, online_cpus: 4 },
    precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
    memory_stats: { usage: 1000, limit: 4000, stats: { inactive_file: 200 } },
  };
  expect(usageOf(JSON.stringify(sample))).toEqual({ cpu: 80, memory: 800, limit: 4000 });
  expect(usageOf(JSON.stringify({ memory_stats: {} }))).toBeNull();
});

describe("commands", () => {
  const engine = { cli: "docker", socket: "/run/d.sock" };

  test("a shell runs in the container through the same socket", () => {
    const command = shellCommand(engine, "abc");
    expect(command.slice(4, 10)).toEqual(["docker", "-H", "unix:///run/d.sock", "exec", "-it", "abc"]);
  });

  test("down never asks for volumes to be removed, and names a running project", () => {
    const [group] = containerGroups([containerRow(container("shop-web", { Labels: labels("custom", file.path) }))], [file]);
    const command = composeCommand(engine, group, "down");
    expect(command.slice(4)).toEqual(["docker", "-H", "unix:///run/d.sock", "compose", "-p", "custom", "-f", file.path, "down"]);
    expect(command).not.toContain("-v");
    expect(command).not.toContain("--volumes");
  });

  test("podman is used when that is what is installed", () => {
    const [group] = containerGroups([], [file]);
    expect(composeCommand({ cli: "podman", socket: "/run/p.sock" }, group, "up").slice(4)).toEqual(["podman", "compose", "-f", file.path, "up", "-d"]);
  });
});

test("a log line splits into coloured runs and loses other sequences", () => {
  const line = "\x1b[2K\x1b[1;31mERR\x1b[0m ok \x1b[38;5;196mred\x1b[39m\x1b]0;title\x07!";
  expect(plainText(line)).toBe("ERR ok red!");
  const runs = ansiRuns(line);
  expect(runs.map((run) => run.text)).toEqual(["ERR", " ok ", "red", "!"]);
  expect(runs[0]).toMatchObject({ color: 1, bold: true });
  expect(runs[1]).toMatchObject({ color: null, bold: false });
  expect(runs[2].color).toBe("#ff0000");
});

test("a long line wraps by column, at a space, keeping each run's colour and indentation", () => {
  const rows = wrapRuns(ansiRuns("  \x1b[31malpha beta\x1b[0m gamma"), 10);
  expect(rows.map((row) => row.map((run) => run.text).join(""))).toEqual(["  alpha ", "beta gamma"]);
  expect(rows[1][0]).toMatchObject({ text: "beta", color: 1 });
});

test("environment variables are kept apart from the rows of an inspect page", () => {
  expect(variablesOf(["TOKEN=a=b", "EMPTY"])).toEqual([{ name: "TOKEN", value: "a=b" }, { name: "EMPTY", value: "" }]);
  const page = containerInspect({ Id: "abc", Config: { Env: ["SECRET=hunter2"], Tty: true }, State: { Running: true } });
  expect(JSON.stringify(page.sections)).not.toContain("hunter2");
  expect(page.environment).toEqual([{ name: "SECRET", value: "hunter2" }]);
  expect(page.tty).toBe(true);
});
