import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NODE_VERSION, PACKAGES, PUBLIC_FILES, RUNTIMES, downloadVerified, launcher } from "../build/pack-local-sync.mjs";
import { localPaths } from "../server/wechat/local-paths.mjs";

test("Mac smoke test refuses a stopped installation or existing login item before opening the ZIP", { skip: process.platform !== "darwin" }, async t => {
  const home = await mkdtemp(join(tmpdir(), "zhepage-mac-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { privateDir, label } = localPaths({ home, installed: true });
  const assertProtected = () => {
    const result = spawnSync(process.execPath, ["build/test-local-sync-package.mjs", join(home, "missing.zip")], {
      env: { ...process.env, HOME: home }, encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Existing Mac helper installation detected/);
  };
  const agents = join(home, "Library/LaunchAgents");
  await mkdir(agents, { recursive: true });
  const plist = join(agents, `${label}.plist`);
  await writeFile(plist, "original");
  assertProtected();
  assert.equal(await readFile(plist, "utf8"), "original");
  await rm(plist);
  await mkdir(privateDir, { recursive: true });
  assertProtected();
});

test("distribution has only two choices and Mac bundles both chip types", () => {
  assert.deepEqual(Object.keys(PACKAGES).sort(), ["macos", "windows-x64"]);
  assert.deepEqual(PACKAGES.macos.runtimes, ["darwin-arm64", "darwin-x64"]);
  assert.deepEqual(PACKAGES["windows-x64"].runtimes, ["win-x64"]);
  assert.match(NODE_VERSION, /^v24\.\d+\.\d+$/);
  for (const runtime of Object.values(RUNTIMES)) assert.match(runtime.sha256, /^[a-f0-9]{64}$/);
});

test("public runtime allowlist cannot include a private directory or environment file", () => {
  assert.equal(new Set(PUBLIC_FILES).size, PUBLIC_FILES.length);
  for (const file of PUBLIC_FILES) {
    assert.match(file, /^(server\/(wechat|xiaohongshu)|lib\/wechat)\/[\w.-]+\.mjs$/);
    assert.doesNotMatch(file, /(^|\/)(\.env|\.git|\.wechat|config|jobs\/|browser-profile)/);
  }
  assert.ok(PUBLIC_FILES.includes("server/wechat/local-paths.mjs"));
  assert.ok(PUBLIC_FILES.includes("server/wechat/local-windows.mjs"));
});

test("runtime integrity rejects a bad download and rechecks cached bytes without fetching", async (t) => {
  const cache = await mkdtemp(join(tmpdir(), "zhepage-package-"));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const path = join(cache, "runtime.zip");
  const url = "https://example.invalid/runtime.zip";
  const sha256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("tampered"));
  await assert.rejects(downloadVerified(url, path, sha256), /下载文件校验失败/);
  assert.deepEqual(await readdir(cache), []);

  fetch.mock.mockImplementation(async () => new Response("hello"));
  assert.equal(await downloadVerified(url, path, sha256), path);
  assert.equal(await readFile(path, "utf8"), "hello");
  await writeFile(path, "tampered");
  await assert.rejects(downloadVerified(url, path, sha256), /缓存文件校验失败/);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(await readFile(path, "utf8"), "tampered");
});

test("Windows launcher uses only bundled Node and quotes paths with spaces", () => {
  const value = launcher("windows-x64", "start");
  assert.ok(value.includes('"%~dp0runtime\\node.exe" "%~dp0server\\wechat\\local-control.mjs" start --installed'));
  assert.ok(value.includes("pause\r\n"));
  assert.doesNotMatch(value, /taskkill|start \/b|npm|npx|powershell|ExecutionPolicy/);
  assert.equal(value.replaceAll("\r\n", "").includes("\n"), false);
});

test("Mac launcher chooses matching bundled Node and installed user directory", () => {
  const value = launcher("macos", "start");
  assert.ok(value.includes('arm64) helper_node="runtime/darwin-arm64/bin/node"'));
  assert.ok(value.includes('x86_64) helper_node="runtime/darwin-x64/bin/node"'));
  assert.ok(value.includes('"$helper_node" server/wechat/local-control.mjs start --installed'));
  assert.doesNotMatch(value, /brew|npm|npx|xattr|sudo/);
});

test("package copy instructions do not ask users to provide configuration or tokens", async () => {
  const text = await readFile(new URL("../build/local-sync-package-readme.txt", import.meta.url), "utf8");
  assert.match(text, /不需要填写或上传配置文件/);
  assert.match(text, /Windows 10 \/ 11/);
  assert.match(text, /保持助手窗口打开/);
});
