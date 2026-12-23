// The Docker Engine as the service sees it: the host's commands and events behind an interface,
// and a client that reads JSON answers and turns refusals into `DockerError`s.

import type { ComposeFile, Engine } from "./model";

/** Why the engine cannot be asked, or why it refused. */
export type FailureKind = "missing" | "stopped" | "permission" | "unsupported" | "failed";

export interface Failure {
  kind: FailureKind;
  message: string;
}

export interface Answer {
  status: number;
  body: string;
  error: Failure | null;
}

export interface Status extends Engine {
  error: Failure | null;
}

/** What the host pushes. */
export type DockerEvent =
  | { type: "event"; kind: string; action: string; id: string; name: string }
  | { type: "connection"; connected: boolean; error: Failure | null }
  | { type: "lines"; stream: string; lines: ["out" | "error", string][] }
  | { type: "end"; stream: string; message: string | null };

/** What the service asks of the Rust host, as `src/docker/mod.rs` describes. */
export interface DockerHost {
  status(): Promise<Status>;
  request(method: "GET" | "POST" | "DELETE", path: string): Promise<Answer>;
  watch(watch: boolean): Promise<void>;
  follow(stream: string, path: string, multiplexed: boolean): Promise<void>;
  unfollow(stream: string): Promise<void>;
  composeFiles(root: string): Promise<ComposeFile[]>;
  /** Hears events, lines and ends; returns the function that stops. */
  onEvent(handler: (event: DockerEvent) => void): () => void;
}

export class DockerError extends Error {
  constructor(
    message: string,
    public kind: FailureKind,
    public status: number,
  ) {
    super(message);
  }
}

export class DockerClient {
  constructor(readonly host: DockerHost) {}

  /** The JSON a read answers with. */
  async get<T>(path: string): Promise<T> {
    const answer = await this.send("GET", path);
    return JSON.parse(answer.body) as T;
  }

  /** Starts, stops or restarts; doing what is already so is not a failure. */
  async post(path: string): Promise<void> {
    await this.send("POST", path);
  }

  /** Removes one thing. */
  async remove(path: string): Promise<void> {
    await this.send("DELETE", path);
  }

  private async send(method: "GET" | "POST" | "DELETE", path: string): Promise<Answer> {
    const answer = await this.host.request(method, path);
    if (answer.error !== null) {
      throw new DockerError(answer.error.message, answer.error.kind, 0);
    }
    if (answer.status >= 400) {
      throw new DockerError(refusal(answer), "failed", answer.status);
    }
    return answer;
  }
}

/** The daemon's own sentence for a refusal. */
function refusal(answer: Answer): string {
  try {
    const message = (JSON.parse(answer.body) as { message?: string }).message;
    if (message !== undefined) {
      return message;
    }
  } catch {
    // Not JSON: the status has to do.
  }
  return `The Docker daemon answered ${answer.status}`;
}
