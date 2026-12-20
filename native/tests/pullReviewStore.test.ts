import { describe, expect, test } from "bun:test";
import type { ReviewFile } from "../../src/shared/types";
import { currentMarks, isViewedFile, nextUnviewedFile, remainingText, unviewedFiles } from "../plugins/pull-review/model";
import { parseMarks, reviewId, ViewedStore, viewedPath, writeMarks } from "../plugins/pull-review/store";
import { MemoryReviewFiles } from "./support/memoryReviewFiles";

function file(path: string, blob: string): ReviewFile {
  return { path, changeType: "modified", blob };
}

const files = [file("b.ts", "b1"), file("a.ts", "a1"), file("c/d.ts", "d1")];

describe("which files are viewed", () => {
  test("a file is viewed when its mark names the content it has now", () => {
    expect(isViewedFile({ "a.ts": "a1" }, files[1])).toBe(true);
    expect(isViewedFile({ "a.ts": "a0" }, files[1])).toBe(false);
    expect(isViewedFile({}, files[1])).toBe(false);
  });

  test("only the marks of files still listed at the content they were viewed at hold", () => {
    const marks = { "a.ts": "a1", "b.ts": "b0", "gone.ts": "g1" };
    expect(currentMarks(marks, files)).toEqual({ "a.ts": "a1" });
  });

  test("what is left is in the order the tree lists it, folders before files", () => {
    expect(unviewedFiles(files, { "b.ts": "b1" }).map((entry) => entry.path)).toEqual(["c/d.ts", "a.ts"]);
    expect(unviewedFiles(files, {}).map((entry) => entry.path)).toEqual(["c/d.ts", "a.ts", "b.ts"]);
  });

  test("the next file comes after the current one, wraps round, and is none when everything is viewed", () => {
    expect(nextUnviewedFile(files, {}, null)?.path).toBe("c/d.ts");
    expect(nextUnviewedFile(files, {}, "c/d.ts")?.path).toBe("a.ts");
    expect(nextUnviewedFile(files, {}, "b.ts")?.path).toBe("c/d.ts");
    expect(nextUnviewedFile(files, { "a.ts": "a1" }, "c/d.ts")?.path).toBe("b.ts");
    expect(nextUnviewedFile(files, {}, "not/listed.ts")?.path).toBe("c/d.ts");
    expect(nextUnviewedFile(files, { "a.ts": "a1", "b.ts": "b1", "c/d.ts": "d1" }, "a.ts")).toBeNull();
    expect(nextUnviewedFile([], {}, null)).toBeNull();
  });

  test("the heading says how many are left, or that all are viewed", () => {
    expect(remainingText(5, 3)).toBe("3 of 5 left");
    expect(remainingText(5, 0)).toBe("all 5 viewed");
  });
});

describe("the file the marks are kept in", () => {
  test("holds each review's marks and reads them back", () => {
    const all = { [reviewId("/work/repo", "pull:12")]: { "a.ts": "a1" } };
    expect(parseMarks(writeMarks(all))).toEqual(all);
  });

  test("a text that is not ours, or an entry that is damaged, gives nothing instead of an error", () => {
    expect(parseMarks("not json")).toEqual({});
    expect(parseMarks('{"reviews": 3}')).toEqual({});
    expect(parseMarks('{"reviews": {"x#pull:1": {"a.ts": 5, "b.ts": "", "c.ts": "c1"}, "y#pull:2": "no"}}')).toEqual({ "x#pull:1": { "c.ts": "c1" } });
  });

  test("keeps a review's marks apart by worktree and by review", () => {
    expect(reviewId("/work/repo", "pull:12")).not.toBe(reviewId("/work/repo", "pull:13"));
    expect(reviewId("/work/repo", "pull:12")).not.toBe(reviewId("/work/other", "pull:12"));
  });
});

describe("the store", () => {
  test("keeps marks in Grove's data directory and finds them again in a new store over the same files", async () => {
    const memory = new MemoryReviewFiles();
    const first = new ViewedStore(memory);
    await first.save("/work/repo#pull:12", { "a.ts": "a1" });
    expect(memory.files.has(viewedPath("/data"))).toBe(true);
    const second = new ViewedStore(memory);
    expect(await second.marksOf("/work/repo#pull:12")).toEqual({ "a.ts": "a1" });
    expect(await second.marksOf("/work/repo#pull:13")).toEqual({});
  });

  test("saving no marks forgets the review, and other reviews keep theirs", async () => {
    const store = new ViewedStore(new MemoryReviewFiles());
    await store.save("one", { "a.ts": "a1" });
    await store.save("two", { "b.ts": "b1" });
    await store.save("one", {});
    expect(await store.marksOf("one")).toEqual({});
    expect(await store.marksOf("two")).toEqual({ "b.ts": "b1" });
  });

  test("a failed write rejects, and the next one still goes through in order", async () => {
    const memory = new MemoryReviewFiles();
    const store = new ViewedStore(memory);
    memory.failNextWrite = "disk full";
    await expect(store.save("one", { "a.ts": "a1" })).rejects.toThrow("disk full");
    await store.save("one", { "a.ts": "a2" });
    expect(parseMarks(memory.files.get(viewedPath("/data")) as string)).toEqual({ one: { "a.ts": "a2" } });
  });
});
