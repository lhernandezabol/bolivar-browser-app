const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { IPC_CHANNELS } = require("../dist/types/ipc.js");

const dist = path.resolve(__dirname, "..", "dist");
const preloadPath = path.join(dist, "preload", "index.js");
const preloadSource = fs.readFileSync(preloadPath, "utf8");

test("sandboxed preload only requires Electron's supported built-in module", () => {
  const requiredModules = [
    ...preloadSource.matchAll(/require\(["']([^"']+)["']\)/g),
  ].map((match) => match[1]);

  assert.deepEqual(requiredModules, ["electron"]);
});

test("preload IPC channel literals match the shared main-process contract", () => {
  const declaration = preloadSource.match(/const IPC_CHANNELS = \{([\s\S]*?)\n\};/);
  assert.ok(declaration, "preload channel map should be compiled");

  const preloadChannels = Object.fromEntries(
    [...declaration[1].matchAll(/(\w+): "([^"]+)"/g)].map((match) => [
      match[1],
      match[2],
    ]),
  );
  assert.deepEqual(preloadChannels, IPC_CHANNELS);
});

test("sequential download actions are exposed through their shared IPC channels", () => {
  assert.equal(IPC_CHANNELS.downloadStart, "downloads:start");
  assert.equal(IPC_CHANNELS.downloadResume, "downloads:resume");
  assert.equal(IPC_CHANNELS.downloadStop, "downloads:stop");
  assert.match(
    preloadSource,
    /startDownload: \(config\) => electron_1\.ipcRenderer\.invoke\(IPC_CHANNELS\.downloadStart, config\)/,
  );
  assert.match(
    preloadSource,
    /resumeDownload: \(destination\) => electron_1\.ipcRenderer\.invoke\(IPC_CHANNELS\.downloadResume, destination\)/,
  );
  assert.match(
    preloadSource,
    /stopDownload: \(\) => electron_1\.ipcRenderer\.invoke\(IPC_CHANNELS\.downloadStop\)/,
  );
});

test("local renderer HTML references its compiled renderer script", () => {
  const htmlPath = path.join(dist, "renderer", "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const rendererPath = path.join(dist, "renderer", "renderer.js");

  assert.match(html, /<script src="\.\/renderer\.js" defer><\/script>/);
  assert.ok(fs.existsSync(rendererPath));
});

test("compiled renderer has no unresolved CommonJS references", () => {
  const rendererSource = fs.readFileSync(
    path.join(dist, "renderer", "renderer.js"),
    "utf8",
  );

  assert.match(rendererSource, /^\s*"use strict";\s*\(\(\) => \{/);
  assert.doesNotMatch(
    rendererSource,
    /Object\.defineProperty\(\s*exports\b|(?<![\w$.])module\s*\.\s*exports\b|(?<![\w$])exports\s*\.\s*[A-Za-z_$]|(?<![\w$])require\s*\(/,
  );
});
