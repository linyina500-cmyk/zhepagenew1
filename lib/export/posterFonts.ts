import { withTimeout } from "../async/withTimeout";

export const POSTER_FAMILIES = {
  core: { sans: "Zhepage Han Sans Core", serif: "Zhepage Han Serif Core" },
  full: { sans: "Zhepage Source Han Sans", serif: "Zhepage Source Han Serif" },
} as const;

const files = {
  [POSTER_FAMILIES.core.sans]: "/fonts/zhepage-han-sans-core-05d4b6146cb7.woff2",
  [POSTER_FAMILIES.core.serif]: "/fonts/zhepage-han-serif-core-7dcb7b74cbb2.woff2",
  [POSTER_FAMILIES.full.sans]: "/fonts/source-han-sans-sc-vf.woff2",
  [POSTER_FAMILIES.full.serif]: "/fonts/source-han-serif-sc-vf.woff2",
};
const weight = "200 900";
type Family = keyof typeof files;
type LoadedFont = { source: Blob | Promise<string> };

// A failed family must bypass the immutable HTTP cache on the next attempt.
// Keep any successfully decoded sibling, including across concurrent requests.
type FontRequest = { promise: Promise<LoadedFont>; controller?: AbortController };
const fonts = new Map<Family, FontRequest | null>();

// Explicit retries may interrupt a stalled transfer. Never discard a decoded
// face, or let a late response displace the new attempt.
export function interruptPosterDownloads(kind: keyof typeof POSTER_FAMILIES) {
  for (const family of Object.values(POSTER_FAMILIES[kind])) {
    const request = fonts.get(family);
    if (!request?.controller) continue;
    fonts.set(family, null);
    request.controller.abort();
  }
}

async function fetchFont(family: Family, cache: RequestCache, signal: AbortSignal) {
  const response = await fetch(files[family], { cache, signal });
  if (!response.ok) throw new Error(`思源字体下载失败（${response.status}）`);
  const data = await response.blob();
  signal.throwIfAborted();
  const blob = data.type === "font/woff2" ? data : data.slice(0, data.size, "font/woff2");
  // Passing bytes directly can decode a large CJK font synchronously on the
  // input thread. Let the browser's font loader consume the fetched data.
  const url = URL.createObjectURL(blob);
  const release = () => URL.revokeObjectURL(url);
  signal.addEventListener("abort", release, { once: true });
  try {
    const face = new FontFace(family, `url("${url}") format("woff2")`, { weight, display: "block" });
    await face.load();
    return { face, blob };
  } finally {
    signal.removeEventListener("abort", release);
    if (!signal.aborted) release();
  }
}

function loadFamily(family: Family): Promise<LoadedFont> {
  const cached = fonts.get(family);
  if (cached) return cached.promise;
  if (typeof document === "undefined" || !document.fonts || typeof FontFace === "undefined") {
    throw new Error("当前环境无法加载思源字体");
  }
  const controller = new AbortController();
  const request = fetchFont(family, cached === null ? "reload" : "force-cache", controller.signal);
  const loading = withTimeout(request, 120_000, "思源字体加载超时")
    .then(({ face, blob }) => {
      controller.signal.throwIfAborted();
      document.fonts.add(face);
      delete entry.controller;
      return { source: blob };
    })
    .catch((error) => {
      if (fonts.get(family) === entry) fonts.set(family, null);
      controller.abort();
      throw error;
    });
  const entry: FontRequest = { promise: loading, controller };
  fonts.set(family, entry);
  return loading;
}

export async function loadPosterFonts(kind: "core" | "full"): Promise<void> {
  await Promise.all(Object.values(POSTER_FAMILIES[kind]).map(loadFamily));
}

async function encodeFont(family: Family, blob: Blob) {
  const reader = new FileReader();
  const data = new Promise<string>((resolve, reject) => {
    reader.onloadend = () => {
      if (typeof reader.result === "string" && reader.result.startsWith("data:font/woff2;base64,")) {
        resolve(reader.result);
      } else {
        reject(new Error("导出字体读取失败，请重试"));
      }
    };
    reader.readAsDataURL(blob);
  });
  try {
    const url = await withTimeout(data, 90000, "导出字体准备超时，请重试");
    return `@font-face { font-family: "${family}"; src: url("${url}") format("woff2"); font-style: normal; font-weight: ${weight}; font-display: block; }`;
  } finally {
    if (reader.readyState === FileReader.LOADING) reader.abort();
  }
}

async function embedFamily(family: Family): Promise<string> {
  const font = await loadFamily(family);
  const blob = font.source;
  if (!(blob instanceof Blob)) return blob;
  // Keep only one representation after encoding, even for the 21 MB serif.
  font.source = encodeFont(family, blob).catch((error) => {
    font.source = blob;
    throw error;
  });
  return font.source;
}

export async function embedPosterFonts(families: readonly string[]): Promise<string> {
  const owned = (Object.keys(files) as Family[]).filter((family) => families.includes(family));
  if (!owned.length) throw new Error("未找到海报使用的思源字体，请等待排版完成后重试");
  return (await Promise.all(owned.map(embedFamily))).join("\n");
}
