// The GitHub CLI runs of the Rust host, reached through svelte-gpui's `invoke`, and the files a
// request body is kept in. Kept apart from the client so the client runs under `bun test` without
// the host.

import { files, invoke } from "@neoworks/svelte-gpui";
import type { GhAnswer, GhPayloads, GhRunner } from "./client";

/** Asks the host to run `gh`, as `src/gh.rs` describes. */
export const runOnHost: GhRunner = (request) => invoke<GhAnswer>("gh_run", request);

/** How many payload files this window has made, so two reviews sent together do not share a file. */
let payloadCount = 0;

/** Keeps a request body in the temporary directory for the length of one `gh` call. */
export const payloadsOnHost: GhPayloads = {
  async write(text) {
    const paths = await files.paths();
    payloadCount += 1;
    const directory = `${paths.temp}/grove-github`;
    await files.mkdir(directory, { recursive: true });
    const path = `${directory}/payload-${Date.now().toString(36)}-${payloadCount}.json`;
    await files.writeText(path, text);
    return path;
  },

  async remove(path) {
    await files.remove(path);
  },
};

/** Opens an address in the system's browser through the host, as the chat's links do. */
export function openUrlOnHost(url: string): void {
  void invoke("open_url", { url });
}
