// The calls of process-compose's HTTP API the pane makes (`src/api/routes.go` in its source),
// over whatever sends them.

import type { ApiGraphNode, ApiProcessState } from "./model";

/** Where a server's API listens. */
export type Address = { socket: string } | { port: number };

/** Sends one request to a server. */
export type Requester = (address: Address, method: string, path: string) => Promise<{ status: number; body: string }>;

/** What the API says about how a process is configured. */
export interface ApiProcessInfo {
  command?: string;
  entrypoint?: string[];
  workingDir?: string;
  description?: string;
  environment?: string[];
  envFile?: string;
  replicas?: number;
}

/** The path of the websocket that sends every change of a process's state. */
export const STATES_PATH = "/process/states/ws";

/** The most lines a log stream sends first; the server drops lines past what it can buffer. */
export const STREAM_BACKLOG = 200;

/** The path of the websocket that sends a process's output as it comes. */
export function logStreamPath(name: string): string {
  return `/process/logs/ws?name=${encodeURIComponent(name)}&offset=${STREAM_BACKLOG}&follow=true`;
}

export class ProcessComposeClient {
  constructor(private request: Requester) {}

  /** The state of every process. */
  async processes(address: Address): Promise<ApiProcessState[]> {
    const answer = await this.call<{ data: ApiProcessState[] }>(address, "GET", "/processes");
    return answer.data;
  }

  /** The dependency graph's nodes. */
  async graph(address: Address): Promise<Record<string, ApiGraphNode>> {
    const answer = await this.call<{ nodes?: Record<string, ApiGraphNode> }>(address, "GET", "/graph");
    if (answer.nodes === undefined) {
      return {};
    }
    return answer.nodes;
  }

  /** The compose files the server loaded. */
  async fileNames(address: Address): Promise<string[]> {
    const answer = await this.call<{ fileNames?: string[] }>(address, "GET", "/project/state");
    if (answer.fileNames === undefined) {
      return [];
    }
    return answer.fileNames;
  }

  /** How a process is configured. */
  async info(address: Address, name: string): Promise<ApiProcessInfo> {
    return this.call<ApiProcessInfo>(address, "GET", `/process/info/${encodeURIComponent(name)}`);
  }

  /** The last lines a process wrote, oldest first. */
  async logs(address: Address, name: string, limit: number): Promise<string[]> {
    const answer = await this.call<{ logs: string[] | null }>(address, "GET", `/process/logs/${encodeURIComponent(name)}/0/${limit}`);
    if (answer.logs === null) {
      return [];
    }
    return answer.logs;
  }

  /** Empties the output the server keeps for a process. */
  async truncateLogs(address: Address, name: string): Promise<void> {
    await this.call(address, "DELETE", `/process/logs/${encodeURIComponent(name)}`);
  }

  async startProcess(address: Address, name: string): Promise<void> {
    await this.call(address, "POST", `/process/start/${encodeURIComponent(name)}`);
  }

  async stopProcess(address: Address, name: string): Promise<void> {
    await this.call(address, "PATCH", `/process/stop/${encodeURIComponent(name)}`);
  }

  async restartProcess(address: Address, name: string): Promise<void> {
    await this.call(address, "POST", `/process/restart/${encodeURIComponent(name)}`);
  }

  async scaleProcess(address: Address, name: string, count: number): Promise<void> {
    await this.call(address, "PATCH", `/process/scale/${encodeURIComponent(name)}/${count}`);
  }

  /** Reads the compose files again, restarting what changed. */
  async reload(address: Address): Promise<void> {
    await this.call(address, "POST", "/project/configuration");
  }

  /** Stops every process and ends the server. */
  async stopProject(address: Address): Promise<void> {
    await this.call(address, "POST", "/project/stop");
  }

  /** Sends a request and reads its JSON, throwing what the server says when it refuses. */
  private async call<Answer = unknown>(address: Address, method: string, path: string): Promise<Answer> {
    const answer = await this.request(address, method, path);
    let body: unknown = null;
    if (answer.body.trim() !== "") {
      body = JSON.parse(answer.body);
    }
    if (answer.status >= 200 && answer.status < 300) {
      return body as Answer;
    }
    if (answer.status === 401) {
      throw new Error("The server asks for an API token. Start Grove with PC_API_TOKEN set.");
    }
    const error = (body as { error?: string } | null)?.error;
    if (error !== undefined) {
      throw new Error(error);
    }
    throw new Error(`The server answered ${answer.status}`);
  }
}
