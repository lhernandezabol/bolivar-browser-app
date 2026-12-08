import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, dialog, shell, WebContents } from "electron";
import { SAVED_PAGES_DIRECTORY } from "../config/app-config";
import type { ActionResult } from "../types/ipc";

function safeFileName(title: string): string {
  const name = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .trim()
    .replace(/[. ]+$/g, "");
  return (name || "pagina").slice(0, 100);
}

export async function saveCurrentPage(
  contents: WebContents,
  parent: BrowserWindow,
): Promise<ActionResult> {
  const outputDirectory = path.join(
    app.getPath("userData"),
    SAVED_PAGES_DIRECTORY,
  );
  await mkdir(outputDirectory, { recursive: true });

  const title = contents.getTitle() || "pagina";
  const url = contents.getURL();
  const html = await captureHtmlDocument(contents);
  const result = await dialog.showSaveDialog(parent, {
    title: "Guardar página como HTML",
    buttonLabel: "Guardar",
    defaultPath: path.join(outputDirectory, `${safeFileName(title)}.html`),
    filters: [{ name: "Página HTML", extensions: ["html"] }],
  });

  if (result.canceled || !result.filePath) {
    return { ok: true, cancelled: true };
  }

  await writeFile(result.filePath, html, "utf8");
  await appendFile(
    path.join(outputDirectory, "saved-pages.jsonl"),
    `${JSON.stringify({
      filePath: result.filePath,
      url,
      title,
      savedAt: new Date().toISOString(),
    })}\n`,
    "utf8",
  );

  return { ok: true, message: `HTML guardado: ${path.basename(result.filePath)}` };
}

export async function captureHtmlDocument(contents: WebContents): Promise<string> {
  const html: string = await contents.executeJavaScript(
    "document.doctype ? '<!DOCTYPE ' + document.doctype.name + '>' + document.documentElement.outerHTML : document.documentElement.outerHTML",
  );
  if (!html.includes("<html") || !html.includes("</html>")) {
    throw new Error("El documento no contiene una estructura HTML completa.");
  }
  return html;
}

export async function openSavedPagesFolder(
  parent: BrowserWindow,
): Promise<ActionResult> {
  const outputDirectory = path.join(
    app.getPath("userData"),
    SAVED_PAGES_DIRECTORY,
  );
  await mkdir(outputDirectory, { recursive: true });
  const error = await shell.openPath(outputDirectory);
  if (error) {
    return { ok: false, message: `No se pudo abrir la carpeta: ${error}` };
  }
  return { ok: true, message: "Carpeta de páginas guardadas abierta." };
}
