import { posterPacks } from "./posterPacks";

// A character outside both original fonts cannot benefit from a download.
// Leave such characters intact for the existing platform fallback.
const supplements = new Map<number, string>();
for (const [id, pack] of Object.entries(posterPacks)) {
  for (const run of pack.ranges.split(",")) {
    const [start, end = start] = run.split("-").map(hex => parseInt(hex, 16));
    for (let cp = start; cp <= end; cp++) supplements.set(cp, id);
  }
}

export function posterFontKeyFor(text: string) {
  const needed = new Set<string>();
  for (const char of text) {
    const id = supplements.get(char.codePointAt(0)!);
    if (id) needed.add(id);
  }
  return ["core", ...Array.from(needed).sort()].join(",");
}
