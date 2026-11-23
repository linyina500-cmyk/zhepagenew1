import { expect, test } from "@playwright/test";

test("a failed poster font leaves the restored draft intact and never exports fallback pagination", async ({ page }) => {
  await page.addInitScript(() => {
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

  await page.unroute(serifFonts);
  await page.reload();
  await expect(page.getByRole("button", { name: /批量导出/ })).toBeEnabled();
  await expect(preview.locator(".article-flow")).toContainText("字体失败不会覆盖此测试稿件。");
});

test("common drafts load only the core fonts; an uncommon glyph uses the original complete faces", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("zhepage-guide-seen-v1", "1");
    const key = "zhepage-workspace-v2";
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, JSON.stringify({
      version: 2, title: "长鑫科技", titleFont: "sans", bodyFont: "sans",
      articleHtml: "<h2>核对分页</h2><p>常用字可以快速加载。字体应随稿件内容选择。</p>",
    }));
  });
  const loadedFamilies = () => page.evaluate(() =>
    [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family),
  );
  const exportButton = page.getByRole("button", { name: /批量导出/ });
  await page.goto("/");
  await expect(exportButton).toBeEnabled();
  expect(await loadedFamilies()).toEqual(expect.arrayContaining(["Zhepage Han Serif Core", "Zhepage Han Sans Core"]));
  expect((await loadedFamilies()).some((name) => name.includes("Source Han"))).toBe(false);
  await page.getByLabel("醒目标题", { exact: true }).fill("长鑫科技与龘");
  await expect(page.locator(".poster-grid")).toContainText("长鑫科技与龘");
  await expect(exportButton).toBeEnabled();
  expect(await loadedFamilies()).toEqual(expect.arrayContaining(["Zhepage Source Han Serif", "Zhepage Source Han Sans"]));
});
