import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProvider } from "../server/adapters";
import { probeOmpModels } from "../server/omp-probe";
import { codexCatalog } from "../server/adapter-codex";
import type { CodexModelInfo } from "../server/codex-catalog";
import {
  anthropicBase,
  antigravityPickerId,
  assertModels,
  endpoint,
  geminiBase,
  modelChoices,
  openAiBase,
  pickerModelId,
  requireLimits,
  type AdapterConnection,
} from "../server/adapter-common";

// Tests must not run a locally installed OpenCode/OMP unless they provide a fake one.
const probesSetting = process.env.PPM_DISABLE_AGENT_PROBES;
before(() => {
  process.env.PPM_DISABLE_AGENT_PROBES = "1";
});
after(() => restoreEnv("PPM_DISABLE_AGENT_PROBES", probesSetting));

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/**
 * Run `body` with a fake agent CLI first on PATH and probing enabled. The script
 * gets the arguments in $@ and its environment; POSIX shells only.
 */
async function withFakeCli<T>(name: string, script: string, body: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), `ppm-fake-${name}-`));
  const saved = { path: process.env.PATH, probes: process.env.PPM_DISABLE_AGENT_PROBES };
  try {
    await mkdir(join(root, "bin"));
    await writeFile(join(root, "bin", name), `#!/bin/sh\n${script}\n`);
    await chmod(join(root, "bin", name), 0o755);
    process.env.PATH = `${join(root, "bin")}:${saved.path ?? ""}`;
    delete process.env.PPM_DISABLE_AGENT_PROBES;
    return await body(root);
  } finally {
    restoreEnv("PATH", saved.path);
    restoreEnv("PPM_DISABLE_AGENT_PROBES", saved.probes);
    await rm(root, { recursive: true, force: true });
  }
}

const reasoningCaps = { reasoning: true, image: false, tools: true };

const models = [
  { id: "model-a", label: "Model A", context: 64000, output: 4096 },
];

/** The value of one `codex -c key=value` override in a generated command. */
function codexConfig(command: readonly string[] | undefined, key: string): string | undefined {
  const arg = command?.find((item, index) => command[index - 1] === "-c" && item.startsWith(`${key}=`));
  return arg?.slice(key.length + 1);
}
const connection = (protocol: AdapterConnection["protocol"]): AdapterConnection => ({
  id: "connection",
  name: "Fixture",
  url: "https://gateway.test/v1",
  protocol,
  key: "test-key",
});

test("normalizes native gateway bases without inventing a version", () => {
  assert.equal(endpoint("https://gateway.test/v1/"), "https://gateway.test/v1");
  assert.equal(anthropicBase("https://gateway.test/v1"), "https://gateway.test");
  assert.equal(anthropicBase("https://gateway.test/api/v1"), "https://gateway.test/api");
  assert.equal(geminiBase("https://gateway.test/v1beta"), "https://gateway.test");
  assert.equal(geminiBase("https://gateway.test/api/v1beta"), "https://gateway.test/api");
  assert.throws(() => endpoint("ftp://gateway.test"), /HTTP/);
  assert.throws(() => endpoint("https://user:pass@gateway.test"), /用户名|密码/);
  assert.throws(() => endpoint("https://gateway.test/v1?key=secret"), /查询参数/);
});

