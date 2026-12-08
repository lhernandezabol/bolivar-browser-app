const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow, WebContentsView } = require("electron");
const { captureHtmlDocument } = require("../dist/services/save-page.js");
const {
  registerSourceValidationAdapter,
  resolveSourceValidationAdapter,
  SelectorValidationAdapter,
} = require("../dist/services/validation-adapters.js");

delete process.env.BOLIVAR_BROWSER_AUTHORIZED_DOWNLOAD_ORIGINS;
app.commandLine.appendSwitch("headless");
const authorizedExternalHost = "authorized-source.test";
app.commandLine.appendSwitch(
  "host-resolver-rules",
  `MAP ${authorizedExternalHost} 127.0.0.1`,
);
const testUserData = fs.mkdtempSync(path.join(os.tmpdir(), "bolivar-browser-download-"));
const validationFixtures = path.join(__dirname, "fixtures", "validation");
const externalListingHtml = fs.readFileSync(
  path.join(validationFixtures, "external-listing.html"),
  "utf8",
);
const externalDetailHtml = fs.readFileSync(
  path.join(validationFixtures, "external-detail.html"),
  "utf8",
);
app.setPath("userData", testUserData);
require("../dist/main/index.js");

const listingOne = `<!doctype html>
<html data-bolivar-page="listing" data-page-number="1">
  <head><title>Listado 1</title></head>
  <body>
    <h1>Listado 1</h1>
    <table><thead><tr><th>Proyecto</th><th>Detalle</th></tr></thead>
      <tbody><tr><td>Proyecto A</td><td><a data-bolivar-detail-link data-detail-id="A-101" href="/detail/A-101">Abrir</a></td></tr></tbody>
    </table>
    <nav><a data-bolivar-pagination href="/list?page=2">Siguiente</a></nav>
  </body>
</html>`;

const listingTwo = `<!doctype html>
<html data-bolivar-page="listing" data-page-number="2">
  <head><title>Listado 2</title></head>
  <body>
    <h1>Listado 2</h1>
    <table><thead><tr><th>Proyecto</th><th>Detalle</th></tr></thead>
      <tbody>
        <tr><td>Proyecto A</td><td><a data-bolivar-detail-link data-detail-id="A-101" href="/detail/A-101">Abrir</a></td></tr>
        <tr><td>Proyecto B</td><td><a data-bolivar-detail-link data-detail-id="B-202" href="/detail/B-202">Abrir</a></td></tr>
      </tbody>
    </table>
    <nav><a data-bolivar-pagination href="/list?page=1">Anterior</a></nav>
  </body>
</html>`;

function detailPage(id) {
  return `<!doctype html>
  <html data-bolivar-page="detail" data-detail-id="${id}">
    <head><title>Detalle ${id}</title></head>
    <body>
      <main>
        <section data-project-section="overview"><h2>Resumen ${id}</h2><p>Contenido completo.</p></section>
        <section data-project-section="hidden-tab" hidden><h2>Pestaña no visible</h2><p>Contenido oculto ${id}.</p></section>
      </main>
    </body>
  </html>`;
}

let pageTwoRequestCount = 0;
const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  const requestHost = String(request.headers.host || "").split(":")[0];
  if (requestHost === authorizedExternalHost) {
    const externalHtml =
      url.pathname === "/list" && url.searchParams.get("page") === "1"
        ? externalListingHtml
        : url.pathname === "/external-detail.html"
          ? externalDetailHtml
          : null;
    if (!externalHtml) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(externalHtml);
    return;
  }

  if (url.pathname === "/list" && url.searchParams.get("page") === "4") {
    response.writeHead(403, { "content-type": "text/plain" });
    response.end("Access denied");
    return;
  }
  if (url.pathname === "/list" && url.searchParams.get("page") === "5") {
    response.writeHead(429, { "content-type": "text/plain" });
    response.end("Too many requests");
    return;
  }
  if (url.pathname === "/list" && url.searchParams.get("page") === "3") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><html><head><title>Human verification</title></head><body>Verify that you are human.</body></html>");
    return;
  }

  let html;
  let delay = 0;
  if (url.pathname === "/list" && url.searchParams.get("page") === "1") {
    html = listingOne;
  } else if (url.pathname === "/list" && url.searchParams.get("page") === "2") {
    html = listingTwo;
    pageTwoRequestCount += 1;
    delay = 5000;
  } else if (url.pathname === "/detail/A-101") {
    html = detailPage("A-101");
  } else if (url.pathname === "/detail/B-202") {
    html = detailPage("B-202");
  }
  if (!html) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  const send = () => {
    if (response.destroyed) return;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  };
  if (delay) {
    const timer = setTimeout(send, delay);
    response.on("close", () => clearTimeout(timer));
  } else {
    send();
  }
});

