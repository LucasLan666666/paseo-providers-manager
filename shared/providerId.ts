import type { AgentId, Binding } from "./contracts";

/**
 * The Paseo provider id of a binding. Profiles and sessions outside this plugin
 * reference it, so it depends only on the binding's fixed handle: switching the
 * binding to another connection or renaming the connection keeps it.
 */
export const providerIdFor = (binding: Pick<Binding, "agent" | "handle">) =>
  `ppm-${binding.agent}-${binding.handle}`;

/** Handles are lowercase ASCII words joined by "-" (a connection UUID also fits). */
export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * A new handle derived once from the connection name, unique among the agent's
 * bindings: "TokenAPI-claude" → "tokenapi-claude", a clash → "tokenapi-claude-2".
 * Names without ASCII letters or digits fall back to "gateway".
 */
export function newHandle(name: string, agent: AgentId, bindings: readonly Pick<Binding, "agent" | "handle">[]) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "gateway";
  const taken = new Set(bindings.filter((binding) => binding.agent === agent).map((binding) => binding.handle));
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}
