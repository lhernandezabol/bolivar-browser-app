import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { WebContents } from "electron";
import type {
  ActionResult,
  DownloadConfig,
  DownloadProgress,
  DownloadState,
} from "../types/ipc";
import { getAuthorizedDownloadOrigins } from "../config/download-origins";
import { captureHtmlDocument } from "./save-page";
import {
  resolveSourceValidationAdapter,
  type SourceValidationAdapter,
} from "./validation-adapters";

interface SavedFileRecord {
  url: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
}

interface PersistentProgress {
  version: 1;
  urlTemplate: string;
  origin: string;
  startPage: number;
  endPage: number;
  destination: string;
  currentPage: number;
  currentDetailId: string;
  state: DownloadState;
  message: string;
  listings: Record<string, SavedFileRecord>;
  details: Record<string, SavedFileRecord>;
  updatedAt: string;
}

export interface DownloadControl {
  stopRequested: boolean;
  stopCurrent?: () => void;
}

const PROGRESS_RELATIVE_PATH = path.join("control", "progreso.json");
const MAX_PAGE_RANGE = 10_000;
const MAX_HTML_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_HTML_BYTES = 512 * 1024 * 1024;
const MIN_REQUEST_INTERVAL_MS = 1000;

const PAGE_CHALLENGE_SCRIPT = `(() => {
  const text = ((document.title || "") + " " + (document.body?.innerText || "")).slice(0, 50000);
  const challengeElement = document.querySelector(
    'iframe[src*="captcha" i], [id*="captcha" i], [class*="captcha" i]'
  );
  const challengeText = /captcha|verify (that )?you are (a )?human|human verification|access denied|automated access|unusual traffic|too many requests|temporarily blocked|security check/i;
  return challengeElement || challengeText.test(text)
    ? "Posible CAPTCHA o restricción de acceso."
    : "";
})()`;

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function parseAuthorizedTemplate(template: string): URL {
  if ((template.match(/\{page\}/g) ?? []).length !== 1) {
    throw new Error("La URL del listado debe incluir exactamente un marcador {page}.");
  }
  let url: URL;
  try {
    url = new URL(template.replace("{page}", "1"));
  } catch {
    throw new Error("La plantilla de URL del listado no es válida.");
  }
  const isHttpLoopback = url.protocol === "http:" && isLoopbackHost(url.hostname);
  if (
    (!isHttpLoopback && !getAuthorizedDownloadOrigins().has(url.origin)) ||
    url.username ||
    url.password
  ) {
    throw new Error(
      `El origen ${url.origin} no está autorizado para descargas automáticas. Configura BOLIVAR_BROWSER_AUTHORIZED_DOWNLOAD_ORIGINS con los orígenes exactos separados por comas.`,
    );
  }
  return url;
}

function validateConfig(config: DownloadConfig): {
  origin: string;
  destination: string;
} {
  if (!config || typeof config !== "object") {
    throw new Error("Faltan los parámetros de descarga.");
  }
  if (
    !Number.isSafeInteger(config.startPage) ||
    !Number.isSafeInteger(config.endPage) ||
    config.startPage < 1 ||
    config.endPage < config.startPage ||
    config.endPage - config.startPage + 1 > MAX_PAGE_RANGE
  ) {
    throw new Error(`El rango de páginas no es válido (máximo ${MAX_PAGE_RANGE}).`);
  }
  const url = parseAuthorizedTemplate(config.urlTemplate);
  if (
    typeof config.destination !== "string" ||
    !path.isAbsolute(config.destination)
  ) {
    throw new Error("Selecciona una carpeta de destino válida.");
  }
  return { origin: url.origin, destination: path.resolve(config.destination) };
}

