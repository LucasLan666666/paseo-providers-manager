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
 * The part of a provider id that names the connection: "TokenAPI-claude" →
 * "tokenapi-claude", "TokenAPI-国模" → "tokenapi-guomo". Names with nothing
 * usable become "gateway". Connection names must have distinct slugs.
 */
export function connectionSlug(name: string): string {
  return (
    romanize(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "gateway"
  );
}
