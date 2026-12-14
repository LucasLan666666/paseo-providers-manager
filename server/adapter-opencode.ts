import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  anthropicBaseV1,
  assertModels,
  assertProtocol,
  modelChoices,
  openAiBase,
  requireLimits,
  writePrivateJson,
  writePrivateFile,
  type AdapterConnection,
  type AdapterModel,
  type BuiltProvider,
  type ProviderModelChoice,
} from "./adapter-common";

const PROVIDER = "ppm";
/** Paseo's id for "omit the variant and let OpenCode decide". */
const DEFAULT_VARIANT = "default";
const PROBE_KEY = "ppm-probe";

/**
 * The reasoning variants OpenCode derives for each gateway model. They depend
 * on the SDK package and the model id (e.g. none…xhigh for gpt-5.x, none for
 * glm-4.5), and Paseo drops a variant OpenCode does not know, so they are read
 * from `opencode models ppm --verbose` with the generated config (and a
 * placeholder key: listing models never calls the gateway) rather than guessed.
 * `complete` is false when OpenCode is missing, fails, a record is unreadable
 * or a reasoning model is not listed.
 */
async function opencodeVariants(
  config: unknown,
  wanted: readonly string[],
): Promise<{ variants: Map<string, string[]>; complete: boolean }> {
  const variants = new Map<string, string[]>();
  // Tests must not depend on a locally installed OpenCode unless they provide a fake one.
  if (process.env.PPM_DISABLE_AGENT_PROBES) return { variants, complete: false };
  let stdout: string;
  let cwd: string | undefined;
  try {
    // An empty directory: no project config, and not the one holding the real key file.
    cwd = await mkdtemp(join(tmpdir(), "ppm-opencode-probe-"));
    const dir = cwd;
    stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        "opencode",
        ["models", PROVIDER, "--verbose"],
        {
          cwd: dir,
          env: { ...process.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) },
          timeout: 30_000,
          maxBuffer: 32 * 1024 * 1024,
        },
        (error, out) => (error ? reject(error) : resolve(out)),
      );
    });
  } catch {
    return { variants, complete: false };
  } finally {
    // An optional probe must never fail the deployment, not even its cleanup.
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
  // Each model prints as a "ppm/<id>" line followed by its pretty JSON; anything
  // before the first header (warnings, notices) is ignored, and one unreadable
  // record does not discard the others.
  let complete = true;
  const records: string[][] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith(`${PROVIDER}/`)) records.push([]);
    else records.at(-1)?.push(line);
  }
  for (const record of records) {
    const text = record.join("\n");
    try {
      const info = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
        id?: unknown;
        variants?: unknown;
      };
      if (typeof info.id !== "string") throw new Error("no id");
      const entries = info.variants;
      const plain = typeof entries === "object" && entries !== null && !Array.isArray(entries);
      if (entries !== undefined && !plain) throw new Error("bad variants");
      variants.set(info.id, plain ? Object.keys(entries) : []);
    } catch {
      complete = false;
    }
  }
  // A model OpenCode did not list is unknown, not "no variants": retry later.
  return { variants, complete: complete && wanted.every((id) => variants.has(id)) };
}

function withVariants(models: readonly AdapterModel[], variants: Map<string, string[]>): ProviderModelChoice[] {
  return modelChoices("opencode", models).map((choice, index) => {
    const model = models[index];
    if (model.chat === false || !model.caps?.reasoning) return choice;
    const ids = (variants.get(model.id) ?? []).filter((id) => id !== DEFAULT_VARIANT);
    if (!ids.length) return choice;
    return {
      ...choice,
      thinkingOptions: [
        { id: DEFAULT_VARIANT, label: "Default", isDefault: true },
        ...ids.map((id) => ({ id, label: id })),
      ],
    };
  });
}

function packageFor(protocol: AdapterConnection["protocol"]): string {
  if (protocol === "chat") return "@ai-sdk/openai-compatible";
  if (protocol === "responses") return "@ai-sdk/openai";
  return "@ai-sdk/anthropic";
}

/** The session-open hook passes this private config to a dedicated helper. */
export async function opencodeProvider(
  connection: AdapterConnection,
  models: readonly AdapterModel[],
  dir: string,
): Promise<BuiltProvider> {
  assertProtocol("OpenCode", connection.protocol, ["chat", "responses", "anthropic"]);
  assertModels(models);
  const limited = requireLimits("OpenCode", models);
  const baseURL =
    connection.protocol === "anthropic"
      ? anthropicBaseV1(connection.url)
      : openAiBase(connection.url);
  const keyPath = join(dir, "gateway.key");
  await writePrivateFile(keyPath, connection.key || "ppm-no-key");
  const config = {
    $schema: "https://opencode.ai/config.json",
    model: `${PROVIDER}/${models[0].id}`,
    provider: {
      [PROVIDER]: {
        npm: packageFor(connection.protocol),
        name: connection.name || "PPM gateway",
        options: {
          baseURL,
          apiKey: `{file:${keyPath}}`,
        },
        models: Object.fromEntries(
          limited.map((model) => [
            model.id,
            {
              name: model.label.trim() || model.id,
              limit: { context: model.context, output: model.output },
              tool_call: model.caps?.tools ?? true,
              temperature: true,
              reasoning: model.caps?.reasoning ?? false,
              attachment: model.caps?.image ?? false,
            },
          ]),
        ),
      },
    },
  };
  const path = join(dir, "opencode.json");
  await writePrivateJson(path, config);
  const wanted = models.filter((model) => model.chat !== false && model.caps?.reasoning).map((model) => model.id);
  const probe = wanted.length
    ? await opencodeVariants({
        ...config,
        provider: { [PROVIDER]: { ...config.provider[PROVIDER], options: { baseURL, apiKey: PROBE_KEY } } },
      }, wanted)
    : { variants: new Map<string, string[]>(), complete: true };
  return {
    extends: "opencode",
    env: {
      PPM_OPENCODE_CONFIG: path,
      // Clear inline settings from older generations on Paseo's env deep merge.
      OPENCODE_CONFIG_CONTENT: "",
      PPM_GATEWAY_KEY: "",
    },
    models: withVariants(models, probe.variants),
    // Retry on the next action when OpenCode could not be asked.
    ...(probe.complete ? {} : { incomplete: true }),
  };
}
