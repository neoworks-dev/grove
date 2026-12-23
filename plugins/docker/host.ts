// The Docker commands of the Rust host, reached through svelte-gpui's `invoke` and `listen`. Kept
// apart from the client so the service runs under `bun test` without the host.

import { invoke, listen } from "@neoworks/svelte-gpui";
import type { Answer, DockerEvent, DockerHost, Failure, Status } from "./client";
import type { ComposeFile } from "./model";

/** The host's Docker commands. */
export function gpuiDockerHost(): DockerHost {
  return {
    status: () => invoke<Status>("docker_status", {}),
    request: (method, path) => invoke<Answer>("docker_request", { method, path }),
    watch: async (watch) => {
      await invoke("docker_watch", { watch });
    },
    follow: async (stream, path, multiplexed) => {
      await invoke("docker_follow", { stream, path, multiplexed });
    },
    unfollow: async (stream) => {
      await invoke("docker_unfollow", { stream });
    },
    composeFiles: (root) => invoke<ComposeFile[]>("docker_compose_files", { root }),
    onEvent: listenToDocker,
  };
}

/** Passes the host's `docker:*` events on as `DockerEvent`s, and returns the function that stops. */
function listenToDocker(handler: (event: DockerEvent) => void): () => void {
  const stops = [
    listen<{ type: string; action: string; id: string; name: string }>("docker:event", (event) =>
      handler({ type: "event", kind: event.type, action: event.action, id: event.id, name: event.name }),
    ),
    listen<{ connected: boolean; error: Failure | null }>("docker:connection", (event) =>
      handler({ type: "connection", connected: event.connected, error: event.error }),
    ),
    listen<{ stream: string; lines: ["out" | "error", string][] }>("docker:lines", (event) =>
      handler({ type: "lines", stream: event.stream, lines: event.lines }),
    ),
    listen<{ stream: string; message: string | null }>("docker:end", (event) =>
      handler({ type: "end", stream: event.stream, message: event.message }),
    ),
  ];
  return () => {
    for (const stop of stops) {
      stop();
    }
  };
}
