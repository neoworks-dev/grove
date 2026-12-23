// Whether the header offers a newer Grove. The host answers both questions (`src/updates.rs`): what is
// installed in this Grove's place, which a restart brings, and what is on GitHub, which has to be
// installed first. The first only reads a file, so it is asked often.

import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";

const INSTALLED_CHECK_MS = 60 * 1000;
const PUBLISHED_CHECK_MS = 60 * 60 * 1000;

/** What the remote has that this Grove does not: a tag, or `main`. */
export interface PublishedBuild {
  name: string;
  commit: string;
}

/** What the host can say about newer builds. */
export interface UpdateHost {
  /** The commit installed in place of the running one, or null. */
  installed(): Promise<string | null>;
  /** What the channel would be built from next, or null when this Grove has it. */
  published(): Promise<PublishedBuild | null>;
}

/** An update as the header shows it: the label, and what to do about it. */
export interface UpdateNotice {
  label: string;
  detail: string;
}

export class UpdateCheck {
  private installedCommit: string | null = null;
  private publishedBuild: PublishedBuild | null = null;
  private changes: ChangeSignal = createChangeSignal();

  constructor(private host: UpdateHost) {}

  /** Checks now and from then on. Returns the function that stops it. */
  start(): () => void {
    void this.checkInstalled();
    void this.checkPublished();
    const installedTimer = setInterval(() => void this.checkInstalled(), INSTALLED_CHECK_MS);
    const publishedTimer = setInterval(() => void this.checkPublished(), PUBLISHED_CHECK_MS);
    return () => {
      clearInterval(installedTimer);
      clearInterval(publishedTimer);
    };
  }

  /** Asks what is installed. A host that cannot say leaves what was known. */
  async checkInstalled(): Promise<void> {
    try {
      this.installedCommit = await this.host.installed();
    } catch {
      return;
    }
    this.changes.notify();
  }

  /** Asks what is published. Without a network, what was known stays. */
  async checkPublished(): Promise<void> {
    try {
      this.publishedBuild = await this.host.published();
    } catch {
      return;
    }
    this.changes.notify();
  }

  /** The update to show, or null when this Grove is the newest. An installed one comes first, as it only takes a restart. Reactive. */
  notice(): UpdateNotice | null {
    this.changes.track();
    if (this.installedCommit !== null) {
      return { label: "Restart to update", detail: `Grove ${this.installedCommit.slice(0, 7)} is installed and starts next time` };
    }
    if (this.publishedBuild === null) {
      return null;
    }
    if (this.publishedBuild.name === "main") {
      return { label: "Update available", detail: `main is at ${this.publishedBuild.commit.slice(0, 7)} on GitHub. Pull it to build the nightly` };
    }
    return { label: `${this.publishedBuild.name} available`, detail: "Run task install:stable to install it" };
  }
}
