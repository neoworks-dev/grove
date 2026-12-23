import { describe, expect, test } from "bun:test";
import { RunningBuild, type BuildInfo } from "../plugins/header/build";

/** The header's view of a build the host answers. */
async function running(build: BuildInfo): Promise<RunningBuild> {
  const shown = new RunningBuild();
  await shown.read(async () => build);
  return shown;
}

describe("the build in the header", () => {
  test("the nightly has the inverted logo and names its commit", async () => {
    const nightly = await running({ version: "0.0.1-alpha", channel: "nightly", commit: "23cdeb30aa11" });
    expect(nightly.logo()).toBe("assets/grove-icon-nightly.png");
    expect(nightly.label()).toBe("nightly · 23cdeb3");
  });

  test("the stable one and a checkout have the plain logo and name the version", async () => {
    const stable = await running({ version: "0.0.1-alpha", channel: "stable", commit: "23cdeb30aa11" });
    expect(stable.logo()).toBe("assets/grove-icon.png");
    expect(stable.label()).toBe("v0.0.1-alpha");
    const checkout = await running({ version: "0.0.1-alpha", channel: "dev", commit: "" });
    expect(checkout.logo()).toBe("assets/grove-icon.png");
    expect(checkout.label()).toBe("v0.0.1-alpha · dev");
  });

  test("a host that cannot say leaves the plain logo without a label", async () => {
    const shown = new RunningBuild();
    await shown.read(async () => {
      throw new Error("no such command");
    });
    expect(shown.logo()).toBe("assets/grove-icon.png");
    expect(shown.label()).toBe("");
  });
});
