import type { AgentId, Binding } from "../shared/contracts";
import { PINYIN_DATA } from "./pinyin-data";

let table: Map<string, string> | undefined;
function readingOf(char: string): string | undefined {
  if (!table) {
    table = new Map();
    for (const group of PINYIN_DATA.split(" ")) {
      const syllable = group.match(/^[a-z]+/)![0];
      for (const han of group.slice(syllable.length)) table.set(han, syllable);
    }
  }
  return table.get(char);
}

/**
 * Chinese characters become pinyin, one word per run: "TokenAPI-国模" →
 * "TokenAPI- guomo ", "国模API" → " guomo API". Characters without a reading
 * are left for the slug step to drop.
 */
function romanize(name: string): string {
  let result = "";
  let run = "";
  for (const char of name) {
    const reading = readingOf(char);
    if (reading) {
      run += reading;
      continue;
    }
    if (run) result += ` ${run} `;
    run = "";
    result += char;
  }
  return run ? `${result} ${run}` : result;
}

/**
 * A new handle derived once from the connection name, unique among the agent's
 * bindings: "TokenAPI-claude" → "tokenapi-claude", "TokenAPI-国模" →
 * "tokenapi-guomo", a clash → "tokenapi-claude-2". Names with nothing usable
 * fall back to "gateway".
 */
export function newHandle(name: string, agent: AgentId, bindings: readonly Pick<Binding, "agent" | "handle">[]) {
  const base =
    romanize(name)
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
