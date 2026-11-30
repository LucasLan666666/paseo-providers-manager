import type { AgentId } from "./contracts";

/**
 * The Paseo provider id of an agent on a connection, derived from the
 * connection's current name (its slug). Renaming the connection or switching
 * the agent to another one changes the id; the plugin then moves the Paseo
 * agent profiles that use it in the same config write.
 */
export const providerIdFor = (agent: AgentId, slug: string) => `pm-${agent}-${slug}`;

/** The id the same provider had before the "pm-" prefix (ppm-<agent>-<slug>). */
export const legacyProviderId = (id: string) => `p${id}`;

/** Slugs are lowercase ASCII words joined by "-". */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