async function waitForProgress(window, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const progress = await window.webContents.executeJavaScript(`(() => ({
      state: document.querySelector("#download-progress-state").textContent,
      message: document.querySelector("#download-progress-message").textContent,
      count: document.querySelector("#download-progress-count").textContent,
    }))()`);
    if (predicate(progress)) return progress;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("La descarga no alcanzó el estado esperado a tiempo.");
}

async function waitForCondition(predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("La condición local no se cumplió a tiempo.");
}

async function waitForDialogState(window, browserView, open, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let dialogOpen = false;
  let viewVisible = false;
  while (Date.now() < deadline) {
    dialogOpen = await window.webContents.executeJavaScript(
      'document.querySelector("#download-dialog").open',
    );
    viewVisible = browserView.getVisible();
    if (dialogOpen === open && viewVisible === !open) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `El diálogo y la vista del navegador no alcanzaron el estado esperado (dialogOpen=${dialogOpen}, viewVisible=${viewVisible}).`,
  );
}

async function configureAndStart(window, template, startPage, endPage, destination) {
  await window.webContents.executeJavaScript(`
    (() => {
      const dialog = document.querySelector("#download-dialog");
      if (!dialog.open) throw new Error("El diálogo debe abrirse desde el botón de la interfaz.");
      document.querySelector("#download-url-template").value = ${JSON.stringify(template)};
      document.querySelector("#download-start-page").value = ${JSON.stringify(String(startPage))};
      document.querySelector("#download-end-page").value = ${JSON.stringify(String(endPage))};
      document.querySelector("#download-destination").value = ${JSON.stringify(destination)};
      document.querySelector("#download-form").dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    })()
  `);
}

async function resumeFromFolder(window, destination) {
  await window.webContents.executeJavaScript(`
    (() => {
      document.querySelector("#download-destination").value = ${JSON.stringify(destination)};
      document.querySelector("#download-resume-button").click();
    })()
  `);
}

function createSeaResumeProgress(destination) {
  const origin = "https://sea.ambiente.gob.sv";
  const urlTemplate = `${origin}/Home/Getproyectos?page={page}`;
  const listingHtml = "<!doctype html><html><body>SEA listado guardado</body></html>";
  const listingName = "pagina_0001.html";
  const listingPath = path.join(destination, "listados", listingName);
  fs.mkdirSync(path.dirname(listingPath), { recursive: true });
  fs.mkdirSync(path.join(destination, "detalles"), { recursive: true });
  fs.mkdirSync(path.join(destination, "control"), { recursive: true });
  fs.writeFileSync(listingPath, listingHtml, "utf8");
  const listingBytes = Buffer.from(listingHtml, "utf8");
  const progress = {
    version: 1,
    urlTemplate,
    origin,
    startPage: 1,
    endPage: 1,
    destination,
    currentPage: 2,
    currentDetailId: "",
    state: "paused",
    message: "Descarga detenida.",
    listings: {
      "1": {
        url: urlTemplate.replace("{page}", "1"),
        fileName: listingName,
        sha256: crypto.createHash("sha256").update(listingBytes).digest("hex"),
        sizeBytes: listingBytes.byteLength,
      },
    },
    details: {},
    updatedAt: new Date().toISOString(),
  };
  const progressPath = path.join(destination, "control", "progreso.json");
  fs.writeFileSync(progressPath, `${JSON.stringify(progress, null, 2)}\n`, "utf8");
  return { listingPath, progressPath, listingBytes };
}

