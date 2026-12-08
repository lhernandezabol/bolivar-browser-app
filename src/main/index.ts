import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  WebContents,
  WebContentsView,
} from "electron";
import path from "node:path";
import { APP_NAME, HOME_PAGE_FILE } from "../config/app-config";
import { SOURCE_VALIDATION_ADAPTERS } from "../config/source-validation-adapters";
import {
  IPC_CHANNELS,
  type ActionResult,
  type BrowserCommand,
  type BrowserLayout,
  type BrowserSnapshot,
  type DownloadConfig,
  type DownloadProgress,
} from "../types/ipc";
import { openSavedPagesFolder, saveCurrentPage } from "../services/save-page";
import {
  runSequentialDownload,
  type DownloadControl,
} from "../services/sequential-downloader";
import { registerSourceValidationAdapter } from "../services/validation-adapters";
import { fileURLToPath } from "node:url";

for (const { origin, adapter } of SOURCE_VALIDATION_ADAPTERS) {
  registerSourceValidationAdapter(origin, adapter);
}

let mainWindow: BrowserWindow | null = null;
let browserView: WebContentsView | null = null;
let activeDownload: DownloadControl | null = null;
let lastLayout: BrowserLayout = { top: 118, bottom: 32 };
const welcomePagePath = path.join(__dirname, "..", "renderer", HOME_PAGE_FILE);
app.setName(APP_NAME);

function currentWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

function currentWebContents(): WebContents | null {
  return browserView && !browserView.webContents.isDestroyed()
    ? browserView.webContents
    : null;
}

function notify(message: string): void {
  currentWindow()?.webContents.send(IPC_CHANNELS.notification, message);
}

function startDownload(
  contents: WebContents,
  request:
    | { mode: "start"; config: DownloadConfig }
    | { mode: "resume"; destination: string },
): ActionResult {
  if (activeDownload) {
    return { ok: false, message: "Ya hay una descarga automática en curso." };
  }
  const control: DownloadControl = { stopRequested: false };
  activeDownload = control;
  const complete = (result: ActionResult): void => {
    currentWindow()?.webContents.send(IPC_CHANNELS.downloadComplete, result);
    if (activeDownload === control) activeDownload = null;
  };
  void runSequentialDownload(
    contents,
    request,
    control,
    (progress: DownloadProgress) => {
      currentWindow()?.webContents.send(IPC_CHANNELS.downloadProgress, progress);
    },
  ).then(
    complete,
    (error: unknown) => {
      const message =
        error instanceof Error ? error.message : "Error desconocido durante la descarga.";
      complete({ ok: false, message });
    },
  );
  return { ok: true, message: "Descarga automática iniciada." };
}

function addressLabel(value: string): string {
  if (!value) return "[sin URL web: página local]";
  try {
    const url = new URL(value);
    return url.origin === "null"
      ? `${url.protocol}//${url.pathname}`
      : `${url.origin}${url.pathname}`;
  } catch {
    return `[dirección no válida; ${value.length} caracteres]`;
  }
}

function snapshot(
  contents: WebContents,
  navigationCommitted = false,
): BrowserSnapshot {
  const url = contents.getURL();
  return {
    url: url.startsWith("file:") ? "" : url,
    title: contents.getTitle() || APP_NAME,
    loading: contents.isLoading(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
    navigationCommitted,
  };
}

function publishState(contents: WebContents, navigationCommitted = false): void {
  const state = snapshot(contents, navigationCommitted);
  console.log("[Bolivar Browser][main] enviando estado al renderer", {
    address: addressLabel(state.url),
    loading: state.loading,
    navigationCommitted,
  });
  currentWindow()?.webContents.send(IPC_CHANNELS.state, state);
}

function isTrustedRenderer(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return (
    event.sender === currentWindow()?.webContents &&
    Boolean(event.senderFrame?.url.startsWith("file:"))
  );
}

function navigationError(error: unknown): ActionResult {
  const message =
    error instanceof Error ? error.message : "No se pudo iniciar la navegación.";
  return { ok: false, message };
}

function isDownloadConfig(value: unknown): value is DownloadConfig {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.urlTemplate === "string" &&
    typeof candidate.startPage === "number" &&
    typeof candidate.endPage === "number" &&
    typeof candidate.destination === "string"
  );
}

function normalizeAddress(input: string): string {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 4096) {
    throw new Error("Introduce una dirección válida.");
  }
  const url = new URL(/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Solo se permiten direcciones web HTTP y HTTPS.");
  }
  return url.toString();
}

function setBrowserBounds(layout = lastLayout): void {
  const window = currentWindow();
  const view = browserView;
  if (!window || !view) return;

  const [width, height] = window.getContentSize();
  const top = Math.max(0, Math.min(Math.round(layout.top), height));
  const bottom = Math.max(0, Math.min(Math.round(layout.bottom), height - top));
  view.setBounds({
    x: 0,
    y: top,
    width,
    height: Math.max(0, height - top - bottom),
  });
}

