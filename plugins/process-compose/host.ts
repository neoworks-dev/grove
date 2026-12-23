// process-compose through the Rust host, as `src/process_compose.rs` describes it, and the files
// of a worktree. Kept apart from the service so the service runs under `bun test` without the host.

import { files, invoke, listen } from "@neoworks/svelte-gpui";
import type { Address } from "./client";

/** A running server: where it listens, and whether it is on the socket Grove gives the worktree. */
export interface Server {
  address: Address;
  owned: boolean;
}

/** What the service asks of the system. */
export interface ProcessComposeHost {
  find(directory: string): Promise<{ installed: boolean; server: Server | null }>;
  /** What is wrong with the compose files, or null. */
  validate(directory: string, composeFiles: string[]): Promise<string | null>;
  start(directory: string, composeFiles: string[]): Promise<Server>;
  request(address: Address, method: string, path: string): Promise<{ status: number; body: string }>;
  /** Opens a websocket; resolves to the call that closes it. */
  subscribe(address: Address, path: string, onMessages: (messages: string[], closed: boolean) => void): Promise<() => void>;
  /** The names of the files directly in a directory. */
  listFiles(directory: string): Promise<string[]>;
  readFile(path: string): Promise<string>;
}

interface StreamEvent {
  stream: string;
  messages: string[];
  closed: boolean;
}

/** The handlers of the open streams, by id. */
const handlers = new Map<string, (messages: string[], closed: boolean) => void>();

/** How many streams this window has opened, which numbers them. */
let streamCount = 0;

/** Stops listening for stream events, once no stream is open. */
let stopListening: (() => void) | null = null;

/** Hands a stream's events to its handler. */
function dispatch(event: StreamEvent): void {
  handlers.get(event.stream)?.(event.messages, event.closed);
}

/** Forgets a stream's handler, and stops listening with the last one. */
function release(stream: string): void {
  handlers.delete(stream);
  if (handlers.size === 0 && stopListening !== null) {
    stopListening();
    stopListening = null;
  }
}

export function gpuiProcessComposeHost(): ProcessComposeHost {
  return {
    find: (directory) => invoke("pc_find", { directory }),
    async validate(directory, composeFiles) {
      const answer = await invoke<{ error: string | null }>("pc_validate", { directory, files: composeFiles });
      return answer.error;
    },
    start: (directory, composeFiles) => invoke("pc_start", { directory, files: composeFiles }),
    request: (address, method, path) => invoke("pc_request", { address, method, path }),
    async subscribe(address, path, onMessages) {
      streamCount += 1;
      // The window's own number keeps a reloaded UI from reusing an id of the one before it.
      const stream = `${Date.now().toString(36)}-${streamCount}`;
      handlers.set(stream, onMessages);
      if (stopListening === null) {
        stopListening = listen<StreamEvent>("pc:stream", dispatch);
      }
      try {
        await invoke("pc_subscribe", { stream, address, path });
      } catch (error) {
        release(stream);
        throw error;
      }
      return () => {
        release(stream);
        void invoke("pc_unsubscribe", { stream });
      };
    },
    async listFiles(directory) {
      const entries = await files.list(directory);
      return entries.filter((entry) => entry.kind !== "directory").map((entry) => entry.name);
    },
    readFile: (path) => files.readText(path),
  };
}