test("OpenAI bases are used exactly as entered", async () => {
  assert.equal(openAiBase("https://gateway.test"), "https://gateway.test");
  assert.equal(openAiBase("https://gateway.test/v1/"), "https://gateway.test/v1");
  const root = await mkdtemp(join(tmpdir(), "ppm-adapters-"));
  try {
    const codex = await buildProvider(
      "codex",
      { ...connection("responses"), url: "https://gateway.test" },
      models,
      join(root, "codex"),
    );
    assert.equal(codexConfig(codex.command, "model_providers.ppm.base_url"), '"https://gateway.test"');
    await assert.rejects(
      buildProvider("codex", connection("chat"), models, join(root, "codex-chat")),
      /OpenAI Chat Completions 协议；可用协议：OpenAI Responses/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("maps Antigravity gateway ids onto the agy ACP built-ins", () => {
  assert.equal(antigravityPickerId("gemini-4-argon"), "gemini-4-argon-high");
  assert.equal(antigravityPickerId("models/gemini-4-neon"), "gemini-4-neon-high");
  assert.equal(antigravityPickerId("gemini-4-argon-medium"), "gemini-4-argon-medium");
  assert.equal(antigravityPickerId("gemini-3.1-pro-medium"), undefined);
  assert.equal(antigravityPickerId("gemini-2.5-flash"), undefined);
  assert.equal(pickerModelId("pi", "model-a"), "ppm/model-a");
  assert.equal(pickerModelId("opencode", "model-a"), "ppm/model-a");
  assert.equal(pickerModelId("copilot", "model-a"), "ppm/model-a");
  assert.equal(pickerModelId("omp", "model-a"), "ppm/model-a");
  assert.equal(pickerModelId("claude", "model-a"), "model-a");
});

test("rejects duplicate picker ids and missing required limits", () => {
  assert.throws(
    () =>
      modelChoices("antigravity", [
        { id: "gemini-4-argon", label: "A" },
        { id: "gemini-4-argon-high", label: "B" },
      ]),
    /重复/,
  );
  assert.throws(
    () => requireLimits("Pi", [{ id: "x", label: "X", context: 1000 }]),
    /最大输出/,
  );
  assert.throws(() => assertModels([{ id: "bad\nid", label: "Bad" }]), /控制字符/);
});

test("writes native configs and per-model limits", async () => {
  const root = await mkdtemp(join(tmpdir(), "ppm-adapters-"));
  try {
    const claude = await buildProvider(
      "claude",
      { ...connection("anthropic"), url: "https://gateway.test/v1" },
      models,
      join(root, "claude"),
    );
    assert.equal(claude.extends, "claude");
    assert.equal(claude.env.ANTHROPIC_BASE_URL, "https://gateway.test");
    assert.equal(claude.env.ANTHROPIC_AUTH_TOKEN, "test-key");
    assert.deepEqual(claude.models.map((m) => m.id), ["model-a"]);

    const codex = await buildProvider(
      "codex",
      connection("responses"),
      models,
      join(root, "codex"),
    );
    assert.equal(codex.extends, "codex");
    // The gateway travels as `codex -c` overrides; the real ~/.codex stays in use.
    assert.equal(codex.command?.[0], "codex");
    assert.equal("CODEX_HOME" in codex.env, false);
    assert.equal(codexConfig(codex.command, "model_provider"), '"ppm"');
    assert.equal(codexConfig(codex.command, "model_providers.ppm.wire_api"), '"responses"');
    assert.equal(codexConfig(codex.command, "model_providers.ppm.base_url"), '"https://gateway.test/v1"');
    assert.equal(codexConfig(codex.command, "model_providers.ppm.env_key"), '"PPM_GATEWAY_KEY"');
    assert.ok(!codex.command?.join(" ").includes("test-key"), "the key stays in the environment");

    const copilot = await buildProvider(
      "copilot",
      connection("chat"),
      models,
      join(root, "copilot"),
    );
    assert.equal(copilot.extends, "copilot");
    const registry = JSON.parse(
      await readFile(join(copilot.env.COPILOT_HOME, "providers.json"), "utf8"),
    );
    assert.deepEqual(registry.providers[0], {
      name: "ppm",
      type: "openai",
      baseUrl: "https://gateway.test/v1",
      wireApi: "completions",
      bearerToken: "test-key",
    });
    assert.equal(registry.models[0].maxContextWindowTokens, 64000);
    assert.equal(registry.models[0].maxOutputTokens, 4096);
    assert.equal(registry.models[0].maxPromptTokens, 59904);

    const opencode = await buildProvider(
      "opencode",
      connection("chat"),
      models,
      join(root, "opencode"),
    );
    const opencodeConfig = JSON.parse(await readFile(opencode.env.PPM_OPENCODE_CONFIG, "utf8"));
    for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "OPENCODE_CONFIG_DIR"])
      assert.equal(name in opencode.env, false, `${name} is left to the user's real setup`);
    assert.ok(!JSON.stringify(opencode.env).includes("test-key"));
    const keyPath = join(root, "opencode", "gateway.key");
    assert.equal(opencodeConfig.provider.ppm.options.apiKey, `{file:${keyPath}}`);
    assert.equal(await readFile(keyPath, "utf8"), "test-key");
    assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
    assert.ok(!JSON.stringify(opencodeConfig).includes("test-key"));
    assert.equal(opencodeConfig.model, "ppm/model-a");
    assert.deepEqual(opencodeConfig.provider.ppm.models["model-a"].limit, {
      context: 64000,
      output: 4096,
    });

    // Pi and OMP load the gateway from a generated extension; their agent dirs stay real.
    for (const agent of ["pi", "omp"] as const) {
      const built = await buildProvider(agent, connection("chat"), models, join(root, agent));
      assert.equal(built.command?.[0], agent);
      assert.equal(built.command?.[1], "-e");
      const source = await readFile(built.command![2], "utf8");
      assert.match(source, /pi\.registerProvider\("ppm"/);
      assert.match(source, /"contextWindow": 64000/);
      assert.match(source, /"maxTokens": 4096/);
      assert.match(source, /process\.env\.PPM_GATEWAY_KEY/);
      assert.ok(!source.includes("test-key"), "the extension file holds no key");
      assert.equal(built.env.PPM_GATEWAY_KEY, "test-key");
      assert.equal("PI_CODING_AGENT_DIR" in built.env, false);
      assert.equal("XDG_DATA_HOME" in built.env, false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Pi publishes its thinking levels for reasoning chat models only", async () => {
  const root = await mkdtemp(join(tmpdir(), "ppm-adapters-pi-thinking-"));
  const list = [
    { ...models[0], caps: reasoningCaps },
    { id: "model-b", label: "Model B", context: 64000, output: 4096, caps: { ...reasoningCaps, reasoning: false } },
    { id: "embed", label: "Embed", context: 64000, output: 4096, chat: false, caps: reasoningCaps },
  ];
  try {
    const pi = await buildProvider("pi", connection("chat"), list, join(root, "pi"));
    assert.deepEqual(pi.models[0].thinkingOptions?.map((option) => option.id), ["off", "minimal", "low", "medium", "high"]);
    assert.equal(pi.models[0].thinkingOptions?.find((option) => option.isDefault)?.id, "medium");
    assert.equal(pi.models[1].thinkingOptions, undefined);
    assert.equal(pi.models[2].thinkingOptions, undefined);
    assert.equal(pi.incomplete, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * A fake `omp --mode rpc`: announces ready (with protocol v2 unless FAKE_OMP=v1),
 * answers negotiate_protocol and get_available_models, logs argv, the key it saw
 * and each request, and exits on stdin EOF like OMP. Like OMP, a response over
 * 1 MiB is sent as 256 KiB rpc_chunk frames under v2. FAKE_OMP=noise sends junk
 * first, big pads the list with 1.5 MiB of other providers' models, overflow
 * sends a chunk set larger than it declares, error answers success:false, exit
 * quits right after answering, hang never answers.
 */
const ompScript = (models: unknown) => `exec node -e '
const fs = require("fs");
const mode = process.env.FAKE_OMP || "v2";
const log = (line) => fs.appendFileSync("seen.log", line + "\\n");
log("argv " + process.argv.slice(1).join(" "));
log("key " + process.env.PPM_GATEWAY_KEY);
const out = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let v2 = false;
if (mode === "noise") { process.stdout.write("null\\n[]\\nnot json\\n"); out({ type: "extension_ui_request", id: "ppm-models" }); }
if (mode !== "hang") out({ type: "ready", protocolVersion: 1, supportedProtocolVersions: mode === "v1" ? [1] : [1, 2] });
let buffer = "";
process.stdin.on("data", (data) => {
  buffer += data;
  let at;
  while ((at = buffer.indexOf("\\n")) >= 0) {
    const request = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    log("request " + request.type);
    if (request.type === "negotiate_protocol") { v2 = true; out({ type: "response", id: request.id, command: request.type, success: true, data: { protocolVersion: 2 } }); continue; }
    if (request.type !== "get_available_models") continue;
    const response = mode === "error"
      ? { type: "response", id: request.id, command: request.type, success: false, error: "boom" }
      : { type: "response", id: request.id, command: request.type, success: true, data: { models: JSON.parse(process.env.FAKE_MODELS) } };
    if (mode === "big") for (let i = 0; i < 3000; i++) response.data.models.push({ provider: "other", id: "pad-" + i, name: "x".repeat(500) });
    const bytes = Buffer.from(JSON.stringify(response));
    if (v2 && (bytes.length > 1024 * 1024 || mode === "overflow")) {
      const size = 256 * 1024;
      const count = Math.ceil(bytes.length / size);
      const declared = mode === "overflow" ? 10 : bytes.length;
      for (let index = 0; index < count; index++)
        out({ type: "rpc_chunk", chunkId: "c1", index, count, byteLength: declared, data: bytes.subarray(index * size, (index + 1) * size).toString("base64") });
    } else out(response);
    if (mode === "exit") process.exit(0);
  }
});
process.stdin.on("end", () => { log("eof"); process.exit(0); });
' -- "$@"`;

async function withFakeOmp<T>(
  mode: string,
  reported: unknown,
  body: (root: string, seen: () => Promise<string>) => Promise<T>,
  logDir = "omp",
) {
  const saved = { mode: process.env.FAKE_OMP, models: process.env.FAKE_MODELS };
  process.env.FAKE_OMP = mode;
  process.env.FAKE_MODELS = JSON.stringify(reported);
  try {
    return await withFakeCli("omp", ompScript(reported), async (root) => {
      const dir = join(root, "omp");
      // The adapter runs OMP next to its extension (dir/omp); direct calls use dir.
      const seen = () => readFile(join(dir, logDir, "seen.log"), "utf8");
      return body(dir, seen);
    });
  } finally {
    restoreEnv("FAKE_OMP", saved.mode);
    restoreEnv("FAKE_MODELS", saved.models);
  }
}

const ompModels = (...ids: string[]) =>
  ids.map((id) => ({ id, label: id, context: 64000, output: 4096, caps: reasoningCaps }));
const thinkingView = (built: { models: Array<{ thinkingOptions?: Array<{ id: string; isDefault?: boolean }> }> }) =>
  built.models.map((model) => model.thinkingOptions?.map((option) => option.id + (option.isDefault ? "*" : "")));

const reportedModels = [
  { provider: "ppm", id: "model-a", reasoning: true, thinking: { efforts: ["low", "high", "max"], defaultLevel: "max" } },
  { provider: "ppm", id: "model-b", reasoning: true, thinking: { efforts: ["minimal", "low", "medium", "high", "xhigh"] } },
  { provider: "ppm", id: "model-c", reasoning: true },
  { provider: "ppm", id: "model-d", reasoning: false, thinking: { efforts: ["low"] } },
  { provider: "other", id: "model-a", reasoning: true, thinking: { efforts: ["off"] } },
];

test("OMP publishes the efforts OMP reports per model over RPC v2, with a placeholder key", async () => {
  await withFakeOmp("v2", reportedModels, async (dir, seen) => {
    const built = await buildProvider("omp", connection("responses"), ompModels("model-a", "model-b", "model-c", "model-d"), dir);
    assert.deepEqual(thinkingView(built), [
      ["auto", "low", "high", "max*"],
      ["auto", "minimal*", "low", "medium", "high", "xhigh"],
      // Reported without efforts (older OMP): Paseo's full set with medium.
      ["auto", "off", "minimal", "low", "medium*", "high", "xhigh", "max"],
      // OMP says reasoning is off.
      undefined,
    ]);
    assert.equal(built.incomplete, undefined);
    // Give the fake time to see EOF and log it.
    for (let tries = 0; tries < 50 && !(await seen()).includes("eof"); tries++) await new Promise((r) => setTimeout(r, 20));
    const log = await seen();
    assert.match(
      log,
      /^argv -e \S+ppm-extension\.mjs --mode rpc --no-session --no-skills --no-title --no-extensions --config (\S+ppm-probe\.yml)$/m,
    );
    const overlay = /--config (\S+)$/m.exec(log)![1];
    assert.equal(await readFile(overlay, "utf8"), "mcp:\n  evalNamespaces: false\n", "the overlay turns off MCP eval namespaces");
    assert.match(log, /^key ppm-probe$/m, "the probe never gets the real key");
    assert.match(log, /request negotiate_protocol\nrequest get_available_models\neof/);
  });
});

test("OMP probing works with protocol v1, junk output, an immediate exit and a chunked large list", async () => {
  for (const mode of ["v1", "noise", "exit", "big"]) {
    await withFakeOmp(mode, reportedModels, async (dir) => {
      const built = await buildProvider("omp", connection("responses"), ompModels("model-a"), dir);
      assert.deepEqual(thinkingView(built), [["auto", "low", "high", "max*"]], mode);
      assert.equal(built.incomplete, undefined, mode);
    });
  }
});

test("OMP publishes no unverified levels and asks to be regenerated when it cannot confirm them", async () => {
  // A model OMP did not report, malformed efforts, an error response and an
  // oversized chunk set.
  const malformed = [...reportedModels, { provider: "ppm", id: "bad", reasoning: true, thinking: { efforts: "low" } }];
  for (const [mode, models] of [
    ["v2", ["model-a", "missing"]],
    ["v2", ["model-a", "bad"]],
    ["error", ["model-a"]],
    ["overflow", ["model-a"]],
  ] as const) {
    await withFakeOmp(mode, malformed, async (dir) => {
      const built = await buildProvider("omp", connection("responses"), ompModels(...models), dir);
      assert.equal(built.incomplete, true, mode);
      assert.equal(built.models.at(-1)!.thinkingOptions, undefined, mode);
    });
  }
  await withFakeCli("omp", "exit 1", async (root) => {
    const built = await buildProvider("omp", connection("chat"), ompModels("model-a"), root);
    assert.equal(built.models[0].thinkingOptions, undefined);
    assert.equal(built.incomplete, true);
  });
});

// Logs next to its bin/ directory: the probe runs in a throwaway directory.
test("an OMP that never answers times out and is stopped", async () => {
  await withFakeOmp("hang", [], async (dir, seen) => {
    await mkdir(dir, { recursive: true });
    const started = Date.now();
    const result = await probeOmpModels(join(dir, "ext.mjs"), "ppm", { cwd: dir, env: process.env, timeoutMs: 300 });
    assert.equal(result, undefined);
    assert.ok(Date.now() - started < 5000);
    // stdin EOF lets it exit; the log shows it did.
    for (let tries = 0; tries < 100 && !(await seen().catch(() => "")).includes("eof"); tries++)
      await new Promise((r) => setTimeout(r, 20));
    assert.match(await seen(), /eof/);
  }, ".");
});

const opencodeScript = (output: string) => `seen="$(dirname "$0")/.."
echo "$PWD" > "$seen/cwd-seen"
echo "$@" > "$seen/args-seen"
printf '%s' "$OPENCODE_CONFIG_CONTENT" > "$seen/config-seen"
cat <<'EOF'
${output}
EOF`;

test("OpenCode publishes the variants OpenCode derives, ignoring noise and bad records", async () => {
  const output = [
    "Warning: using cached model metadata",
    "ppm/model-a",
    JSON.stringify({ id: "model-a", variants: { none: {}, low: {}, default: {}, high: {} } }, null, 2),
    "ppm/vendor/model:v1+test",
    JSON.stringify({ id: "vendor/model:v1+test", variants: { high: {} } }, null, 2).replace(/\n/g, "\r\n"),
    "ppm/model-b",
    JSON.stringify({ id: "model-b", variants: {} }, null, 2),
    "ppm/model-c",
    JSON.stringify({ id: "model-c", variants: { low: {} } }, null, 2),
    "ppm/embed",
    JSON.stringify({ id: "embed", variants: { low: {} } }, null, 2),
    "ppm/broken",
    "{ not json",
  ].join("\n");
  await withFakeCli("opencode", opencodeScript(output), async (root) => {
    const dir = join(root, "opencode");
    const list = [
      { ...models[0], caps: reasoningCaps },
      { id: "vendor/model:v1+test", label: "Special", context: 64000, output: 4096, caps: reasoningCaps },
      { id: "model-b", label: "B", context: 64000, output: 4096, caps: reasoningCaps },
      { id: "model-c", label: "C", context: 64000, output: 4096, caps: { ...reasoningCaps, reasoning: false } },
      { id: "embed", label: "Embed", context: 64000, output: 4096, chat: false, caps: reasoningCaps },
    ];
    const built = await buildProvider("opencode", connection("responses"), list, dir);
    assert.deepEqual(built.models[0].thinkingOptions, [
      { id: "default", label: "Default", isDefault: true },
      { id: "none", label: "none" },
      { id: "low", label: "low" },
      { id: "high", label: "high" },
    ]);
    assert.deepEqual(built.models[1].thinkingOptions?.map((option) => option.id), ["default", "high"]);
    assert.equal(built.models[2].thinkingOptions, undefined, "no variants");
    assert.equal(built.models[3].thinkingOptions, undefined, "reasoning off");
    assert.equal(built.models[4].thinkingOptions, undefined, "not a chat model");
    // The broken record makes the probe incomplete without dropping the others.
    assert.equal(built.incomplete, true);
    assert.equal((await readFile(join(root, "args-seen"), "utf8")).trim(), "models ppm --verbose");
    const cwd = (await readFile(join(root, "cwd-seen"), "utf8")).trim();
    assert.ok(!cwd.startsWith(dir), "the probe does not run next to the real key file");
    await assert.rejects(stat(cwd), "the probe directory is removed");
    const seen = JSON.parse(await readFile(join(root, "config-seen"), "utf8"));
    assert.equal(seen.provider.ppm.options.apiKey, "ppm-probe");
    assert.ok(!JSON.stringify(seen).includes("test-key"));
    assert.deepEqual(Object.keys(seen.provider.ppm.models), list.map((model) => model.id));
  });
});

test("OpenCode marks the generation incomplete when the command fails", async () => {
  await withFakeCli("opencode", "exit 3", async (root) => {
    const built = await buildProvider("opencode", connection("chat"), [{ ...models[0], caps: reasoningCaps }], root);
    assert.equal(built.models[0].thinkingOptions, undefined);
    assert.equal(built.incomplete, true);
  });
});

test("unsupported agents fail instead of falling through to another endpoint", async () => {
  const root = await mkdtemp(join(tmpdir(), "ppm-adapters-muse-"));
  try {
    await assert.rejects(
      buildProvider("muse", connection("chat"), models, join(root, "muse")),
      /没有可验证/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const bundled: CodexModelInfo[] = [
  { slug: "gpt-6-luna", display_name: "GPT-6-Luna", visibility: "list", context_window: 272000, max_context_window: 872000, input_modalities: ["text", "image"], base_instructions: "luna" },
  { slug: "gpt-5.5", display_name: "GPT-5.5", visibility: "list", context_window: 272000, max_context_window: 272000, base_instructions: "5.5" },
];

test("Codex catalog keeps built-in models and only adds unknown or manually changed ones", () => {
  const caps = { reasoning: true, image: false, tools: true };
  assert.equal(
    codexCatalog([{ id: "gpt-6-luna", label: "Luna", context: 1050000, contextSource: "catalog", caps }], bundled),
    undefined,
    "a known model without a manual value keeps Codex's own window",
  );
  assert.equal(codexCatalog([{ id: "x", label: "x", context: 1000, caps }], undefined), undefined);
  const catalog = codexCatalog(
    [
      { id: "gpt-5.5", label: "GPT-5.5", context: 200000, contextSource: "manual", caps },
      { id: "gpt-5.5-openai-compact", label: "compact", context: 272000, contextSource: "catalog", caps },
      { id: "gpt-image-2", label: "img", context: 1, chat: false },
    ],
    bundled,
  )!;
  assert.deepEqual(catalog.map((entry) => entry.slug), ["gpt-6-luna", "gpt-5.5", "gpt-5.5-openai-compact"]);
  assert.equal(catalog[0], bundled[0], "untouched entries are copied as-is");
  assert.equal(catalog[1].context_window, 200000);
  assert.equal(catalog[1].max_context_window, 272000);
  assert.equal(catalog[2].base_instructions, "5.5", "an unknown model clones its family parent");
  assert.equal(catalog[2].context_window, 272000);
  assert.deepEqual(catalog[2].input_modalities, ["text"]);
});

test("Codex writes model_catalog_json only when the catalog changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "ppm-adapters-"));
  try {
    const plain = await buildProvider("codex", connection("responses"), [{ id: "gpt-6-luna", label: "L", context: 272000 }], join(root, "a"), { codexCatalog: bundled });
    assert.equal(codexConfig(plain.command, "model_catalog_json"), undefined);
    const unrelated = await buildProvider("codex", connection("responses"), [{ id: "relay-only", label: "R", context: 64000 }], join(root, "u"), { codexCatalog: bundled });
    assert.equal(
      codexConfig(unrelated.command, "model_catalog_json"),
      undefined,
      "a model without a family member in Codex's catalog is left to Codex",
    );
    const custom = await buildProvider("codex", connection("responses"), [{ id: "gpt-5.5-openai-compact", label: "C", context: 64000 }], join(root, "b"), { codexCatalog: bundled });
    const catalogPath = JSON.parse(codexConfig(custom.command, "model_catalog_json")!) as string;
    assert.match(catalogPath, /models\.json$/);
    const written = JSON.parse(await readFile(catalogPath, "utf8"));
    assert.deepEqual(written.models.map((entry: CodexModelInfo) => entry.slug), ["gpt-6-luna", "gpt-5.5", "gpt-5.5-openai-compact"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Claude Code only receives limits for models it doesn't know or manual outputs", async () => {
  const root = await mkdtemp(join(tmpdir(), "ppm-adapters-"));
  try {
    const anthropic = { ...connection("anthropic"), url: "https://gateway.test" };
    const known = await buildProvider("claude", anthropic, [{ id: "claude-opus-5-5", label: "Opus", context: 1000000, output: 128000, outputSource: "catalog" }], join(root, "a"));
    assert.equal("CLAUDE_CONFIG_DIR" in known.env, false, "sessions use the real ~/.claude");
    assert.equal(known.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, "");
    assert.equal(known.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "");
    const mixed = await buildProvider(
      "claude",
      anthropic,
      [
        { id: "claude-opus-5-5", label: "Opus", context: 1000000, output: 64000, outputSource: "manual" },
        { id: "glm-4.7", label: "GLM", context: 204800, output: 131072, outputSource: "catalog" },
      ],
      join(root, "b"),
    );
    assert.equal(mixed.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, "204800");
    assert.equal(mixed.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "64000");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Antigravity shares ~/.gemini except the gateway settings file", async () => {
  const { mkdir, writeFile, lstat, readlink } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "ppm-agy-"));
  const realHome = process.env.HOME;
  try {
    const fakeHome = join(root, "home");
    await mkdir(join(fakeHome, ".gemini", "skills"), { recursive: true });
    await mkdir(join(fakeHome, ".gemini", "antigravity-cli", "history"), { recursive: true });
    await writeFile(join(fakeHome, ".gemini", "GEMINI.md"), "# mine");
    await writeFile(join(fakeHome, ".gemini", "antigravity-cli", "settings.json"), '{"modelProvider":"mine"}');
    process.env.HOME = fakeHome;
    const built = await buildProvider(
      "antigravity",
      { ...connection("gemini"), url: "https://gemini.test" },
      [{ id: "gemini-4-argon", label: "Argon" }],
      join(root, "gen"),
    );
    assert.equal(built.models[0].id, "gemini-4-argon-high");
    assert.deepEqual(built.models[0].thinkingOptions, [
      { id: "low", label: "low" },
      { id: "medium", label: "medium" },
      { id: "high", label: "high", isDefault: true },
    ]);
    const [pro, neon] = modelChoices("antigravity", [
      { id: "models/gemini-3.1-pro-low", label: "Pro" },
      { id: "gemini-4-neon", label: "Neon" },
    ]);
    assert.deepEqual(pro.thinkingOptions?.map(o => o.id), ["low", "high"]);
    assert.equal(pro.thinkingOptions?.find(o => o.isDefault)?.id, "low");
    assert.deepEqual(neon.thinkingOptions?.map(o => o.id), ["low", "medium", "high", "xhigh"]);
    const privateGemini = join(built.env.HOME, ".gemini");
    assert.equal(await readlink(join(privateGemini, "skills")), join(fakeHome, ".gemini", "skills"));
    assert.equal(await readlink(join(privateGemini, "GEMINI.md")), join(fakeHome, ".gemini", "GEMINI.md"));
    assert.equal(
      await readlink(join(privateGemini, "antigravity-cli", "history")),
      join(fakeHome, ".gemini", "antigravity-cli", "history"),
    );
    const settings = join(privateGemini, "antigravity-cli", "settings.json");
    assert.equal((await lstat(settings)).isSymbolicLink(), false, "the gateway settings stay private");
    assert.equal(JSON.parse(await readFile(settings, "utf8")).modelProvider, "gemini");
  } finally {
    process.env.HOME = realHome;
    await rm(root, { recursive: true, force: true });
  }
});

test("OpenCode session-open selects the gateway configuration for each connection", async () => {
  const root = await mkdtemp(join(tmpdir(), "ppm-opencode-open-"));
  try {
    const profiles: Record<string, Awaited<ReturnType<typeof buildProvider>>> = {};
    for (const id of ["a", "b"]) {
      const profile = await buildProvider(
        "opencode",
        { ...connection("chat"), id, key: "fixture-" + id, url: `http://localhost/${id}/v1` },
        models,
        join(root, id),
      );
      profile.env.PPM_OWNER = "fixture";
      profiles["pm-opencode-" + id] = profile;
    }

    const { default: contribute } = await import("../index.server");
    type Context = import("@getpaseo/plugin/server").PluginServerContext;
    type Request = import("@getpaseo/plugin/server").PluginSessionOpenRequest;
    type Hook = (input: { request: Request }, context: unknown) => Promise<Request | undefined>;
    let open: Hook | undefined;
    contribute({
      addHook(name: string, handler: Hook) {
        if (name === "agent.open.before") open = handler;
      },
      handle() {},
    } as unknown as Context);
    assert.ok(open);
    const context = { paseo: { config: { get: async () => ({ config: { providers: profiles } }) } } };
    const session: Request = {
      provider: "opencode", agentId: "fixture", workspaceId: null, cwd: root,
      reason: "create", purpose: "interactive", title: null, background: false,
      labels: {}, metadata: {}, tools: [], mcpServers: {}, env: { EXISTING: "preserved" },
    };
    for (const reason of ["create", "resume", "refresh", "import"] as const) {
      for (const id of ["a", "b"]) {
        const request = { ...session, provider: "pm-opencode-" + id, reason };
        const result = await open({ request }, context);
        assert.equal(result?.env.EXISTING, "preserved");
        const config = JSON.parse(result!.env.OPENCODE_CONFIG_CONTENT);
        assert.equal(config.model, "ppm/model-a");
        assert.equal(config.provider.ppm.options.baseURL, `http://localhost/${id}/v1`);
        assert.equal(config.provider.ppm.options.apiKey, `{file:${join(root, id, "gateway.key")}}`);
        assert.ok(!JSON.stringify(result).includes("fixture-" + id));
      }
    }
    assert.equal(await open({ request: session }, context), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
