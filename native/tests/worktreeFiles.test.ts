import { describe, expect, test } from "bun:test";
import { Context } from "@neoworks/extension-system";
import { resolveInside, WorktreeFilesService } from "../plugins/worktree-files/service";
import { FakeWorktreeFiles } from "./support/fakeWorktreeFiles";

const ROOT = "/work/repo";

/** The service over files in memory, in a plugin that can be unloaded. */
async function boot(paths: string[]) {
  const host = new FakeWorktreeFiles();
  host.paths = new Set(paths.map((path) => `${ROOT}/${path}`));
  const root = new Context();
  let service!: WorktreeFilesService;
  const fiber = root.plugin({
    name: "worktree-files",
    apply(ctx: Context) {
      service = new WorktreeFilesService(ctx, host);
    },
  });
  await fiber;
  return { host, service, fiber };
}

describe("listing", () => {
  test("gives paths relative to the worktree and leaves out what tools keep there", async () => {
    const { service } = await boot([".git/HEAD", "node_modules/a/index.js", ".env", "src/lib/util.ts", "src/index.ts"]);
    expect((await service.listDirectory(ROOT, "")).map((node) => node.name)).toEqual([".env", "src"]);
    expect(await service.listDirectory(ROOT, "src")).toEqual([
      { name: "lib", path: `${ROOT}/src/lib`, relPath: "src/lib", isDir: true },
      { name: "index.ts", path: `${ROOT}/src/index.ts`, relPath: "src/index.ts", isDir: false },
    ]);
  });
});

describe("edits", () => {
  test("a new file gets the directories above it, and never replaces one", async () => {
    const { host, service } = await boot(["README.md"]);
    await service.createFile(ROOT, "docs/guide/start.md");
    expect(host.paths.has(`${ROOT}/docs/guide/`)).toBe(true);
    expect(host.paths.has(`${ROOT}/docs/guide/start.md`)).toBe(true);
    expect(service.createFile(ROOT, "README.md")).rejects.toThrow("README.md already exists");
  });

  test("a renamed file can move into a directory that is not there yet", async () => {
    const { host, service } = await boot(["README.md"]);
    await service.rename(ROOT, "README.md", "docs/README.md");
    expect([...host.paths]).toEqual([`${ROOT}/docs/`, `${ROOT}/docs/README.md`]);
  });

  test("a rename never replaces a file or directory", async () => {
    const { host, service } = await boot(["a.md", "b.md", "docs/guide.md"]);
    const before = [...host.paths];
    expect(service.rename(ROOT, "a.md", "b.md")).rejects.toThrow("b.md already exists");
    expect(service.rename(ROOT, "a.md", "docs")).rejects.toThrow("docs already exists");
    await service.rename(ROOT, "a.md", "a.md");
    expect([...host.paths].filter((path) => !path.endsWith("/"))).toEqual(before);
  });

  test("only the case of a name can change where the file system ignores case", async () => {
    const { host, service } = await boot(["readme.md"]);
    host.exists = async (path) => [...host.paths].some((there) => there.toLowerCase() === path.toLowerCase());
    await service.rename(ROOT, "readme.md", "README.md");
    expect(host.paths.has(`${ROOT}/README.md`)).toBe(true);
  });

  test("a rename is told with both absolute paths, once it is done", async () => {
    const { host, service } = await boot(["README.md"]);
    const heard: string[] = [];
    const stop = service.onRename((from, to) => heard.push(`${from} to ${to}, there: ${host.paths.has(to)}`));
    await service.rename(ROOT, "README.md", "GUIDE.md");
    stop();
    await service.rename(ROOT, "GUIDE.md", "README.md");
    expect(heard).toEqual([`${ROOT}/README.md to ${ROOT}/GUIDE.md, there: true`]);
  });

  test("nothing outside the worktree can be named, nor the worktree itself deleted", async () => {
    const { host, service } = await boot(["README.md"]);
    expect(service.remove(ROOT, "../other")).rejects.toThrow("outside the worktree");
    expect(service.rename(ROOT, "README.md", "a/../../x")).rejects.toThrow("outside the worktree");
    expect(service.remove(ROOT, "")).rejects.toThrow("cannot be deleted");
    expect(service.remove(ROOT, "src/..")).rejects.toThrow("cannot be deleted");
    expect([...host.paths]).toEqual([`${ROOT}/README.md`]);
  });

  test("a path is cleaned up inside the worktree", () => {
    expect(resolveInside(`${ROOT}/`, "./src//lib/../a.ts")).toBe(`${ROOT}/src/a.ts`);
    expect(resolveInside(ROOT, "..name")).toBe(`${ROOT}/..name`);
  });
});

describe("following", () => {
  test("hears changes until the plugin is unloaded, which also stops the watch", async () => {
    const { host, service, fiber } = await boot([]);
    const heard: string[] = [];
    await service.watch(ROOT);
    service.onChange((change) => heard.push(change.relPath));
    host.report(ROOT, "a.ts", "change");
    await fiber.dispose();
    host.report(ROOT, "b.ts", "change");
    expect(heard).toEqual(["a.ts"]);
    expect(host.watched).toEqual([ROOT, null]);
  });
});
