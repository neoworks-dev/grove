import { describe, expect, test } from "bun:test";
import { UpdateCheck, type PublishedBuild } from "../plugins/header/updates";

/** A check over a host that answers these, after both questions were asked once. */
async function checked(installed: string | null, published: PublishedBuild | null): Promise<UpdateCheck> {
  const updates = new UpdateCheck({ installed: async () => installed, published: async () => published });
  await updates.checkInstalled();
  await updates.checkPublished();
  return updates;
}

describe("the update in the header", () => {
  test("is absent while this Grove is the newest", async () => {
    expect((await checked(null, null)).notice()).toBeNull();
  });

  test("names a new release, and for the nightly that main is ahead", async () => {
    const release = await checked(null, { name: "v0.0.2", commit: "bbbbbbbbbb" });
    expect(release.notice()).toEqual({ label: "v0.0.2 available", detail: "Run task install:stable to install it" });
    const nightly = await checked(null, { name: "main", commit: "cccccccccc" });
    expect(nightly.notice()?.label).toBe("Update available");
    expect(nightly.notice()?.detail).toContain("ccccccc");
  });

  test("asks for a restart once one is installed, even when there is a newer one still", async () => {
    const updates = await checked("aaaaaaaaaa", { name: "main", commit: "cccccccccc" });
    expect(updates.notice()?.label).toBe("Restart to update");
  });

  test("stays when a later check fails", async () => {
    let online = true;
    const updates = new UpdateCheck({
      installed: async () => null,
      published: async () => {
        if (!online) {
          throw new Error("no network");
        }
        return { name: "v0.0.2", commit: "bbbbbbbbbb" };
      },
    });
    await updates.checkPublished();
    online = false;
    await updates.checkPublished();
    expect(updates.notice()?.label).toBe("v0.0.2 available");
  });
});
