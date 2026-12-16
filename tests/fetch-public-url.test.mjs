import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { fetchPublicUrl } from "../lib/shared/fetchPublicUrl.ts";

// Resolve the same server shim and extensionless TypeScript imports as vinext.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("vinext/shims/server", context);
    if (specifier.endsWith("/lib/shared/fetchPublicUrl")) return nextResolve(specifier + ".ts", context);
    return nextResolve(specifier, context);
  },
});
const { GET } = await import("../app/api/image/route.ts");
const { POST } = await import("../app/api/import/route.ts");
const { onRequestGet } = await import("../functions/api/image.ts");
const { onRequestPost } = await import("../functions/api/import.ts");
hooks.deregister();

const source = "https://news.example/start";
const redirect = (location, status = 302) => new Response(null, { status, headers: { location } });
const image = (size) => new Response(new Uint8Array(size), { headers: { "Content-Type": "image/png" } });
const article = (html) => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });

test("without redirects finalUrl preserves the supplied URL exactly", async (t) => {
  const url = "https://News.example:443";
  const response = article("ok");
  const fetch = t.mock.method(globalThis, "fetch", async () => response);
  const result = await fetchPublicUrl(url, "html");
  assert.equal(fetch.mock.calls[0].arguments[0], url);
  assert.equal(result.finalUrl, url);
  assert.equal(result.response, response);
});

test("the last redirect is validated before reporting the redirect limit", async (t) => {
  const queue = [];
  const fetch = t.mock.method(globalThis, "fetch", async () => queue.shift());
  for (const [last, message] of [
    [new Response(null, { status: 302 }), "无效跳转"],
    [redirect("http://localhost"), "不安全跳转"],
    [redirect("/next"), "跳转次数过多"],
  ]) {
    fetch.mock.resetCalls();
    queue.push(...Array.from({ length: 4 }, () => redirect("/next")), last);
    await assert.rejects(fetchPublicUrl(source, "image"), { message });
    assert.equal(fetch.mock.callCount(), 5);
  }
});

for (const [name, get, post] of [
  ["vinext", GET, POST],
  ["Pages", (request) => onRequestGet({ request }), (request) => onRequestPost({ request })],
]) {
  const getImage = (url) => get(new Request("https://app.example/api/image?url=" + encodeURIComponent(url)));
  const postArticle = (url) => post(new Request("https://app.example/api/import", {
    method: "POST", body: JSON.stringify({ url }),
  }));
  const articleCache = name === "Pages" ? "no-store" : null;

  async function checkError(response, status, error, cache = null) {
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.equal(response.headers.get("cache-control"), cache);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }

  test(name + " rejects invalid sources before fetching", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected request"));
    for (const url of [
      "", "invalid", "ftp://news.example", "http://localhost", "https://host.local", "http://host.internal",
      "http://[::1]", "http://0.0.0.0", "http://127.0.0.1", "http://10.1.2.3", "http://192.168.0.1",
      "http://169.254.0.1", "http://172.16.0.1", "http://172.31.0.1",
    ]) {
      await checkError(await getImage(url), 400, "无效图片地址");
      await checkError(await postArticle(url), 400, "请输入有效的公开文章地址", articleCache);
    }
    assert.equal(fetch.mock.callCount(), 0);
  });

  test(name + " follows four redirects with the original headers and resolves each relative location", async (t) => {
    const urls = [source, "http://cdn.example/a/b", "http://cdn.example/a/c", "http://cdn.example/d", "http://cdn.example/d?q=1"];
    const replies = (last) => [redirect(urls[1], 300), redirect("c"), redirect("../d", 307), redirect("?q=1", 399), last];
    const queue = [...replies(image(3)), ...replies(article("<p>正文</p>"))];
    const fetch = t.mock.method(globalThis, "fetch", async () => queue.shift());
    const picture = await getImage(source);
    assert.equal(picture.status, 200);
    assert.equal(picture.headers.get("content-type"), "image/png");
    assert.equal(picture.headers.get("cache-control"), "public, max-age=86400, s-maxage=604800");
    assert.equal(picture.headers.get("access-control-allow-origin"), name === "vinext" ? "*" : null);
    assert.equal((await picture.arrayBuffer()).byteLength, 3);
    const page = await postArticle(source);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), articleCache);
    assert.deepEqual(await page.json(), { html: "<p>正文</p>", finalUrl: urls[4] });
    const imageHeaders = { "User-Agent": "Mozilla/5.0", Accept: "image/*" };
    const htmlHeaders = {
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/138 Safari/537.36",
      Accept: "text/html,application/xhtml+xml",
    };
    assert.deepEqual(fetch.mock.calls.map((call) => call.arguments),
      [imageHeaders, htmlHeaders].flatMap((headers) => urls.map((url) => [url, { redirect: "manual", headers }])));
  });

  test(name + " stops before unsafe targets, missing locations and a fifth redirect", async (t) => {
    const queue = [];
    const fetch = t.mock.method(globalThis, "fetch", async () => queue.shift());
    for (const chain of [
      [redirect("/second"), redirect("//host.internal/path")],
      [new Response(null, { status: 301 })],
      Array.from({ length: 5 }, () => redirect("/loop")),
    ]) {
      fetch.mock.resetCalls();
      queue.push(...chain);
      await checkError(await getImage(source), 502, "图片读取失败");
      assert.equal(fetch.mock.callCount(), chain.length);
      queue.push(...chain);
      await checkError(await postArticle(source), 502, "暂时无法读取该文章，请尝试粘贴 HTML", articleCache);
      assert.equal(fetch.mock.callCount(), chain.length * 2);
    }
  });

  test(name + " preserves upstream errors, content type checks and byte limits", async (t) => {
    const maxImage = 10 * 1024 * 1024;
    const maxHtml = "文".repeat(2 * 1024 * 1024);
    const queue = [
      new Response(null, { status: 404 }), article("wrong type"), image(maxImage), image(maxImage + 1),
      new Response(null, { status: 404 }), image(1), article(maxHtml), article(maxHtml + "x"),
    ];
    t.mock.method(globalThis, "fetch", async () => queue.shift());
    await checkError(await getImage(source), 502, "图片读取失败");
    await checkError(await getImage(source), 502, "图片读取失败");
    assert.equal((await getImage(source)).status, 200);
    await checkError(await getImage(source), 413, "图片过大");
    await checkError(await postArticle(source), 502, "文章站点返回 404", articleCache);
    await checkError(await postArticle(source), 415, "这个地址不是可识别的网页文章", articleCache);
    assert.equal((await postArticle(source)).status, 200);
    await checkError(await postArticle(source), 413, "文章内容过大，请改用 HTML 粘贴", articleCache);
  });
}
