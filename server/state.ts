import { randomUUID } from "node:crypto";
import type {
  AgentId,
  Binding,
  Connection,
  Model,
  Snapshot,
} from "../shared/contracts";
import {
  limitIssue,
  orderedSelection,
  resolveModel,
} from "../shared/limits";
import { connectionSlug } from "./slug";
import { providerIdFor } from "../shared/providerId";
import { L } from "./i18n";

/** The slug is derived from the name, never stored. */
export interface SavedConnection extends Omit<Connection, "slug"> {
  key: string;
  /** The last refresh error in both languages, when known; `error` is then derived per reader. */
  errorTexts?: { zh: string; en: string };
}
export interface State {
  version: 3;
  owner: string;
  connections: SavedConnection[];
  bindings: Binding[];
  /**
   * Provider ids an action replaced that the config diff cannot infer (old →
   * new): the version-3 migration and moving a binding to another connection.
   * The next config patch points Paseo agent profiles at the new ids, then
   * drops this. Renaming a connection is detected from the diff instead.
   */
  renamed?: Record<string, string>;
}

/** The version-2 layout: the provider id used the connection id (ppm-<agent>-<connection id>). */
interface StateV2 {
  version: 2;
  owner: string;
  connections: SavedConnection[];
  bindings: Binding[];
}

/** The version-1 layout: limits per binding plus per-agent defaults. */
interface StateV1 {
  version: 1;
  owner: string;
  connections: SavedConnection[];
  bindings: Array<
    Binding & {
      overrides?: Record<string, { context?: { value: number; ack?: number }; output?: { value: number; ack?: number } }>;
    }
  >;
  defaults?: unknown;
}

export function initialState(): State {
  return { version: 3, owner: randomUUID(), connections: [], bindings: [] };
}

/**
 * Version 3 derives provider ids from connection names (pm-<agent>-<slug>)
 * instead of connection ids. The old ids are retired: `renamed` maps them to
 * the new ones so the next config patch moves the Paseo agent profiles that
 * use them. Names whose slugs clash get a number appended.
 */
export function migrateState(raw: StateV1 | StateV2 | State): State {
  if (raw.version === 3) return raw;
  const v2 = raw.version === 1 ? migrateV1(raw) : raw;
  if (v2.version !== 2) throw new Error(L("此管理器数据版本无法读取。", "This version of the manager data cannot be read."));
  const usedSlugs = new Set<string>();
  const connections: SavedConnection[] = [];
  for (const connection of v2.connections) {
    let name = connection.name;
    let slug = connectionSlug(name);
    if (usedSlugs.has(slug)) {
      for (let index = 2; ; index += 1) {
        const suffix = ` ${index}`;
        const candidate = `${connection.name}${suffix}`;
        if (!usedSlugs.has(connectionSlug(candidate))) {
          name = candidate;
          slug = connectionSlug(name);
          break;
        }
        // When a long name already fills the 40-char slug cap, appending to the
        // raw name gets truncated away; shorten the base slug to fit the suffix.
        const base = slug.slice(0, Math.max(1, 40 - suffix.length)).replace(/-+$/, "");
        const trimmed = `${base}${suffix}`;
        if (!usedSlugs.has(connectionSlug(trimmed))) {
          name = trimmed;
          slug = connectionSlug(name);
          break;
        }
      }
    }
    usedSlugs.add(slug);
    connections.push({ ...connection, name });
  }
  const state: State = { version: 3, owner: v2.owner, connections, bindings: v2.bindings };
  const renamed: Record<string, string> = {};
  for (const binding of v2.bindings) {
    if (!connections.some((connection) => connection.id === binding.connection)) continue;
    renamed[`ppm-${binding.agent}-${binding.connection}`] = providerIdOf(state, binding);
  }
  if (Object.keys(renamed).length) state.renamed = renamed;
  return state;
}

/** The Paseo provider id of a binding, from its connection's current name. */
export function providerIdOf(state: Pick<State, "connections">, binding: Pick<Binding, "agent" | "connection">) {
  const connection = state.connections.find((item) => item.id === binding.connection);
  if (!connection) throw new Error(L("找不到连接，请刷新管理页。", "Connection not found. Refresh the page."));
  return providerIdFor(binding.agent, connectionSlug(connection.name));
}

/**
 * Version 2 keeps limits on the connection, shared by its agents, and drops the
 * per-agent defaults (they were far above most models' real windows). Manual
 * values move from the bindings to their connection; when two agents disagree
 * the first binding wins.
 */
