import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";

test("an unavailable editor chunk leaves the restored title, import options and preview usable", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("zhepage-guide-seen-v1", "1");
    localStorage.setItem("zhepage-workspace-v2", JSON.stringify({
      version: 2, title: "恢复的标题", articleHtml: "<p>保留原稿</p>",
    }));
  });
  const held = Promise.withResolvers<void>();
  await page.route("**/assets/ZhepageEditor-*.js", async route => {
    await held.promise;
    await route.fulfill({ status: 404, body: "" });
  });
  await page.goto("/", { waitUntil: "commit" });
  try {
    await expect(page.locator("#poster-title")).toHaveValue("恢复的标题");
    await page.locator("#poster-title").fill("仍可修改");
    await expect(page.locator(".poster-grid")).toContainText("仍可修改");
  } finally {
    held.resolve();
  }
  await expect(page.getByRole("alert").filter({ hasText: "编辑器加载失败" })).toBeVisible();
  await expect(page.locator(".poster-grid")).toContainText("仍可修改");
  await expect(page.locator(".poster-grid")).toContainText("保留原稿");
  await expect(page.locator(".top-actions .primary")).toBeEnabled();
  await page.locator(".import-trigger").click();
  await page.getByRole("button", { name: "富文本", exact: true }).click();
  await expect(page.locator(".import-modal-actions .primary")).toBeDisabled();
  await page.getByRole("button", { name: "HTML", exact: true }).click();
  await expect(page.locator("#article-html")).toBeEditable();
  await expect(page.locator(".import-modal-actions .primary")).toBeEnabled();
});

test("a failed poster font leaves the restored draft intact and never exports fallback pagination", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("zhepage-guide-seen-v1", "1");
    const key = "zhepage-workspace-v2";
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, JSON.stringify({
      version: 2, title: "字体恢复测试", titleFont: "serif", bodyFont: "sans",
      articleHtml: "<h2>一、字体失败保留内容</h2><p>字体失败不会覆盖此测试稿件。</p>",
    }));
  });
  const serifFonts = /\/fonts\/[^/?]*serif[^/?]*\.woff2(?:\?.*)?$/;
  await page.route(serifFonts, (route) => route.abort("failed"));
  await page.goto("/");
  const preview = page.locator(".poster-grid");
  await expect(page.getByRole("alert").filter({ hasText: "思源字体未能加载" })).toBeVisible();
  await expect(page.getByRole("button", { name: "字体加载失败" })).toBeDisabled();
  await expect(preview.locator(".poster-page")).toHaveCount(0);
  await expect(page.getByLabel("醒目标题", { exact: true })).toHaveValue("字体恢复测试");

  await page.locator("#poster-title").fill("失败后继续编辑");
  await page.unroute(serifFonts);
  await page.getByRole("button", { name: "重新加载字体" }).click();
  await expect(page.getByRole("button", { name: /批量导出/ })).toBeEnabled();
  await expect(preview).toContainText("失败后继续编辑");
  await expect(preview.locator(".article-flow")).toContainText("字体失败不会覆盖此测试稿件。");
});