function attachBrowserListeners(contents: WebContents): void {
  contents.on("did-start-loading", () => {
    console.log("[Bolivar Browser][main] did-start-loading", {
      address: addressLabel(contents.getURL()),
    });
    publishState(contents);
  });
  contents.on("did-stop-loading", () => {
    console.log("[Bolivar Browser][main] did-stop-loading", {
      address: addressLabel(contents.getURL()),
    });
    publishState(contents);
  });
  contents.on("did-navigate", (_event, url) => {
    console.log("[Bolivar Browser][main] did-navigate confirmado", {
      address: addressLabel(url),
    });
    publishState(contents, true);
  });
  contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (!isMainFrame) return;
    console.log("[Bolivar Browser][main] did-navigate-in-page confirmado", {
      address: addressLabel(url),
    });
    publishState(contents, true);
  });
  contents.on("page-title-updated", () => publishState(contents));
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      notify(`No se pudo cargar la página: ${description} (${url})`);
    }
    publishState(contents);
  });
  contents.on("render-process-gone", (_event, details) => {
    notify(`El proceso de la página se cerró: ${details.reason}.`);
    publishState(contents);
  });
  contents.on("will-navigate", (event, url) => {
    try {
      const target = new URL(url);
      if (
        target.protocol === "http:" ||
        target.protocol === "https:" ||
        (target.protocol === "file:" && fileURLToPath(target) === welcomePagePath)
      ) {
        return;
      }
    } catch {
      // Invalid or unsupported targets are blocked below.
    }
    event.preventDefault();
    notify("Por seguridad, solo se permiten páginas web HTTP y HTTPS.");
  });
  contents.setWindowOpenHandler(({ url }) => {
    let allowed = url === "about:blank";
    try {
      const protocol = new URL(url).protocol;
      allowed = allowed || protocol === "http:" || protocol === "https:";
    } catch {
      allowed = false;
    }
    return { action: allowed ? "allow" : "deny" };
  });
  contents.on("did-create-window", (window) => {
    window.webContents.on("will-navigate", (event, url) => {
      let protocol = "";
      try {
        protocol = new URL(url).protocol;
      } catch {
        event.preventDefault();
        return;
      }
      if (protocol !== "http:" && protocol !== "https:") event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const protocol = new URL(url).protocol;
        return {
          action: protocol === "http:" || protocol === "https:" ? "allow" : "deny",
        };
      } catch {
        return { action: "deny" };
      }
    });
  });
}

