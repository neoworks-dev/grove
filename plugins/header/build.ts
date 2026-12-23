// Which Grove is running, as the header shows it: the nightly has the inverted logo, and the label
// at the right end names the version. The host answers it once (`src/build_info.rs`).

import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";

export interface BuildInfo {
  version: string;
  /** `stable` or `nightly` for an installed Grove, `dev` for one that runs from a checkout. */
  channel: string;
  /** The commit it was built from; empty for `dev`. */
  commit: string;
}

/** The build, which is there a moment after the header is. */
export class RunningBuild {
  private known: BuildInfo | null = null;
  private changes: ChangeSignal = createChangeSignal();

  /** Asks the host. A host that cannot say leaves the header with the plain logo and no label. */
  async read(ask: () => Promise<BuildInfo>): Promise<void> {
    try {
      this.known = await ask();
    } catch {
      return;
    }
    this.changes.notify();
  }

  /** The logo of this build. Reactive. */
  logo(): string {
    this.changes.track();
    if (this.known !== null && this.known.channel === "nightly") {
      return "assets/grove-icon-nightly.png";
    }
    return "assets/grove-icon.png";
  }

  /** The label of this build, or an empty one until it is known. Reactive. */
  label(): string {
    this.changes.track();
    if (this.known === null) {
      return "";
    }
    return buildLabel(this.known);
  }
}

/** What a build is called: a release by its version, a nightly by its commit too. */
export function buildLabel(build: BuildInfo): string {
  if (build.channel === "stable") {
    return `v${build.version}`;
  }
  if (build.channel === "nightly") {
    return `nightly · ${build.commit.slice(0, 7)}`;
  }
  return `v${build.version} · ${build.channel}`;
}