test("core, symbols and rare characters add only the required font pairs", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", request => { if (request.url().endsWith(".woff2")) requests.push(request.url()); });
  await page.addInitScript(() => {
    localStorage.setItem("zhepage-guide-seen-v1", "1");
    const key = "zhepage-workspace-v2";
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, JSON.stringify({
      version: 2, title: "长鑫科技", titleFont: "sans", bodyFont: "sans", coverCredit: "龘", labName: "龘",
      articleHtml: "<h2>核对分页</h2><p>常用字可以快速加载。字体应随稿件内容选择。</p>",
    }));
  });
  const loadedFamilies = () => page.evaluate(() =>
    [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replace(/^["']|["']$/g, "")),
  );
  const exportButton = page.getByRole("button", { name: /批量导出/ });
  await page.goto("/");
  await expect(exportButton).toBeEnabled();
  expect(await loadedFamilies()).toEqual(expect.arrayContaining(["Zhepage Han Serif Core", "Zhepage Han Sans Core"]));
  expect((await loadedFamilies()).some((name) => name.includes("Source Han"))).toBe(false);
  expect(requests).toHaveLength(2);
  await page.locator("#poster-title").fill("长鑫科技\u200b📈");
  await expect(page.locator(".poster-grid")).toContainText("📈");
  expect(requests).toHaveLength(2);
  await page.getByLabel("醒目标题", { exact: true }).fill("长鑫科技与龘");
  await expect(page.locator(".poster-grid")).toContainText("长鑫科技与龘");
  await expect(exportButton).toBeEnabled();
  expect(requests).toHaveLength(4);
  expect(await loadedFamilies()).toEqual(expect.arrayContaining(["Zhepage Han Serif S27", "Zhepage Han Sans S27"]));
  await page.locator("#poster-title").fill("①→℃龘");
  await expect(page.locator(".poster-grid")).toContainText("①→℃龘");
  expect(requests).toHaveLength(6);
  expect(requests.every(path => path.includes("/fonts/zhepage-"))).toBe(true);
  const bytes = await page.evaluate(() => performance.getEntriesByType("resource")
    .filter(r => r.name.endsWith(".woff2")).reduce((sum, r) => sum + (r as PerformanceResourceTiming).encodedBodySize, 0));
  expect(bytes).toBeLessThan(6_000_000);
});

test("a stalled download leaves editing available and only the latest draft can be exported", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("zhepage-guide-seen-v1", "1"));
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/fonts/*.woff2", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  try {
    const editor = page.locator(".tiptap-surface");
    await expect(editor).toBeEditable();
    await editor.fill("加载时写入的正文 ABC");
    await expect(page.locator(".top-actions .primary")).toBeDisabled();
    await expect(page.locator(".poster-page")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("zhepage-workspace-v2"))).toContain("加载时写入的正文 ABC");
  } finally {
    release();
  }
  await expect(page.locator(".top-actions .primary")).toBeEnabled();
  await expect(page.locator(".poster-grid")).toContainText("加载时写入的正文 ABC");
});

test("an offline change to a new supplement preserves the draft and recovers on reconnect", async ({ page, context }) => {
  await page.addInitScript(() => {
    localStorage.setItem("zhepage-guide-seen-v1", "1");
    localStorage.setItem("zhepage-workspace-v2", JSON.stringify({
      version: 2, title: "断网前", articleHtml: "<p>原来的正文</p>",
    }));
  });
  await page.goto("/");
  const download = page.locator(".top-actions .primary");
  await expect(download).toBeEnabled();
  await context.setOffline(true);
  try {
    await page.locator("#poster-title").fill("断网后 龘");
    await expect(page.locator(".poster-font-loading[role=alert]")).toBeVisible();
    await page.locator(".tiptap-surface").fill("断网期间继续编辑");
    await expect(download).toBeDisabled();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("zhepage-workspace-v2"))).toContain("断网期间继续编辑");
  } finally {
    await context.setOffline(false);
  }
  await expect(download).toBeEnabled();
  await expect(page.locator(".poster-grid")).toContainText("断网后 龘");
  await expect(page.locator(".poster-grid")).toContainText("断网期间继续编辑");
});

test("a local pack recovers a blocked draft and persists without any font traffic", async ({ page }, info) => {
  const zip = info.outputPath("fonts.zip");
  execFileSync(process.platform === "win32" ? "python" : "python3", ["build/pack-poster-fonts.py", zip, "--check"]);
  await page.addInitScript(() => {
    localStorage.setItem("zhepage-guide-seen-v1", "1");
    if (!localStorage.getItem("zhepage-workspace-v2")) localStorage.setItem("zhepage-workspace-v2", JSON.stringify({
      version: 2, formatKey: "portrait", title: "①→℃龘", articleHtml: "<p>保留原稿</p>",
    }));
  });
  let requests = 0;
  await page.route("**/fonts/*.woff2", route => { requests++; return route.abort(); });
  await page.goto("/");
  await expect(page.locator(".poster-font-loading[role=alert]")).toBeVisible();
  const input = page.getByLabel("选择折页字体包");
  await input.setInputFiles({ name: "bad.zip", mimeType: "application/zip", buffer: Buffer.from("bad") });
  await expect(page.locator(".poster-font-loading")).toContainText("无需解压");
  await input.setInputFiles(zip);
  const grid = page.locator(".poster-grid");
  await expect(grid).toContainText("保留原稿");
  await expect(grid).toContainText("①→℃龘");
  await expect(page.locator(".top-actions .primary")).toBeEnabled();
  requests = 0;
  await page.reload();
  await expect(grid).toContainText("①→℃龘");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出第 1 页", exact: true }).click();
  expect(await (await pending).failure()).toBeNull();
  expect(requests).toBe(0);
});

test("single-page PNG embeds both preview faces without fetching them again", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", request => {
    if (request.url().endsWith(".woff2")) requests.push(request.url());
  });
  await page.addInitScript(() => {
    localStorage.setItem("zhepage-guide-seen-v1", "1");
    localStorage.setItem("zhepage-workspace-v2", JSON.stringify({
      version: 2, title: "双字体 ABC", titleFont: "serif", bodyFont: "sans",
      articleHtml: "<p>导出的图片必须包含黑体和宋体。</p>",
    }));
    // Inspect the actual image input. A successful PNG download alone does
    // not prove the serialized SVG contains the fonts used by the preview.
    const serialize = XMLSerializer.prototype.serializeToString;
    XMLSerializer.prototype.serializeToString = function (node) {
      const svg = serialize.call(this, node);
      if (node instanceof SVGSVGElement && node.querySelector("foreignObject")) {
        const families = [...node.querySelectorAll("style")].flatMap(style =>
          [...style.textContent.matchAll(/@font-face\s*\{([^}]+)\}/g)]
            .filter(([, rule]) => rule.includes("data:font/woff2;base64,d09GMg"))
            .map(([, rule]) => rule.match(/font-family:\s*"([^"]+)"/)?.[1]));
        document.documentElement.dataset.embeddedFonts = JSON.stringify(families.sort());
      }
      return svg;
    };
  });
  await page.goto("/");
  await expect(page.locator(".top-actions .primary")).toBeEnabled();
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出第 1 页", exact: true }).click();
  expect(await (await pending).failure()).toBeNull();
  await expect(page.locator("html")).toHaveAttribute("data-embedded-fonts", JSON.stringify(["Zhepage Han Sans Core", "Zhepage Han Serif Core"]));
  expect(requests).toHaveLength(2);
});

test("a slow transfer can be restarted without losing edits or downloading the ready face again", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("zhepage-guide-seen-v1", "1"));
  let serif = 0, sans = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/fonts/*.woff2", async route => {
    if (route.request().url().includes("serif")) {
      if (++serif === 1) await pending;
    } else sans++;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  try {
    await page.locator("#poster-title").fill("慢网下的修改");
    await expect(page.getByText("字体下载较慢，仍在加载")).toBeVisible();
    await page.getByRole("button", { name: "重新加载字体" }).click();
    await expect(page.locator(".top-actions .primary")).toBeEnabled();
    await expect(page.locator(".poster-grid")).toContainText("慢网下的修改");
    expect({ serif, sans }).toEqual({ serif: 2, sans: 1 });
  } finally {
    release();
  }
});

test("reconnecting during slow font loading does not report a failed replacement request", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("zhepage-guide-seen-v1", "1"));
  const held = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/fonts/*serif*.woff2", async route => {
    requests++;
    await held.promise;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  try {
    await expect(page.getByText("字体下载较慢，仍在加载")).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => requests).toBe(2);
    await expect(page.locator(".poster-font-loading[role=alert]")).toHaveCount(0);
    await expect(page.locator(".top-actions .primary")).toBeDisabled();
  } finally {
    held.resolve();
  }
  await expect(page.locator(".top-actions .primary")).toBeEnabled();
});