function loadHomePage(): void {
  const contents = currentWebContents();
  if (!contents) return;
  void contents
    .loadFile(welcomePagePath)
    .catch((error: unknown) => {
      notify(`No se pudo abrir la página de bienvenida: ${String(error)}`);
    });
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.navigate, async (event, value: unknown) => {
    console.log("[Bolivar Browser][main] IPC browser:navigate recibido", {
      address: typeof value === "string" ? addressLabel(
        /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value) ? value : `https://${value}`,
      ) : `[tipo ${typeof value}]`,
    });
    if (!isTrustedRenderer(event)) {
      console.warn("[Bolivar Browser][main] IPC browser:navigate rechazado: renderer no confiable");
      return { ok: false, message: "Solicitud no autorizada." };
    }
    if (typeof value !== "string") {
      console.warn("[Bolivar Browser][main] IPC browser:navigate rechazado: la dirección no es texto");
      return { ok: false, message: "Dirección no válida." };
    }
    const contents = currentWebContents();
    if (!contents) {
      console.error("[Bolivar Browser][main] IPC recibido sin WebContentsView disponible");
      return { ok: false, message: "El navegador no está disponible." };
    }
    try {
      const url = normalizeAddress(value);
      console.log("[Bolivar Browser][main] ejecutando WebContentsView.webContents.loadURL", {
        address: addressLabel(url),
      });
      void contents.loadURL(url).then(
        () => console.log("[Bolivar Browser][main] loadURL resuelto", {
          address: addressLabel(contents.getURL()),
        }),
        (error: unknown) => console.error("[Bolivar Browser][main] loadURL rechazado", error),
      );
      return { ok: true };
    } catch (error) {
      console.error("[Bolivar Browser][main] no se pudo preparar la navegación", error);
      return navigationError(error);
    }
  });

  ipcMain.handle(IPC_CHANNELS.command, (event, command: unknown) => {
    if (!isTrustedRenderer(event)) return { ok: false, message: "Solicitud no autorizada." };
    const contents = currentWebContents();
    if (!contents) return { ok: false, message: "El navegador no está disponible." };
    const allowedCommands: BrowserCommand[] = [
      "back",
      "forward",
      "reload",
      "stop",
      "home",
    ];
    if (typeof command !== "string" || !allowedCommands.includes(command as BrowserCommand)) {
      return { ok: false, message: "Acción no válida." };
    }

    switch (command as BrowserCommand) {
      case "back":
        if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
        break;
      case "forward":
        if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
        break;
      case "reload":
        contents.reload();
        break;
      case "stop":
        contents.stop();
        break;
      case "home":
        loadHomePage();
        break;
    }
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.saveHtml, async (event) => {
    if (!isTrustedRenderer(event)) return { ok: false, message: "Solicitud no autorizada." };
    const window = currentWindow();
    const contents = currentWebContents();
    if (!window || !contents) return { ok: false, message: "El navegador no está disponible." };
    try {
      const result = await saveCurrentPage(contents, window);
      return result;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Error desconocido al guardar.";
      notify(`Error al guardar el HTML: ${message}`);
      return { ok: false, message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.downloadStart, (event, value: unknown) => {
    if (!isTrustedRenderer(event)) {
      return { ok: false, message: "Solicitud no autorizada." };
    }
    if (!isDownloadConfig(value)) {
      return { ok: false, message: "Los parámetros de descarga no son válidos." };
    }
    const contents = currentWebContents();
    if (!contents) {
      return { ok: false, message: "El navegador no está disponible." };
    }
    return startDownload(contents, {
      mode: "start",
      config: value,
    });
  });

  ipcMain.handle(IPC_CHANNELS.downloadResume, (event, value: unknown) => {
    if (!isTrustedRenderer(event)) {
      return { ok: false, message: "Solicitud no autorizada." };
    }
    if (typeof value !== "string" || !path.isAbsolute(value)) {
      return { ok: false, message: "Selecciona la carpeta del progreso que deseas reanudar." };
    }
    const contents = currentWebContents();
    if (!contents) {
      return { ok: false, message: "El navegador no está disponible." };
    }
    return startDownload(contents, { mode: "resume", destination: value });
  });

  ipcMain.handle(IPC_CHANNELS.downloadStop, (event) => {
    if (!isTrustedRenderer(event)) {
      return { ok: false, message: "Solicitud no autorizada." };
    }
    if (!activeDownload) {
      return { ok: false, message: "No hay una descarga automática en curso." };
    }
    activeDownload.stopRequested = true;
    activeDownload.stopCurrent?.();
    return { ok: true, message: "Deteniendo y guardando el progreso…" };
  });

  ipcMain.handle(IPC_CHANNELS.chooseDownloadFolder, async (event) => {
    if (!isTrustedRenderer(event)) return null;
    const window = currentWindow();
    if (!window) return null;
    const result = await dialog.showOpenDialog(window, {
      title: "Seleccionar carpeta de descarga",
      buttonLabel: "Usar esta carpeta",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  ipcMain.handle(IPC_CHANNELS.setBrowserViewVisible, (event, value: unknown) => {
    if (!isTrustedRenderer(event)) {
      return { ok: false, message: "Solicitud no autorizada." };
    }
    if (typeof value !== "boolean") {
      return { ok: false, message: "El estado de visibilidad no es válido." };
    }
    const view = browserView;
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: "La vista del navegador no está disponible." };
    }
    view.setVisible(value);
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.openSavedFolder, async (event) => {
    if (!isTrustedRenderer(event)) return { ok: false, message: "Solicitud no autorizada." };
    const window = currentWindow();
    if (!window) return { ok: false, message: "La ventana no está disponible." };
    try {
      const result = await openSavedPagesFolder(window);
      return result;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "No se pudo abrir la carpeta.";
      notify(message);
      return { ok: false, message };
    }
  });

  ipcMain.on(IPC_CHANNELS.setLayout, (event, value: unknown) => {
    if (!isTrustedRenderer(event) || !value || typeof value !== "object") return;
    const layout = value as Partial<BrowserLayout>;
    if (
      typeof layout.top !== "number" ||
      !Number.isFinite(layout.top) ||
      typeof layout.bottom !== "number" ||
      !Number.isFinite(layout.bottom)
    ) {
      return;
    }
    lastLayout = { top: layout.top, bottom: layout.bottom };
    setBrowserBounds();
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    title: APP_NAME,
    backgroundColor: "#f4f7fb",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  browserView = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow.contentView.addChildView(browserView);
  attachBrowserListeners(browserView.webContents);
  setBrowserBounds();

  mainWindow.on("resize", () => setBrowserBounds());
  mainWindow.on("closed", () => {
    if (activeDownload) {
      activeDownload.stopRequested = true;
      activeDownload.stopCurrent?.();
    }
    const contents = currentWebContents();
    if (contents) contents.close();
    browserView = null;
    mainWindow = null;
  });
  mainWindow.webContents.on("did-finish-load", () => {
    console.log("[Bolivar Browser][main] interfaz local did-finish-load", {
      url: mainWindow?.webContents.getURL(),
    });
    const contents = currentWebContents();
    if (contents) publishState(contents);
    setBrowserBounds();
  });
  mainWindow.webContents.on(
    "console-message",
    (details) => {
      console.log("[Bolivar Browser][renderer console]", {
        level: details.level,
        message: details.message,
        line: details.lineNumber,
        sourceId: details.sourceId,
      });
    },
  );
  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      console.error("[Bolivar Browser][main] falló la carga de la interfaz", {
        errorCode,
        errorDescription,
        validatedURL,
        isMainFrame,
      });
    },
  );
  void mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  loadHomePage();
}

registerIpcHandlers();

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