function createExternalValidationAdapter() {
  return new SelectorValidationAdapter({
    listing: {
      pageNumber: { selector: "html", attribute: "data-current-page" },
      tableSelector: "table.results",
      detailLinkSelector: "a.record-link[data-entry-id]",
      detailIdAttribute: "data-entry-id",
      detailHrefAttribute: "href",
      paginationSelector: "nav.pages a",
    },
    detail: {
      id: { selector: 'meta[name="record-id"]', attribute: "content" },
      sectionSelector: "section.panel[data-pane]",
      sectionIntegrityMarker: "data-pane=",
    },
  });
}

async function validateSavedFixturesOffline() {
  const localAdapter = resolveSourceValidationAdapter("http://127.0.0.1:4173");
  assert.ok(localAdapter, "Loopback debe resolver al adaptador local existente.");
  const externalAdapter = createExternalValidationAdapter();
  registerSourceValidationAdapter("https://offline-validation.test", externalAdapter);
  assert.equal(
    resolveSourceValidationAdapter("https://offline-validation.test"),
    externalAdapter,
  );

  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  try {
    await window.loadFile(path.join(validationFixtures, "local-listing.html"));
    let html = await captureHtmlDocument(window.webContents);
    const localLinks = await localAdapter.validateListing(
      window.webContents,
      html,
      1,
    );
    assert.deepEqual(localLinks.map((link) => link.id), ["LOCAL-1"]);

    await window.loadFile(path.join(validationFixtures, "local-detail.html"));
    html = await captureHtmlDocument(window.webContents);
    await localAdapter.validateDetail(window.webContents, html, "LOCAL-1");

    await window.loadFile(path.join(validationFixtures, "external-listing.html"));
    html = await captureHtmlDocument(window.webContents);
    const externalLinks = await externalAdapter.validateListing(
      window.webContents,
      html,
      1,
    );
    assert.deepEqual(externalLinks.map((link) => link.id), ["EXT-101"]);

    await window.loadFile(path.join(validationFixtures, "external-detail.html"));
    html = await captureHtmlDocument(window.webContents);
    await externalAdapter.validateDetail(window.webContents, html, "EXT-101");
    assert.match(html, /data-pane="history" hidden/);
  } finally {
    window.destroy();
  }
}

