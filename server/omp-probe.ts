import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

/** One gateway model as OMP reports it in get_available_models. */
export interface OmpModelInfo {
  reasoning: boolean;
  efforts?: string[];
  defaultLevel?: string;
}

/** OMP's own limits (modes/rpc/rpc-frame.ts): one JSONL frame, one v2 reassembled frame. */
const MAX_LINE_BYTES = 1024 * 1024;
const MAX_REASSEMBLED_BYTES = 64 * 1024 * 1024;
/** OMP's chunk payload size and the most chunks a 64 MiB frame needs. */
const MAX_CHUNK_BYTES = 256 * 1024;
const MAX_CHUNKS = MAX_REASSEMBLED_BYTES / MAX_CHUNK_BYTES;
const TIMEOUT_MS = 30_000;
/** After the answer, OMP gets this long to dispose on stdin EOF before it is killed. */
const EXIT_GRACE_MS = 3_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Ask OMP for the models of `provider` as registered by `extension`, the way
 * Paseo's own OMP catalog does: wait for `ready`, negotiate RPC protocol v2
 * (chunked frames, so a large model list from the user's other providers still
 * fits) when offered, then send get_available_models. `--no-skills`/`--no-title`
 * stop the startup model calls Paseo's catalog also avoids, and a `--config`
 * overlay (which wins over the user's settings) turns off MCP eval namespaces,
 * whose hint compression would otherwise call the user's smol model;
 * `--no-extensions` loads only the given extension. Resolves undefined on any
 * failure; never rejects.
 */
export async function probeOmpModels(
  extension: string,
  provider: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<Map<string, OmpModelInfo> | undefined> {
  const overlay = join(options.cwd, "ppm-probe.yml");
  try {
    await writeFile(overlay, PROBE_OVERLAY, { mode: 0o600 });
  } catch {
    return undefined;
  }
  return run(extension, provider, overlay, options);
}

/** Settings that would make OMP start model calls of its own during a probe. */
const PROBE_OVERLAY = "mcp:\n  evalNamespaces: false\n";

function run(
  extension: string,
  provider: string,
  overlay: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<Map<string, OmpModelInfo> | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    let chunks: { id: string; count: number; byteLength: number; received: number; parts: Buffer[] } | undefined;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        "omp",
        [
          "-e", extension, "--mode", "rpc", "--no-session", "--no-skills", "--no-title", "--no-extensions",
          "--config", overlay,
        ],
        { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "ignore"] },
      );
    } catch {
      // spawn can throw synchronously (e.g. E2BIG).
      return resolve(undefined);
    }
    const stdin = child.stdin!;
    const stdout = child.stdout!;
    const send = (command: Record<string, unknown>) => stdin.write(`${JSON.stringify(command)}\n`);
    const finish = (value: Map<string, OmpModelInfo> | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Stop parsing, but keep draining so OMP never blocks on a full pipe.
      stdout.removeAllListeners("data");
      stdout.resume();
      // EOF lets OMP dispose its session; one that does not exit in time is killed.
      stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        const kill = setTimeout(() => child.kill("SIGKILL"), EXIT_GRACE_MS);
        kill.unref();
        child.once("exit", () => clearTimeout(kill));
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), options.timeoutMs ?? TIMEOUT_MS);
    child.on("error", () => finish(undefined));
    // "close" (not "exit") fires after stdout is drained, so a final answer is never lost.
    child.on("close", () => finish(undefined));
    stdin.on("error", () => finish(undefined));
    stdout.on("error", () => finish(undefined));

    const models = (data: unknown) => {
      if (!isRecord(data) || !Array.isArray(data.models)) return undefined;
      const result = new Map<string, OmpModelInfo>();
      for (const model of data.models) {
        if (!isRecord(model) || model.provider !== provider || typeof model.id !== "string") continue;
        // Metadata that is present but malformed leaves the model unconfirmed
        // (left out), unlike metadata an older OMP does not report at all.
        if (model.thinking !== undefined && !isRecord(model.thinking)) continue;
        const thinking = model.thinking ?? {};
        const raw = thinking.efforts;
        if (raw !== undefined && !(Array.isArray(raw) && raw.every((id) => typeof id === "string"))) continue;
        const efforts = raw as string[] | undefined;
        result.set(model.id, {
          reasoning: model.reasoning === true,
          ...(efforts ? { efforts } : {}),
          ...(typeof thinking.defaultLevel === "string" ? { defaultLevel: thinking.defaultLevel } : {}),
        });
      }
      return result;
    };

    const handle = (message: unknown) => {
      if (!isRecord(message)) return;
      if (message.type === "rpc_chunk") return handleChunk(message);
      if (message.type === "ready") {
        const versions = message.supportedProtocolVersions;
        if (Array.isArray(versions) && versions.includes(2))
          send({ id: "ppm-protocol", type: "negotiate_protocol", protocolVersion: 2 });
        else send({ id: "ppm-models", type: "get_available_models" });
        return;
      }
      if (message.type !== "response") return;
      if (message.id === "ppm-protocol") {
        if (message.success !== true) return finish(undefined);
        send({ id: "ppm-models", type: "get_available_models" });
      } else if (message.id === "ppm-models") {
        finish(message.success === true ? models(message.data) : undefined);
      }
    };

    const handleChunk = (frame: Record<string, unknown>) => {
      const { chunkId, index, count, byteLength, data } = frame;
      if (
        typeof chunkId !== "string" ||
        typeof index !== "number" ||
        typeof count !== "number" ||
        typeof byteLength !== "number" ||
        typeof data !== "string" ||
        !Number.isSafeInteger(count) ||
        count < 1 ||
        count > MAX_CHUNKS ||
        !Number.isSafeInteger(byteLength) ||
        byteLength > MAX_REASSEMBLED_BYTES
      )
        return finish(undefined);
      if (index === 0) chunks = { id: chunkId, count, byteLength, received: 0, parts: [] };
      if (
        !chunks ||
        chunks.id !== chunkId ||
        chunks.parts.length !== index ||
        chunks.count !== count ||
        chunks.byteLength !== byteLength
      )
        return finish(undefined);
      const part = Buffer.from(data, "base64");
      chunks.received += part.length;
      if (part.length > MAX_CHUNK_BYTES || chunks.received > chunks.byteLength) return finish(undefined);
      chunks.parts.push(part);
      if (chunks.parts.length < count) return;
      const bytes = Buffer.concat(chunks.parts);
      const expected = chunks.byteLength;
      chunks = undefined;
      if (bytes.length !== expected) return finish(undefined);
      handle(JSON.parse(bytes.toString("utf8")));
    };

    stdout.setEncoding("utf8");
    stdout.on("data", (data: string) => {
      try {
        buffer += data;
        let newline: number;
        while (!settled && (newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let message: unknown;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          handle(message);
        }
        if (Buffer.byteLength(buffer) > MAX_LINE_BYTES) finish(undefined);
      } catch {
        finish(undefined);
      }
    });
  });
}