function isNodeError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function validateSavedRecord(
  value: unknown,
  fileName: string,
  origin: string,
): SavedFileRecord {
  if (!value || typeof value !== "object") {
    throw new Error("El archivo de progreso contiene un registro inválido.");
  }
  const record = value as Partial<SavedFileRecord>;
  let recordUrl: URL;
  try {
    recordUrl = new URL(record.url ?? "");
  } catch {
    throw new Error("El archivo de progreso contiene una URL inválida.");
  }
  if (
    recordUrl.origin !== origin ||
    record.fileName !== fileName ||
    path.basename(record.fileName) !== record.fileName ||
    typeof record.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.sha256) ||
    !Number.isSafeInteger(record.sizeBytes)
  ) {
    throw new Error("El archivo de progreso contiene datos de integridad inválidos.");
  }
  return record as SavedFileRecord;
}

function validateProgress(value: unknown): PersistentProgress {
  if (!value || typeof value !== "object") {
    throw new Error("El archivo de progreso no tiene un formato válido.");
  }
  const candidate = value as Partial<PersistentProgress>;
  if (
    candidate.version !== 1 ||
    typeof candidate.urlTemplate !== "string" ||
    typeof candidate.destination !== "string" ||
    !Number.isSafeInteger(candidate.startPage) ||
    !Number.isSafeInteger(candidate.endPage) ||
    !Number.isSafeInteger(candidate.currentPage) ||
    !candidate.listings ||
    typeof candidate.listings !== "object" ||
    Array.isArray(candidate.listings) ||
    !candidate.details ||
    typeof candidate.details !== "object" ||
    Array.isArray(candidate.details) ||
    !["running", "paused", "blocked", "completed"].includes(candidate.state ?? "")
  ) {
    throw new Error("El archivo de progreso no tiene un formato compatible.");
  }
  const { origin } = validateConfig({
    urlTemplate: candidate.urlTemplate,
    startPage: candidate.startPage!,
    endPage: candidate.endPage!,
    destination: candidate.destination,
  });
  if (
    candidate.origin !== origin ||
    candidate.currentPage! < candidate.startPage! ||
    candidate.currentPage! > candidate.endPage! + 1
  ) {
    throw new Error("El archivo de progreso contiene un origen o rango inválido.");
  }
  for (const [pageText, record] of Object.entries(candidate.listings)) {
    const page = Number(pageText);
    if (!Number.isSafeInteger(page) || page < candidate.startPage! || page > candidate.endPage!) {
      throw new Error("El archivo de progreso contiene una página inválida.");
    }
    const expectedUrl = candidate.urlTemplate.replace("{page}", String(page));
    validateSavedRecord(
      record,
      `pagina_${String(page).padStart(4, "0")}.html`,
      origin,
    );
    if ((record as SavedFileRecord).url !== expectedUrl) {
      throw new Error("La URL de un listado no coincide con su número de página.");
    }
  }
  for (const [id, record] of Object.entries(candidate.details)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) {
      throw new Error("El archivo de progreso contiene un ID de detalle inválido.");
    }
    validateSavedRecord(record, `detalle_${id}.html`, origin);
  }
  return candidate as PersistentProgress;
}

async function loadProgress(filePath: string): Promise<PersistentProgress | null> {
  try {
    return validateProgress(JSON.parse(await readFile(filePath, "utf8")) as unknown);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return null;
    throw error;
  }
}

function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function snapshot(progress: PersistentProgress): DownloadProgress {
  return {
    state: progress.state,
    phase: progress.currentDetailId ? "detail" : progress.currentPage <= progress.endPage ? "listing" : "idle",
    currentPage: progress.currentPage,
    startPage: progress.startPage,
    endPage: progress.endPage,
    completedListings: Object.keys(progress.listings).length,
    completedDetails: Object.keys(progress.details).length,
    message: progress.message,
  };
}