async function runDownloadSmokeTest() {
  let serverStarted = false;
  try {
    const port = await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeAllListeners("error");
        resolve(server.address().port);
      });
    });
    serverStarted = true;
    await app.whenReady();
    await validateSavedFixturesOffline();
    const window = BrowserWindow.getAllWindows()[0];
    assert.ok(window, "La aplicación debe crear su ventana principal.");
    window.hide();
    if (window.webContents.isLoading()) {
      await new Promise((resolve, reject) => {
        window.webContents.once("did-finish-load", resolve);
        window.webContents.once("did-fail-load", (_event, code, description) =>
          reject(new Error(`Falló el renderer (${code}): ${description}`)),
        );
      });
    }

    const browserView = window.contentView.children.find(
      (child) => child instanceof WebContentsView,
    );
    assert.ok(browserView, "La ventana principal debe contener un WebContentsView.");
    const buttonText = await window.webContents.executeJavaScript(
      'document.querySelector("#download-open-button").textContent.trim()',
    );
    assert.match(buttonText, /Descarga automática/);
    await window.webContents.executeJavaScript(
      'document.querySelector("#download-open-button").click()',
    );
    await waitForDialogState(window, browserView, true);
    const dialogLayout = await window.webContents.executeJavaScript(`(() => {
      const dialog = document.querySelector("#download-dialog");
      const rect = dialog.getBoundingClientRect();
      const fields = [
        "#download-url-template",
        "#download-start-page",
        "#download-end-page",
        "#download-destination",
        "#download-start-button",
        "#download-resume-button",
        "#download-stop-button",
      ];
      return {
        open: dialog.open,
        width: rect.width,
        height: rect.height,
        insideViewport:
          rect.left >= 0 &&
          rect.top >= 0 &&
          rect.right <= window.innerWidth &&
          rect.bottom <= window.innerHeight,
        fieldsVisible: fields.every((selector) => {
          const element = document.querySelector(selector);
          return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
        }),
      };
    })()`);
    assert.equal(dialogLayout.open, true);
    assert.ok(dialogLayout.width > 0 && dialogLayout.height > 0);
    assert.equal(dialogLayout.insideViewport, true);
    assert.equal(dialogLayout.fieldsVisible, true);
    assert.equal(browserView.getVisible(), false);

    const template = `http://127.0.0.1:${port}/list?page={page}`;
    const destination = path.join(testUserData, "saved-output");
    await configureAndStart(window, template, 1, 2, destination);
    const secondListingLoading = waitForProgress(
      window,
      (progress) => progress.message.includes("Cargando listado 2 de 2"),
    );
    await secondListingLoading;
    await waitForCondition(() => pageTwoRequestCount > 0);
    await window.webContents.executeJavaScript(
      'document.querySelector("#download-stop-button").click()',
    );
    const paused = await waitForProgress(
      window,
      (progress) => progress.state === "Detenida",
    );
    assert.match(paused.message, /progreso quedó guardado/);

    const progressPath = path.join(destination, "control", "progreso.json");
    const pausedProgress = JSON.parse(fs.readFileSync(progressPath, "utf8"));
    assert.equal(pausedProgress.state, "paused");
    assert.equal(pausedProgress.currentPage, 2);
    assert.deepEqual(Object.keys(pausedProgress.listings), ["1"]);
    assert.deepEqual(Object.keys(pausedProgress.details), ["A-101"]);

    await window.webContents.executeJavaScript(
      'document.querySelector("#download-resume-button").click()',
    );
    const completed = await waitForProgress(
      window,
      (progress) => progress.state === "Completada",
      30000,
    );
    assert.match(completed.message, /Descarga completada/);

    const listOnePath = path.join(destination, "listados", "pagina_0001.html");
    const listTwoPath = path.join(destination, "listados", "pagina_0002.html");
    const detailOnePath = path.join(destination, "detalles", "detalle_A-101.html");
    const detailTwoPath = path.join(destination, "detalles", "detalle_B-202.html");
    for (const filePath of [listOnePath, listTwoPath, detailOnePath, detailTwoPath]) {
      assert.ok(fs.existsSync(filePath), `Debe existir ${path.basename(filePath)}.`);
    }
    const savedListing = fs.readFileSync(listOnePath, "utf8");
    assert.match(savedListing, /<table>/);
    assert.match(savedListing, /data-bolivar-detail-link/);
    assert.match(savedListing, /data-bolivar-pagination/);
    const savedDetail = fs.readFileSync(detailOnePath, "utf8");
    assert.match(savedDetail, /data-project-section="overview"/);
    assert.match(savedDetail, /data-project-section="hidden-tab" hidden/);
    assert.match(savedDetail, /Contenido oculto A-101/);

    const completedProgress = JSON.parse(fs.readFileSync(progressPath, "utf8"));
    assert.equal(completedProgress.state, "completed");
    assert.equal(Object.keys(completedProgress.listings).length, 2);
    assert.equal(Object.keys(completedProgress.details).length, 2);
    assert.equal(fs.readdirSync(path.join(destination, "listados")).length, 2);
    assert.equal(fs.readdirSync(path.join(destination, "detalles")).length, 2);
    for (const [type, records] of [
      ["listados", completedProgress.listings],
      ["detalles", completedProgress.details],
    ]) {
      for (const record of Object.values(records)) {
        const content = fs.readFileSync(path.join(destination, type, record.fileName));
        assert.equal(crypto.createHash("sha256").update(content).digest("hex"), record.sha256);
        assert.equal(content.byteLength, record.sizeBytes);
      }
    }

    assert.equal(
      process.env.BOLIVAR_BROWSER_AUTHORIZED_DOWNLOAD_ORIGINS,
      undefined,
    );
    const seaDestination = path.join(testUserData, "sea-resume-output");
    const seaResume = createSeaResumeProgress(seaDestination);
    await waitForCondition(() =>
      window.webContents.executeJavaScript(
        '!document.querySelector("#download-resume-button").disabled',
      ),
    );
    await resumeFromFolder(window, seaDestination);
    const seaResumed = await waitForProgress(
      window,
      (progress) =>
        progress.state === "Completada" &&
        progress.message.includes("1 listados y 0 detalles"),
    );
    assert.match(seaResumed.message, /Descarga completada: 1 listados y 0 detalles/);
    assert.deepEqual(fs.readFileSync(seaResume.listingPath), seaResume.listingBytes);
    assert.equal(
      JSON.parse(fs.readFileSync(seaResume.progressPath, "utf8")).origin,
      "https://sea.ambiente.gob.sv",
    );

    const captchaDestination = path.join(testUserData, "captcha-output");
    await configureAndStart(window, template, 3, 3, captchaDestination);
    const captchaProgress = await waitForProgress(
      window,
      (progress) => progress.state === "Bloqueada",
    );
    assert.match(captchaProgress.message, /CAPTCHA|restricción/i);
    assert.equal(
      fs.existsSync(path.join(captchaDestination, "listados", "pagina_0003.html")),
      false,
    );

    const forbiddenDestination = path.join(testUserData, "forbidden-output");
    await configureAndStart(window, template, 4, 4, forbiddenDestination);
    const accessBlocked = await waitForProgress(
      window,
      (progress) => progress.state === "Bloqueada" && progress.message.includes("HTTP 403"),
    );
    assert.match(accessBlocked.message, /HTTP 403/);
    assert.equal(
      fs.existsSync(path.join(forbiddenDestination, "listados", "pagina_0004.html")),
      false,
    );

    const rateLimitedDestination = path.join(testUserData, "rate-limited-output");
    await configureAndStart(window, template, 5, 5, rateLimitedDestination);
    const rateLimited = await waitForProgress(
      window,
      (progress) => progress.state === "Bloqueada" && progress.message.includes("HTTP 429"),
    );
    assert.match(rateLimited.message, /HTTP 429/);
    assert.equal(
      fs.existsSync(path.join(rateLimitedDestination, "listados", "pagina_0005.html")),
      false,
    );

    const externalOrigin = `http://${authorizedExternalHost}:${port}`;
    process.env.BOLIVAR_BROWSER_AUTHORIZED_DOWNLOAD_ORIGINS = externalOrigin;
    registerSourceValidationAdapter(
      externalOrigin,
      createExternalValidationAdapter(),
    );
    const externalDestination = path.join(testUserData, "authorized-external-output");
    await configureAndStart(
      window,
      `${externalOrigin}/list?page={page}`,
      1,
      1,
      externalDestination,
    );
    const externalCompleted = await waitForProgress(
      window,
      (progress) => progress.state === "Completada",
    );
    assert.match(externalCompleted.message, /Descarga completada: 1 listados y 1 detalles/);
    const externalProgress = JSON.parse(
      fs.readFileSync(
        path.join(externalDestination, "control", "progreso.json"),
        "utf8",
      ),
    );
    assert.equal(externalProgress.origin, externalOrigin);
    assert.ok(
      fs.existsSync(
        path.join(externalDestination, "listados", "pagina_0001.html"),
      ),
    );
    assert.ok(
      fs.existsSync(
        path.join(externalDestination, "detalles", "detalle_EXT-101.html"),
      ),
    );
    assert.match(
      fs.readFileSync(
        path.join(externalDestination, "detalles", "detalle_EXT-101.html"),
        "utf8",
      ),
      /data-pane="history" hidden/,
    );

    await window.webContents.executeJavaScript(
      'document.querySelector("#download-close-button").click()',
    );
    await waitForDialogState(window, browserView, false);
    console.log(
      "[download-smoke] secuencia, deduplicación, pausa/reanudación, CAPTCHA, HTTP 403/429 y origen externo autorizado: OK",
    );
  } catch (error) {
    console.error("[download-smoke] Falló la prueba de descarga secuencial:", error);
    process.exitCode = 1;
  } finally {
    const appQuitting = new Promise((resolve) => app.once("will-quit", resolve));
    for (const appWindow of BrowserWindow.getAllWindows()) appWindow.destroy();
    if (serverStarted) await new Promise((resolve) => server.close(resolve));
    app.quit();
    await appQuitting;
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      fs.rmSync(testUserData, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    } catch (error) {
      console.error("[download-smoke] No se pudo limpiar el directorio temporal:", error);
      process.exitCode = 1;
    }
  }
}

void runDownloadSmokeTest();