function migrateV1(raw: StateV1): StateV2 {
  if (raw.version !== 1) throw new Error(L("此管理器数据版本无法读取。", "This version of the manager data cannot be read."));
  // lastRefresh = null makes every connection stale, so the automatic refresh
  // on the next page open runs the models.dev name matching before the configs
  // are regenerated (without it they would start on the 128K / 16K fallback).
  const connections = raw.connections.map((connection) => ({ ...connection, lastRefresh: null }));
  const byId = new Map(connections.map((connection) => [connection.id, connection]));
  const bindings: Binding[] = [];
  for (const { overrides, ...binding } of raw.bindings) {
    bindings.push(binding);
    const connection = byId.get(binding.connection);
    if (!connection || !overrides) continue;
    for (const [model, entry] of Object.entries(overrides)) {
      const setting = { ...(connection.settings?.[model] ?? {}) };
      if (entry.context && !setting.context) setting.context = entry.context;
      if (entry.output && !setting.output) setting.output = entry.output;
      if (Object.keys(setting).length)
        connection.settings = { ...(connection.settings ?? {}), [model]: setting };
    }
  }
  // v1 accepted outputs that relied on an agent default context, or that two
  // agents disagreed on. A migrated manual output that would now fill the
  // window is dropped; the automatic value (clamped) takes over.
  for (const connection of connections) {
    for (const [id, setting] of Object.entries(connection.settings ?? {})) {
      if (!setting.output) continue;
      const model = connection.models.find((m) => m.id === id) ?? { id, label: id, listed: false };
      if (limitIssue(resolveModel(connection, model))) {
        const { output: _dropped, ...rest } = setting;
        if (Object.keys(rest).length) connection.settings![id] = rest;
        else delete connection.settings![id];
      }
    }
  }
  return { version: 2, owner: raw.owner, connections, bindings };
}

export function findConnection(state: State, id: string) {
  const connection = state.connections.find((item) => item.id === id);
  if (!connection) throw new Error(L("找不到连接，请刷新管理页。", "Connection not found. Refresh the page."));
  return connection;
}
export function getBinding(state: State, agent: AgentId, connection: string) {
  let binding = state.bindings.find(
    (item) => item.agent === agent && item.connection === connection,
  );
  if (!binding) {
    binding = { agent, connection, selected: [] };
    state.bindings.push(binding);
  }
  return binding;
}

export function mergeCatalog(
  connection: SavedConnection,
  models: Model[],
) {
  const previous = new Map(connection.models.map((model) => [model.id, model]));
  // The first catalog of a connection is not "new"; later additions are.
  const flagNew = connection.lastRefresh !== null && previous.size > 0;
  const result = new Map<string, Model>();
  for (const model of models) {
    if (Object.hasOwn(Object.prototype, model.id) || model.id === "prototype")
      throw new Error(L("目录包含无效模型 ID。", "The model list contains an invalid model id."));
    const before = previous.get(model.id);
    // A gateway may omit limits on a later refresh, and the optional catalog
    // enrichment can be unavailable. Keep the last known values instead of
    // forgetting what was already established.
    const merged: Model = { ...model };
    if (before) {
      if (merged.context === undefined && before.context) merged.context = before.context;
      if (merged.output === undefined && before.output) merged.output = before.output;
      if (merged.kind === undefined && before.kind) merged.kind = before.kind;
      if (merged.caps === undefined && before.caps) merged.caps = before.caps;
      if (merged.full === undefined && before.full && merged.context?.value === before.context?.value)
        merged.full = before.full;
      if (
        merged.suggested === undefined &&
        before.suggested &&
        (merged.context === undefined || merged.output === undefined)
      )
        merged.suggested = before.suggested;
      if (before.fresh) merged.fresh = true;
    } else if (flagNew) merged.fresh = true;
    result.set(model.id, merged);
    for (const field of ["context", "output"] as const) {
      if (before?.[field]?.value === merged[field]?.value) continue;
      const override = connection.settings?.[model.id]?.[field];
      if (override) delete override.ack;
    }
  }
  for (const [id, model] of previous) {
    if (!result.has(id)) result.set(id, { ...model, listed: false, fresh: undefined });
  }
  connection.models = [...result.values()];
  connection.lastRefresh = Date.now();
  connection.error = null;
  delete connection.errorTexts;
}

/**
 * The models one binding generates, in picker order (default first). Limits and
 * capabilities come from the shared resolver; only a manual output that fills
 * the context window is rejected, automatic values never block generation.
 */
export function resolvedModels(state: State, binding: Binding) {
  const connection = findConnection(state, binding.connection);
  const catalogue = new Map(connection.models.map((model) => [model.id, model]));
  return orderedSelection(binding, connection).map((id) => {
    const model = catalogue.get(id);
    if (!model) throw new Error(L("所选模型已变化，请刷新列表。", "The selected models changed. Refresh the list."));
    const resolved = resolveModel(connection, model);
    const issue = limitIssue(resolved);
    if (issue)
      throw new Error(
        L(
          `${model.id} 的最大输出 ${issue.output} 必须小于上下文窗口 ${issue.context}，请修正手动值。`,
          `${model.id}: max output ${issue.output} must be smaller than the context window ${issue.context}. Fix the manual value.`,
        ),
      );
    return {
      id,
      label: model.label,
      context: resolved.context.value,
      output: resolved.output.value,
      contextSource: resolved.context.source,
      outputSource: resolved.output.source,
      caps: resolved.caps,
      chat: resolved.chat,
      ...(binding.agent === "codex" ? {
        reasoningOverride: resolved.capsManual.reasoning,
        codexReasoning: connection.settings?.[id]?.codexReasoning,
      } : {}),
    };
  });
}

export function snapshotOf(state: State, agents: Snapshot["agents"]): Snapshot {
  return {
    agents,
    bindings: state.bindings,
    // A stored error is shown in the reader's language when both texts exist.
    connections: state.connections.map(({ key: _key, errorTexts, ...publicFields }) => ({
      ...publicFields,
      slug: connectionSlug(publicFields.name),
      error: errorTexts ? L(errorTexts.zh, errorTexts.en) : publicFields.error,
    })),
  };
}
