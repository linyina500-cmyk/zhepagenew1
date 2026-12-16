import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import test from "node:test";
import { installDom, loadDomModule } from "./helpers/load-dom-module.mjs";

const { POSTER_FAMILIES, loadPosterFonts, embedPosterFonts } = loadDomModule("lib/export/posterFonts.ts");

function installFonts(t) {
  const dom = installDom();
  const registered = [];
  document.fonts = { add: (face) => registered.push(face) };
  const original = { FileReader: globalThis.FileReader, FontFace: globalThis.FontFace };
  const urls = t.mock.method(URL, "createObjectURL");
  globalThis.FileReader = class {
    static LOADING = 1;
    async readAsDataURL(blob) {
      this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}`;
      this.onloadend();
    }
  };
  globalThis.FontFace = class {
    constructor(family, source, options) {
      const url = source.match(/^url\("([^"]+)"\) format\("woff2"\)$/)?.[1];
      const blob = resolveObjectURL(url);
      assert.equal(blob.type, "font/woff2");
      Object.assign(this, { family, blob, options });
    }
    async load() {
      this.bytes = await this.blob.arrayBuffer();
      if (!this.bytes.byteLength) throw new Error("corrupt font");
      return this;
    }
  };
  t.after(() => {
    Object.assign(globalThis, original);
    dom.window.close();
    for (const { result } of urls.mock.calls) assert.equal(resolveObjectURL(result), undefined);
  });
  return registered;
}

test("export refuses unrelated or approximate family names", async () => {
  await assert.rejects(embedPosterFonts(["serif", "Source Han Sans SC", "Zhepage Han Serif Core Extra"]), /思源字体/);
});

test("preview registers each core face once and export lazily embeds the same bytes per family", async (t) => {
  const registered = installFonts(t);
  const { sans, serif } = POSTER_FAMILIES.core;
  const fetchFont = t.mock.method(globalThis, "fetch", async (url) => new Response(url));
  const read = t.mock.method(FileReader.prototype, "readAsDataURL");
  await Promise.all([loadPosterFonts("core"), loadPosterFonts("core")]);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(fetchFont.mock.callCount(), 2);
  assert.deepEqual(registered.map((face) => face.family).sort(), [sans, serif]);
  for (const face of registered) {
    assert.equal(face.options.weight, "200 900");
    assert.match(new TextDecoder().decode(face.bytes), /^\/fonts\/zhepage-han-\w+-core-\w+\.woff2$/);
  }

  const [one, both] = await Promise.all([
    embedPosterFonts([sans, "sans-serif", sans]), embedPosterFonts([serif, sans]),
  ]);
  assert.ok(one.includes(sans) && !one.includes(serif));
  assert.ok(both.includes(sans) && both.includes(serif));
  for (const face of registered) {
    assert.ok(both.includes(`data:font/woff2;base64,${Buffer.from(face.bytes).toString("base64")}`));
  }
  assert.equal(await embedPosterFonts([sans]), one);
  assert.equal(read.mock.callCount(), 2);
  assert.equal(fetchFont.mock.callCount(), 2);
  assert.equal(registered.length, 2);
});

test("failures reload only the failed supplement, late decodes never register, and encoding can retry locally", async (t) => {
  const registered = installFonts(t);
  const { sans, serif } = POSTER_FAMILIES.S01;
  const { S01 } = loadDomModule("lib/export/posterPacks.ts").posterPacks;
  const fetchFont = t.mock.method(globalThis, "fetch", async (url) => new Response(url));
  fetchFont.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
  await assert.rejects(loadPosterFonts("S01"), /404/);
  fetchFont.mock.mockImplementationOnce(async () => { throw new Error("offline"); });
  await assert.rejects(loadPosterFonts("S01"), /offline/);
  fetchFont.mock.mockImplementationOnce(async () => new Response(null));
  await assert.rejects(loadPosterFonts("S01"), /corrupt font/);
  assert.deepEqual(registered.map((face) => face.family), [serif]);

  const delayed = Promise.withResolvers();
  const load = t.mock.method(FontFace.prototype, "load", () => delayed.promise);
  const schedule = window.setTimeout.bind(window);
  const timer = t.mock.method(window, "setTimeout", (fn) => schedule(fn, 0));
  await assert.rejects(loadPosterFonts("S01"), /超时/);
  assert.equal(timer.mock.calls[0].arguments[1], 120_000);
  assert.ok(fetchFont.mock.calls.at(-1).arguments[1].signal.aborted);
  timer.mock.restore();
  load.mock.restore();
  await loadPosterFonts("S01");
  delayed.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(registered.map((face) => face.family), [serif, sans]);
  const requests = fetchFont.mock.calls.map(({ arguments: [url, options] }) => [url, options.cache]);
  assert.deepEqual(requests, [
    ["/fonts/" + S01.sans, "force-cache"],
    ["/fonts/" + S01.serif, "force-cache"],
    ...Array(4).fill(["/fonts/" + S01.sans, "reload"]),
  ]);

  const read = t.mock.method(FileReader.prototype, "readAsDataURL", () => {});
  const fastTimer = t.mock.method(window, "setTimeout", (fn) => schedule(fn, 0));
  await assert.rejects(embedPosterFonts([sans]), /超时/);
  fastTimer.mock.restore();
  read.mock.restore();
  assert.ok((await embedPosterFonts([sans])).includes(sans));
  assert.equal(fetchFont.mock.callCount(), requests.length);
});
