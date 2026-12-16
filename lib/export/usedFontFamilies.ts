// Resolve variables and component-specific overrides before embedding.
export function usedFontFamilies(node: HTMLElement): string[] {
  const fonts = new Set<string>();
  function visit(element: HTMLElement) {
    const family = getComputedStyle(element).fontFamily;
    for (const font of family.split(",")) fonts.add(font.trim().replace(/["']/g, ""));
    for (const child of Array.from(element.children)) {
      if (child instanceof HTMLElement) visit(child);
    }
  }
  visit(node);
  return [...fonts].sort();
}
