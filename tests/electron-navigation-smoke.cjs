const assert = require("node:assert/strict");
const { app, BrowserWindow, WebContentsView } = require("electron");

app.commandLine.appendSwitch("headless");
require("../dist/main/index.js");

async function waitForRenderer(window) {
  if (!window.webContents.isLoading() && window.webContents.getURL()) return;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Renderer local no terminó de cargar.")), 15000);
    window.webContents.once("did-finish-load", () => {
      clearTimeout(timeout);
      resolve();
    });
    window.webContents.once("did-fail-load", (_event, code, description) => {
      clearTimeout(timeout);
      reject(new Error(`Falló el renderer local (${code}): ${description}`));
    });
  });
}

async function runNavigationSmokeTest() {
  let window;
  try {
    await app.whenReady();
    window = BrowserWindow.getAllWindows()[0];
    assert.ok(window, "La aplicación debe crear su ventana principal.");
    window.hide();
    await waitForRenderer(window);

    const bridgeAvailable = await window.webContents.executeJavaScript(
      'typeof window.bolivarBrowser === "object" && typeof document.querySelector("#address-form") === "object"',
    );
    assert.equal(bridgeAvailable, true, "El renderer y el preload deben inicializarse.");

    const browserView = window.contentView.children.find(
      (child) => child instanceof WebContentsView,
    );
    assert.ok(browserView, "La ventana principal debe contener un WebContentsView.");

    const navigation = new Promise((resolve, reject) => {
      const contents = browserView.webContents;
      let committedUrl = "";
      let finished = false;
      const cleanup = () => {
        clearTimeout(timeout);
        contents.removeListener("did-navigate", onNavigate);
        contents.removeListener("did-finish-load", onFinish);
        contents.removeListener("did-fail-load", onFail);
      };
      const finishIfReady = () => {
        if (!committedUrl || !finished) return;
        cleanup();
        resolve(committedUrl);
      };
      const onNavigate = (_event, url) => {
        if (new URL(url).hostname !== "example.com") return;
        committedUrl = url;
        finishIfReady();
      };
      const onFinish = () => {
        if (new URL(contents.getURL()).hostname !== "example.com") return;
        finished = true;
        finishIfReady();
      };
      const onFail = (_event, code, description, url, isMainFrame) => {
        if (!isMainFrame || !url.includes("example.com") || code === -3) return;
        cleanup();
        reject(new Error(`Falló example.com (${code}): ${description}`));
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("No se completó did-navigate/did-finish-load para example.com."));
      }, 30000);
      contents.on("did-navigate", onNavigate);
      contents.on("did-finish-load", onFinish);
      contents.on("did-fail-load", onFail);
    });

    const submitResult = await window.webContents.executeJavaScript(`
      (() => {
        const input = document.querySelector("#address-input");
        const form = document.querySelector("#address-form");
        input.value = "https://example.com";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const event = new Event("submit", { bubbles: true, cancelable: true });
        form.dispatchEvent(event);
        return { defaultPrevented: event.defaultPrevented, value: input.value };
      })()
    `);
    assert.equal(submitResult.value, "https://example.com");
    assert.equal(submitResult.defaultPrevented, true, "El submit debe prevenir la navegación del formulario.");

    const navigatedUrl = await navigation;
    assert.equal(new URL(navigatedUrl).hostname, "example.com");
    console.log(`[smoke] renderer → preload → IPC → WebContentsView → did-navigate: ${navigatedUrl}`);
  } catch (error) {
    console.error("[smoke] Falló la prueba de navegación Electron:", error);
    process.exitCode = 1;
  } finally {
    for (const appWindow of BrowserWindow.getAllWindows()) appWindow.destroy();
    app.quit();
  }
}

void runNavigationSmokeTest();
