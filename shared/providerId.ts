import type { Binding } from "./contracts";

/**
 * The Paseo provider id of a binding. Profiles and sessions outside this plugin
 * reference it, so it depends only on the binding's fixed handle: switching the
 * binding to another connection or renaming the connection keeps it.
 */
export const providerIdFor = (binding: Pick<Binding, "agent" | "handle">) =>
  `ppm-${binding.agent}-${binding.handle}`;

/** Handles are lowercase ASCII words joined by "-" (a connection UUID also fits). */
export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
