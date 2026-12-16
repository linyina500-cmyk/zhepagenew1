import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const offlineFile = process.env.OFFLINE_FILE;
const target = offlineFile ? pathToFileURL(offlineFile).href : "https://zhepagenew.pages.dev/";
const expectShards = process.env.EXPECT_SHARDS === "1";
const fullFont = /\/source-han-(sans|serif)-sc-vf\.woff2$/i;

function instrument(sample) {
  if (window !== window.top) return;
  localStorage.setItem("zhepage-guide-seen-v1", "1");
  if (sample !== "default" && !localStorage.getItem("zhepage-workspace-v2")) {
    const suffix = sample === "ordinary" ? "" : "①→℃龘";
    localStorage.setItem("zhepage-workspace-v2", JSON.stringify({
      version: 2, titleFont: "serif", bodyFont: "sans",
      title: "长鑫科技 ABC 2026" + suffix,
      articleHtml: "<p>常用字可以快速加载。Hello world!" + suffix + "</p>",
    }));
  }

  const timings = {};
  window.fontCheck = { timings, embedded: [] };
  const observer = new MutationObserver(() => {
    for (const [key, selector] of Object.entries({
      title: "#poster-title:enabled",
      editor: ".ProseMirror[contenteditable=true]",
      preview: ".poster-grid .poster-page",
      ready: ".top-actions .primary:enabled",
      fontError: ".poster-font-loading[role=alert]",
    })) {
      if (timings[key] === undefined && document.querySelector(selector)) timings[key] = Math.round(performance.now());
    }
    if (timings.editor && timings.ready && timings.preview) observer.disconnect();
  });
  observer.observe(document, { childList: true, subtree: true, attributes: true });

  // Check the font data in the actual SVG passed to the PNG renderer.
  const serialize = XMLSerializer.prototype.serializeToString;
  XMLSerializer.prototype.serializeToString = function (node) {
    const svg = serialize.call(this, node);
    if (node instanceof SVGSVGElement && node.querySelector("foreignObject")) {
      window.fontCheck.embedded = [...node.querySelectorAll("style")].flatMap(style =>
        [...style.textContent.matchAll(/@font-face\s*\{([^}]+)\}/g)]
          .filter(([, rule]) => rule.includes("data:font/woff2;base64,d09GMg"))
          .map(([, rule]) => rule.match(/font-family:\s*"([\w -]+)"/)?.[1]).filter(Boolean));
    }
    return svg;
  };
}

function diagnostics() {
  const [navigation] = performance.getEntriesByType("navigation");
  const assets = performance.getEntriesByType("resource").flatMap(entry => {
    if (!entry.name.startsWith(location.origin + "/")) return [];
    const file = new URL(entry.name).pathname.split("/").pop();
    if (!/^[\w.-]+\.(woff2|js|css)$/.test(file)) return [];
    return [{ file, transferBytes: entry.transferSize, bodyBytes: entry.encodedBodySize,
      startMs: Math.round(entry.startTime), endMs: Math.round(entry.responseEnd) }];
  });
  const registered = [...document.fonts].filter(face => face.status === "loaded")
    .map(face => face.family.replace(/^["']|["']$/g, "")).filter(name => /^Zhepage [\w -]+$/.test(name));
  return { ...window.fontCheck, ttfbMs: Math.round(navigation.responseStart), assets, registered };
}

async function check(browser, sample) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, offline: !!offlineFile });
  const result = { sample, offline: !!offlineFile, expectShards, fullRequests: 0, pageErrors: 0 };
  page.on("pageerror", () => result.pageErrors++);
  page.on("request", request => {
    if (fullFont.test(new URL(request.url()).pathname)) result.fullRequests++;
  });
  try {
    result.stage = "navigation";
    if (offlineFile) result.htmlBytes = (await stat(offlineFile)).size;
    if (sample === "local") {
      result.blocked = 0;
      await page.route("**/fonts/*.woff2", route => { result.blocked++; return route.abort(); });
    }
    await page.addInitScript(instrument, sample);
    const response = await page.goto(target, { waitUntil: "domcontentloaded", timeout: 60000 });
    if (!offlineFile) assert(response.ok() && page.url() === target);

    result.stage = "editor";
    await page.locator(".ProseMirror[contenteditable=true]").first().waitFor();
    await page.locator("#poster-title").click();
    result.titleClickMs = await page.evaluate(() => Math.round(performance.now()));
    if (sample === "local") {
      result.stage = "import";
      await page.locator(".poster-font-loading[role=alert]").waitFor();
      await page.getByLabel("选择折页字体包").setInputFiles("fonts.zip");
      await page.locator(".top-actions .primary:enabled").waitFor();
      result.beforeReload = result.blocked;
      assert(result.beforeReload > 0);
      result.blocked = 0;
      await page.reload();
    }
    result.stage = "preview";
    await page.waitForFunction(() => document.querySelector(".top-actions .primary:enabled, .poster-font-loading[role=alert]") !== null,
      null, { timeout: 135000 });
    assert(await page.locator(".top-actions .primary").isEnabled());
    const preview = page.locator('.poster-grid[aria-busy="false"] .poster-page').first();
    await preview.waitFor();
    if (sample !== "default") {
      const suffix = sample === "ordinary" ? "" : "①→℃龘";
      await preview.getByText("常用字可以快速加载。Hello world!" + suffix, { exact: true }).first().waitFor();
    }
    result.previewPages = await page.locator(".poster-grid .poster-page").count();

    result.stage = "export";
    const start = performance.now();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 120000 }),
      page.getByRole("button", { name: "导出第 1 页", exact: true }).click(),
    ]);
    const png = await readFile(await download.path());
    result.exportMs = Math.round(performance.now() - start);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    result.png = { bytes: png.length, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
    assert(result.png.width === 1080 && result.png.height === 1440);

    result.stage = "fonts";
    Object.assign(result, await page.evaluate(diagnostics));
    assert(result.embedded.length && result.embedded.every(name => result.registered.includes(name)));
    if (sample !== "default") {
      assert(result.embedded.some(name => name.includes("Sans")));
      assert(result.embedded.some(name => name.includes("Serif")));
    }
    if (expectShards) assert.equal(result.fullRequests, 0);
    if (sample === "local") assert.equal(result.blocked, 0);
    if (sample === "rare" || sample === "local") {
      for (const id of ["S01", "S27"]) assert(result.embedded.some(name => name.endsWith(id)));
    }
    assert.equal(result.pageErrors, 0);
    result.stage = "passed";
  } catch (error) {
    result.error = error.name;
    Object.assign(result, await page.evaluate(diagnostics).catch(() => ({})));
    process.exitCode = 1;
  } finally {
    console.log(JSON.stringify(result));
    await page.close();
  }
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  console.log(JSON.stringify({ platform: process.platform, chrome: browser.version() }));
  for (const sample of ["default", "ordinary", "rare", "local"]) await check(browser, sample);
} finally {
  await browser.close();
}
