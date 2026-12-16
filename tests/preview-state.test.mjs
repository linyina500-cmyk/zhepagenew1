import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { installDom, loadDomModule } from "./helpers/load-dom-module.mjs";

function pausePagination(context, act) {
  const timers = new Map();
  const schedule = window.setTimeout.bind(window), cancel = window.clearTimeout.bind(window);
  const setTimer = context.mock.method(window, "setTimeout", (callback, delay, ...args) => {
    if (delay !== 160 && delay !== 320) return schedule(callback, delay, ...args);
    const timer = schedule(() => {}, 60_000);
    timers.set(timer, () => callback(...args));
    return timer;
  });
  const clearTimer = context.mock.method(window, "clearTimeout", (timer) => {
    timers.delete(timer);
    cancel(timer);
  });
  return async () => {
    assert.ok(timers.size, "a real pagination update must be pending before release");
    setTimer.mock.restore(); clearTimer.mock.restore();
    await act(async () => {
      for (const [timer, callback] of timers) { cancel(timer); callback(); }
      timers.clear();
    });
  };
}

test("preview updates retain the current page, clear failed results, and prevent outdated downloads", { timeout: 20_000 }, async (context) => {
  const dom = installDom();
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, "Image", { configurable: true, value: dom.window.Image });
  const pagePath = fileURLToPath(new URL("../app/page.tsx", import.meta.url));
  const nativeRequire = createRequire(pagePath);
  const React = nativeRequire("react");
  const { createRoot } = nativeRequire("react-dom/client");
  const { act } = React;

  const scrollTargets = [];
  dom.window.HTMLElement.prototype.scrollIntoView = function () { scrollTargets.push(this); };
  window.localStorage.setItem("zhepage-guide-seen-v1", "1");
  let failPagination = false;
  let editorProps;
  let holdImage = false;
  let resolveImage;
  let holdZip = false;
  let resolveZip;
  let downloads = 0;
  context.mock.method(URL, "createObjectURL", () => "blob:preview-state-test");
  context.mock.method(URL, "revokeObjectURL", () => {});
  context.mock.method(dom.window.HTMLAnchorElement.prototype, "click", () => { downloads += 1; });

  // Keep the real page component and React state/effects. Control pagination
  // failures and export completion without depending on browser geometry,
  // external fonts, network requests, or actual image/ZIP generation.
  function Editor(props) {
    editorProps = props;
    // eslint-disable-next-line react/prop-types -- The stub receives the real editor's typed props.
    return React.createElement("div", { "data-test-editor": true }, props.html);
  }
  const fontsReady = Promise.withResolvers();
  const firstEmbed = Promise.withResolvers();
  const fontModule = {
    POSTER_FAMILIES: loadDomModule("lib/export/posterFonts.ts").POSTER_FAMILIES,
    loadPosterFonts: context.mock.fn(() => fontsReady.promise),
    embedPosterFonts: context.mock.fn(() => firstEmbed.promise),
  };
  const imageModule = {
    toBlob: context.mock.fn(() => holdImage
      ? new Promise((resolve) => { resolveImage = resolve; })
      : Promise.resolve(new Blob(["image"]))),
  };
  class JSZip {
    file() {}
    generateAsync() {
      return holdZip
        ? new Promise((resolve) => { resolveZip = resolve; })
        : Promise.resolve(new Blob(["zip"]));
    }
  }
  const require = (specifier) => {
    if (specifier === "../lib/export/posterFonts") return fontModule;
    if (specifier === "./components/UnifiedColorPopover") return { __esModule: true, default: () => null };
    if (specifier === "./components/PosterCover") return loadDomModule("app/components/PosterCover.tsx");
    if (specifier === "./components/ZhepageEditor") return { __esModule: true, default: Editor };
    if (specifier === "./hooks/usePosterExport") {
      const hookPath = resolve(dirname(pagePath), "hooks/usePosterExport.ts");
      return loadUiModule(hookPath, (dependency) => {
        if (dependency === "../../lib/export/posterFonts") return fontModule;
        return dependency.startsWith("../../lib/")
          ? loadDomModule(`${resolve(dirname(hookPath), dependency)}.ts`)
          : require(dependency);
      });
    }
    if (specifier === "../lib/pagination/paginateArticle") return {
      paginateArticle: (html) => {
        if (failPagination) throw new Error("分页保真检查失败：span[style] 的颜色或强调样式未完整继承");
        const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
        const pages = Array.from({ length: 7 }, (_, index) => {
          const paragraph = document.createElement("p");
          paragraph.textContent = `${index + 1}:${text}`;
          return paragraph.outerHTML;
        });
        return { pages, usage: Array(7).fill(0.95) };
      },
    };
    if (specifier === "html-to-image") return imageModule;
    if (specifier === "jszip") return { __esModule: true, default: JSZip };
    if (specifier.startsWith("../lib/")) return loadDomModule(`${resolve(dirname(pagePath), specifier)}.ts`);
    return nativeRequire(specifier);
  };
  function loadUiModule(filename, requireDependency = require) {
    const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      fileName: filename,
    });
    const loadedModule = { exports: {} };
    new Function("require", "module", "exports", outputText)(requireDependency, loadedModule, loadedModule.exports);
    return loadedModule.exports;
  }
  const loaded = { exports: loadUiModule(pagePath) };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const bulkExport = () => document.querySelector(".top-actions .primary");
  const click = async (button) => {
    assert.ok(button, "the expected action must be visible");
    await act(async () => { button.click(); });
  };
  const changeArticle = async (html) => act(async () => { editorProps.onChange(html); });
  const waitFor = async (predicate, description) => {
    const deadline = Date.now() + 4_000;
    while (!predicate() && Date.now() < deadline) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
    assert.ok(predicate(), description);
  };

  try {
    await act(async () => { root.render(React.createElement(loaded.exports.default)); });
    await waitFor(() => editorProps && fontModule.loadPosterFonts.mock.callCount(), "editing is available while fonts load");
    await changeArticle("<p>字体加载时也可以编辑。</p>");
    assert.match(document.querySelector("[data-test-editor]").textContent, /字体加载时也可以编辑/);
    assert.equal(bulkExport().disabled, true);
    assert.equal(document.querySelectorAll(".content-page").length, 0);
    await act(async () => { fontsReady.resolve(); });
    await waitFor(() => !bulkExport().disabled, "initial pagination finishes with poster fonts");
    assert.match(document.querySelector(".content-page").textContent, /字体加载时也可以编辑/);
    assert.match(bulkExport().textContent, /批量导出 7 张/);
    assert.equal(document.querySelectorAll(".content-page").length, 4);

    // Explicit navigation can expand the preview; subsequent ordinary edits
    // must retain its nodes and fixed-height page boxes instead of collapsing
    // the document and implicitly moving the reader back toward the top.
    await click(document.querySelectorAll(".preview-page-jump button")[5]);
    await waitFor(() => scrollTargets.length === 1, "explicit navigation scrolls to the selected page");
    const previousPages = [...document.querySelectorAll(".content-page")];
    const previousGrid = document.querySelector(".poster-grid");
    const previousPageHeight = previousGrid.style.getPropertyValue("--page-height");
    assert.equal(previousPages.length, 7);
    assert.equal(document.querySelector(".preview-pager b").textContent, "6 / 7");
    assert.equal(scrollTargets[0], previousPages[5].closest(".poster-wrap"));

    // Assertions about retained pages must run before the replacement is allowed
    // to complete, regardless of scheduler pressure from other unit test files.
    const finishOrdinaryPagination = pausePagination(context, act);
    await changeArticle("<p>普通编辑正文。</p>");
    assert.equal(bulkExport().disabled, true);
    assert.equal(document.querySelector(".poster-grid"), previousGrid);
    assert.equal(previousGrid.getAttribute("aria-busy"), "true");
    assert.equal(previousGrid.style.getPropertyValue("--page-height"), previousPageHeight);
    assert.equal(document.querySelectorAll(".content-page").length, previousPages.length);
    previousPages.forEach((page, index) => assert.equal(document.querySelectorAll(".content-page")[index], page));
    assert.ok([...document.querySelectorAll(".content-page .page-export")].every((button) => button.disabled));
    assert.equal(document.querySelector(".preview-pager b").textContent, "6 / 7");
    assert.match(document.querySelector(".workspace-heading").textContent, /预览更新中/);
    assert.equal(document.querySelector(".preview-workspace .poster-font-loading"), null, "updates must not insert a tall loading panel above retained pages");
    await finishOrdinaryPagination();
    await waitFor(() => !bulkExport().disabled, "ordinary editing refreshes the retained preview");
    assert.equal(document.querySelectorAll(".content-page").length, 7);
    assert.equal(document.querySelector(".preview-pager b").textContent, "6 / 7");
    assert.equal(document.querySelectorAll(".content-page")[5], previousPages[5]);
    assert.match(previousPages[5].textContent, /普通编辑正文/);
    assert.equal(scrollTargets.length, 1, "ordinary editing must not request a scroll");

    failPagination = true;
    const finishFailedPagination = pausePagination(context, act);
    await changeArticle("<p>最新编辑正文。</p>");
    assert.equal(bulkExport().disabled, true);
    assert.match(bulkExport().textContent, /正在排版/);
    assert.equal(document.querySelectorAll(".content-page").length, 7);
    assert.equal(document.querySelectorAll(".content-page")[5], previousPages[5]);
    await finishFailedPagination();
    await waitFor(() => document.querySelector(".preview-workspace").textContent.includes("当前内容排版失败"), "the pagination failure is shown");
    assert.equal(document.querySelectorAll(".content-page").length, 0);
    assert.match(document.querySelector("[data-test-editor]").textContent, /最新编辑正文/);
    assert.equal(bulkExport().disabled, true);

    failPagination = false;
    await click([...document.querySelectorAll("button")].find((button) => button.textContent === "重新排版"));
    await waitFor(() => !bulkExport().disabled, "retry restores the preview and export");
    assert.match(document.querySelector(".content-page").textContent, /最新编辑正文/);
    assert.match(document.querySelector(".status-pill").textContent, /排版已恢复/);

    await click(document.querySelector(".content-page .page-export"));
    await waitFor(() => fontModule.embedPosterFonts.mock.callCount(), "export begins embedding fonts");
    await changeArticle("<p>嵌入字体时又修改正文。</p>");
    await act(async () => { firstEmbed.resolve("embedded-poster-fonts"); });
    assert.equal(imageModule.toBlob.mock.callCount(), 0, "stale font preparation must not start image conversion");
    assert.equal(downloads, 0);
    assert.match(document.querySelector(".status-pill").textContent, /已停止本次导出/);
    await waitFor(() => !bulkExport().disabled, "editing during font embedding finishes paginating");

    holdImage = true;
    await click(document.querySelector(".content-page .page-export"));
    await waitFor(() => resolveImage, "single-page conversion starts");
    await changeArticle("<p>导出过程中又修改正文。</p>");
    await act(async () => { resolveImage(new Blob(["image"])); });
    assert.equal(downloads, 0, "an outdated PNG must not download");
    assert.match(document.querySelector(".status-pill").textContent, /已停止本次导出/);

    holdImage = false;
    await waitFor(() => !bulkExport().disabled, "the edited content finishes paginating");
    holdZip = true;
    await click(bulkExport());
    await waitFor(() => resolveZip, "all pages render and batch compression starts");
    await changeArticle("<p>压缩过程中再次修改正文。</p>");
    await act(async () => { resolveZip(new Blob(["zip"])); });
    assert.equal(downloads, 0, "an outdated ZIP must not download");
    assert.match(document.querySelector(".status-pill").textContent, /已停止本次导出/);

    holdZip = false;
    await waitFor(() => !bulkExport().disabled, "the latest content is ready to export");
    await click(document.querySelector(".content-page .page-export"));
    await waitFor(() => downloads > 0, "a stable completed preview can still download");
    assert.equal(downloads, 1);

    // The page must pass the response's redirected URL to article extraction;
    // resolving against the editor's own URL would break relative image paths.
    const importRequests = [];
    context.mock.method(globalThis, "fetch", async (url, options) => {
      importRequests.push({ url, options });
      return {
        ok: true,
        json: async () => ({
          html: '<article><h1>跳转后的文章</h1><p>来自重定向页面的正文。</p><img src="charts/cash.png"></article>',
          finalUrl: "https://redirected.example.com/reports/article.html",
        }),
      };
    });
    await click(document.querySelector(".import-trigger"));
    await click(document.querySelector(".import-modal-actions .primary"));
    await waitFor(() => !document.querySelector(".import-modal"), "a successful URL import closes the dialog");
    assert.equal(importRequests.length, 1);
    assert.equal(importRequests[0].url, "/api/import");
    const importedImage = new DOMParser().parseFromString(editorProps.html, "text/html").querySelector("img");
    assert.ok(importedImage, "the imported image remains in the editor content");
    assert.equal(new URL(importedImage.getAttribute("src"), window.location.href).searchParams.get("url"),
      "https://redirected.example.com/reports/charts/cash.png");
    await waitFor(() => !bulkExport().disabled, "the redirected article finishes pagination");
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    if (previousImage) Object.defineProperty(globalThis, "Image", previousImage);
    else delete globalThis.Image;
  }
});