async function persistProgress(
  filePath: string,
  progress: PersistentProgress,
  publish: (value: DownloadProgress) => void,
): Promise<void> {
  progress.updatedAt = new Date().toISOString();
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(progress, null, 2)}\n`, "utf8");
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
  publish(snapshot(progress));
}

function makeFilePath(destination: string, type: "listados" | "detalles", name: string): string {
  return path.join(destination, type, name);
}

async function readOptionalFile(filePath: string): Promise<Buffer | null> {
  try {
    return await readFile(filePath);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return null;
    throw error;
  }
}

async function writeHtmlFile(
  filePath: string,
  html: string,
  existingRecord: SavedFileRecord | undefined,
  url: string,
): Promise<SavedFileRecord> {
  const contentHash = sha256(html);
  const sizeBytes = Buffer.byteLength(html, "utf8");
  if (sizeBytes > MAX_HTML_BYTES) {
    throw new Error(`${path.basename(filePath)} excede el límite de ${MAX_HTML_BYTES} bytes.`);
  }
  if (existingRecord) {
    if (existingRecord.url !== url) {
      throw new Error(`${path.basename(filePath)} ya está asociado a otra URL.`);
    }
    const savedContent = await readFile(filePath);
    if (
      sha256(savedContent) !== existingRecord.sha256 ||
      savedContent.byteLength !== existingRecord.sizeBytes
    ) {
      throw new Error(`Falló la validación de integridad de ${path.basename(filePath)}.`);
    }
    return existingRecord;
  }

  await mkdir(path.dirname(filePath), { recursive: true });
  const existingContent = await readOptionalFile(filePath);
  if (existingContent) {
    if (
      sha256(existingContent) !== contentHash ||
      existingContent.byteLength !== sizeBytes
    ) {
      throw new Error(`Ya existe ${path.basename(filePath)} con contenido diferente; no se sobrescribió.`);
    }
    return { url, fileName: path.basename(filePath), sha256: contentHash, sizeBytes };
  }

  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, html, { encoding: "utf8", flag: "wx" });
    await rename(temporaryPath, filePath);
    const savedContent = await readFile(filePath);
    if (sha256(savedContent) !== contentHash || savedContent.byteLength !== sizeBytes) {
      throw new Error(`Falló la validación de integridad de ${path.basename(filePath)}.`);
    }
  } finally {
    await rm(temporaryPath, { force: true });
  }
  return { url, fileName: path.basename(filePath), sha256: contentHash, sizeBytes };
}

async function detectPageChallenge(contents: WebContents): Promise<string> {
  const challenge: string = await contents.executeJavaScript(PAGE_CHALLENGE_SCRIPT);
  return challenge;
}

function pageUrl(template: string, pageNumber: number, origin: string): string {
  let url: URL;
  try {
    url = new URL(template.replace("{page}", String(pageNumber)));
  } catch {
    throw new Error(`No se pudo formar la URL del listado ${pageNumber}.`);
  }
  if (
    url.origin !== origin ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error("La URL generada no pertenece al origen autorizado.");
  }
  return url.href;
}

async function pauseDownload(
  filePath: string,
  progress: PersistentProgress,
  publish: (value: DownloadProgress) => void,
): Promise<ActionResult> {
  progress.state = "paused";
  progress.message = "Descarga detenida; el progreso quedó guardado para reanudar.";
  progress.currentDetailId = "";
  await persistProgress(filePath, progress, publish);
  return { ok: true, message: progress.message };
}

export async function runSequentialDownload(
  contents: WebContents,
  request:
    | { mode: "start"; config: DownloadConfig }
    | { mode: "resume"; destination: string },
  control: DownloadControl,
  publish: (value: DownloadProgress) => void,
): Promise<ActionResult> {
  let progressFilePath = "";
  let progress: PersistentProgress | null = null;
  let blockReason = "";
  let expectedNavigationUrl = "";
  let totalSavedBytes = 0;
  let destination = "";
  let origin = "";
  let validationAdapter: SourceValidationAdapter | undefined;
  let filter: Electron.WebRequestFilter | null = null;

  const onHeadersReceived = (
    details: Electron.OnHeadersReceivedListenerDetails,
    callback: (response: Electron.HeadersReceivedResponse) => void,
  ): void => {
    if (
      (details.webContentsId === contents.id || details.webContents === contents) &&
      details.resourceType === "mainFrame" &&
      details.statusCode >= 400
    ) {
      blockReason = `El servidor respondió HTTP ${details.statusCode}; la descarga se detuvo.`;
      callback({ cancel: true });
      return;
    }
    callback({});
  };
  const onWillNavigate = (event: Electron.Event, url: string): void => {
    if (expectedNavigationUrl && url !== expectedNavigationUrl) {
      blockReason = "La página intentó navegar fuera de la URL solicitada.";
      event.preventDefault();
    }
  };
  const onWillRedirect = (
    event: Electron.Event,
    url: string,
    _isInPlace: boolean,
    isMainFrame: boolean,
  ): void => {
    if (!isMainFrame) return;
    try {
      if (new URL(url).origin !== origin || url !== expectedNavigationUrl) {
        blockReason = "La página intentó redirigir la descarga a otra URL.";
        event.preventDefault();
      }
    } catch {
      blockReason = "La página intentó redirigir a una dirección no válida.";
      event.preventDefault();
    }
  };

  try {
    if (request.mode === "start") {
      const validated = validateConfig(request.config);
      origin = validated.origin;
      destination = validated.destination;
      await Promise.all([
        mkdir(path.join(destination, "listados"), { recursive: true }),
        mkdir(path.join(destination, "detalles"), { recursive: true }),
        mkdir(path.join(destination, "control"), { recursive: true }),
      ]);
      progressFilePath = path.join(destination, PROGRESS_RELATIVE_PATH);
      const existing = await loadProgress(progressFilePath);
      if (existing) {
        throw new Error("Ya existe progreso en esta carpeta. Usa Reanudar o selecciona otra carpeta.");
      }
      progress = {
        version: 1,
        urlTemplate: request.config.urlTemplate,
        origin,
        startPage: request.config.startPage,
        endPage: request.config.endPage,
        destination,
        currentPage: request.config.startPage,
        currentDetailId: "",
        state: "running",
        message: "Descarga iniciada.",
        listings: {},
        details: {},
        updatedAt: new Date().toISOString(),
      };
    } else {
      destination = path.resolve(request.destination);
      progressFilePath = path.join(destination, PROGRESS_RELATIVE_PATH);
      progress = await loadProgress(progressFilePath);
      if (!progress) {
        throw new Error("No hay un progreso guardado en la carpeta seleccionada.");
      }
      if (progress.destination !== destination) {
        throw new Error("La carpeta no coincide con el destino registrado en el progreso.");
      }
      if (progress.state === "completed") {
        throw new Error("La descarga ya está completada.");
      }
      origin = progress.origin;
      progress.state = "running";
      progress.message = "Reanudando descarga secuencial.";
    }

    validationAdapter = resolveSourceValidationAdapter(origin);
    if (!validationAdapter) {
      throw new Error(`No hay un adaptador de validación registrado para ${origin}.`);
    }

    filter = { urls: [`${origin}/*`] };
    contents.session.webRequest.onHeadersReceived(filter, onHeadersReceived);
    contents.on("will-navigate", onWillNavigate);
    contents.on("will-redirect", onWillRedirect);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    control.stopCurrent = () => contents.stop();

    await persistProgress(progressFilePath, progress, publish);
    for (const record of [...Object.values(progress.listings), ...Object.values(progress.details)]) {
      const type = record.fileName.startsWith("pagina_") ? "listados" : "detalles";
      const existing = await readFile(makeFilePath(destination, type, record.fileName));
      if (
        sha256(existing) !== record.sha256 ||
        existing.byteLength !== record.sizeBytes
      ) {
        throw new Error(`Falló la validación de integridad de ${record.fileName}.`);
      }
      totalSavedBytes += existing.byteLength;
    }
    if (totalSavedBytes > MAX_TOTAL_HTML_BYTES) {
      throw new Error(`El progreso supera el límite de ${MAX_TOTAL_HTML_BYTES} bytes por ejecución.`);
    }

    const pauseIfRequested = async (): Promise<ActionResult | null> => {
      if (!control.stopRequested) return null;
      return pauseDownload(progressFilePath, progress!, publish);
    };

    while (progress.currentPage <= progress.endPage) {
      const stoppedBeforeListing = await pauseIfRequested();
      if (stoppedBeforeListing) return stoppedBeforeListing;

      const currentPage = progress.currentPage;
      const listingUrl = pageUrl(progress.urlTemplate, currentPage, origin);
      progress.currentDetailId = "";
      progress.message = `Cargando listado ${currentPage} de ${progress.endPage}.`;
      await persistProgress(progressFilePath, progress, publish);
      const stoppedBeforeNavigation = await pauseIfRequested();
      if (stoppedBeforeNavigation) return stoppedBeforeNavigation;
      expectedNavigationUrl = listingUrl;
      try {
        await contents.loadURL(listingUrl);
      } catch (error) {
        if (control.stopRequested) {
          return pauseDownload(progressFilePath, progress, publish);
        }
        throw new Error(blockReason || `No se pudo cargar el listado ${currentPage}: ${String(error)}`);
      }
      if (control.stopRequested) return pauseDownload(progressFilePath, progress, publish);
      if (blockReason) throw new Error(blockReason);
      const listingChallenge = await detectPageChallenge(contents);
      if (listingChallenge) throw new Error(listingChallenge);
      const listingHtml = await captureHtmlDocument(contents);
      const detailLinks = await validationAdapter.validateListing(
        contents,
        listingHtml,
        currentPage,
      );
      if (Buffer.byteLength(listingHtml, "utf8") > MAX_HTML_BYTES) {
        throw new Error(`El listado ${currentPage} excede el límite de ${MAX_HTML_BYTES} bytes.`);
      }
      const listingName = `pagina_${String(currentPage).padStart(4, "0")}.html`;
      const listingFile = makeFilePath(destination, "listados", listingName);
      const previousListing = progress.listings[String(currentPage)];
      const listingSize = Buffer.byteLength(listingHtml, "utf8");
      if (!previousListing && totalSavedBytes + listingSize > MAX_TOTAL_HTML_BYTES) {
        throw new Error(`Se alcanzó el límite de ${MAX_TOTAL_HTML_BYTES} bytes por ejecución.`);
      }
      const listingRecord = await writeHtmlFile(
        listingFile,
        listingHtml,
        previousListing,
        listingUrl,
      );
      if (!previousListing) {
        totalSavedBytes += listingRecord.sizeBytes;
        progress.listings[String(currentPage)] = listingRecord;
        progress.message = `Listado ${currentPage} guardado.`;
        await persistProgress(progressFilePath, progress, publish);
      }

      const seenDetailIds = new Set<string>();
      for (const link of detailLinks) {
        const stoppedBeforeDetail = await pauseIfRequested();
        if (stoppedBeforeDetail) return stoppedBeforeDetail;
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(link.id)) {
          throw new Error(`El listado ${currentPage} contiene un ID de detalle inválido.`);
        }
        if (seenDetailIds.has(link.id)) continue;
        seenDetailIds.add(link.id);

        let detailUrl: URL;
        try {
          detailUrl = new URL(link.href);
        } catch {
          throw new Error(`La referencia al detalle ${link.id} no tiene una URL válida.`);
        }
        if (
          detailUrl.origin !== origin ||
          !["http:", "https:"].includes(detailUrl.protocol) ||
          detailUrl.username ||
          detailUrl.password
        ) {
          throw new Error(`El detalle ${link.id} está fuera del origen autorizado.`);
        }
        const detailName = `detalle_${link.id}.html`;
        const detailFile = makeFilePath(destination, "detalles", detailName);
        const previousDetail = progress.details[link.id];
        if (previousDetail) {
          if (previousDetail.url !== detailUrl.href) {
            throw new Error(`El ID ${link.id} ya está asociado a otra URL.`);
          }
          await writeHtmlFile(detailFile, "", previousDetail, detailUrl.href);
          continue;
        }

        progress.currentDetailId = link.id;
        progress.message = `Cargando detalle ${link.id} del listado ${currentPage}.`;
        await persistProgress(progressFilePath, progress, publish);
        const stoppedBeforeDetailDelay = await pauseIfRequested();
        if (stoppedBeforeDetailDelay) return stoppedBeforeDetailDelay;
        await new Promise((resolve) => setTimeout(resolve, MIN_REQUEST_INTERVAL_MS));
        if (control.stopRequested) return pauseDownload(progressFilePath, progress, publish);

        expectedNavigationUrl = detailUrl.href;
        try {
          await contents.loadURL(detailUrl.href);
        } catch (error) {
          if (control.stopRequested) {
            return pauseDownload(progressFilePath, progress, publish);
          }
          throw new Error(blockReason || `No se pudo cargar el detalle ${link.id}: ${String(error)}`);
        }
        if (control.stopRequested) return pauseDownload(progressFilePath, progress, publish);
        if (blockReason) throw new Error(blockReason);
        const detailChallenge = await detectPageChallenge(contents);
        if (detailChallenge) throw new Error(detailChallenge);
        const detailHtml = await captureHtmlDocument(contents);
        await validationAdapter.validateDetail(contents, detailHtml, link.id);
        const detailSize = Buffer.byteLength(detailHtml, "utf8");
        if (detailSize > MAX_HTML_BYTES) {
          throw new Error(`El detalle ${link.id} excede el límite de ${MAX_HTML_BYTES} bytes.`);
        }
        if (totalSavedBytes + detailSize > MAX_TOTAL_HTML_BYTES) {
          throw new Error(`Se alcanzó el límite de ${MAX_TOTAL_HTML_BYTES} bytes por ejecución.`);
        }
        const detailRecord = await writeHtmlFile(
          detailFile,
          detailHtml,
          undefined,
          detailUrl.href,
        );
        totalSavedBytes += detailRecord.sizeBytes;
        progress.details[link.id] = detailRecord;
        progress.currentDetailId = "";
        progress.message = `Detalle ${link.id} guardado.`;
        await persistProgress(progressFilePath, progress, publish);
      }

      progress.currentPage += 1;
      progress.currentDetailId = "";
      progress.message = `Listado ${currentPage} y sus detalles completados.`;
      await persistProgress(progressFilePath, progress, publish);
      if (progress.currentPage <= progress.endPage) {
        await new Promise((resolve) => setTimeout(resolve, MIN_REQUEST_INTERVAL_MS));
      }
    }

    progress.state = "completed";
    progress.currentDetailId = "";
    progress.message = `Descarga completada: ${Object.keys(progress.listings).length} listados y ${Object.keys(progress.details).length} detalles.`;
    await persistProgress(progressFilePath, progress, publish);
    return { ok: true, message: progress.message };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error desconocido durante la descarga.";
    if (progress && progressFilePath) {
      progress.state = "blocked";
      progress.message = message;
      progress.currentDetailId = "";
      await persistProgress(progressFilePath, progress, publish);
    }
    return { ok: false, message };
  } finally {
    control.stopCurrent = undefined;
    if (filter) contents.session.webRequest.onHeadersReceived(filter, null);
    if (!contents.isDestroyed()) {
      contents.removeListener("will-navigate", onWillNavigate);
      contents.removeListener("will-redirect", onWillRedirect);
      contents.setWindowOpenHandler(({ url }) => {
        try {
          const protocol = new URL(url).protocol;
          return {
            action: protocol === "http:" || protocol === "https:" ? "allow" : "deny",
          };
        } catch {
          return { action: "deny" };
        }
      });
    }
  }
}
