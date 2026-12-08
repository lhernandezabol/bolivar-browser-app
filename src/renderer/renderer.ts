import type {
  ActionResult,
  BrowserCommand,
  BrowserLayout,
  DownloadConfig,
  DownloadProgress,
} from "../types/ipc";

console.log(
  "[Bolivar Browser][renderer] renderer.js cargado",
  JSON.stringify({ bridgeAvailable: typeof window.bolivarBrowser !== "undefined" }),
);
if (typeof window.bolivarBrowser === "undefined") {
  throw new Error("El puente IPC bolivarBrowser no está disponible.");
}

function getElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`No se encontró el elemento requerido: ${selector}`);
  return element;
}

const addressInput = getElement<HTMLInputElement>("#address-input");
const pageTitle = getElement<HTMLElement>("#page-title");
const statusMessage = getElement<HTMLElement>("#status-message");
const loadingIndicator = getElement<HTMLElement>("#loading-indicator");
const toast = getElement<HTMLElement>("#toast");
const header = getElement<HTMLElement>(".app-header");
const footer = getElement<HTMLElement>(".status-bar");
const saveButton = getElement<HTMLButtonElement>("#save-button");
const addressForm = getElement<HTMLFormElement>("#address-form");
const downloadDialog = getElement<HTMLDialogElement>("#download-dialog");
const downloadOpenButton = getElement<HTMLButtonElement>("#download-open-button");
const downloadForm = getElement<HTMLFormElement>("#download-form");
const downloadUrlTemplate = getElement<HTMLInputElement>("#download-url-template");
const downloadStartPage = getElement<HTMLInputElement>("#download-start-page");
const downloadEndPage = getElement<HTMLInputElement>("#download-end-page");
const downloadDestination = getElement<HTMLInputElement>("#download-destination");
const downloadProgressState = getElement<HTMLElement>("#download-progress-state");
const downloadProgressCount = getElement<HTMLElement>("#download-progress-count");
const downloadProgressBar = getElement<HTMLProgressElement>("#download-progress-bar");
const downloadProgressMessage = getElement<HTMLElement>("#download-progress-message");
const downloadStartButton = getElement<HTMLButtonElement>("#download-start-button");
const downloadResumeButton = getElement<HTMLButtonElement>("#download-resume-button");
const downloadStopButton = getElement<HTMLButtonElement>("#download-stop-button");
const downloadChooseFolderButton = getElement<HTMLButtonElement>("#download-choose-folder");
const downloadCloseButton = getElement<HTMLButtonElement>("#download-close-button");

let toastTimeout: number | undefined;
let addressEdited = false;
let downloadActive = false;
let browserViewHiddenForDownloadDialog = false;
let restoringBrowserView = false;

function addressLabel(value: string): string {
  if (!value) return "[vacía]";
  try {
    const url = new URL(/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value) ? value : `https://${value}`);
    return url.origin === "null"
      ? `${url.protocol}//${url.pathname}`
      : `${url.origin}${url.pathname}`;
  } catch {
    return `[dirección no válida; ${value.length} caracteres]`;
  }
}

function addressesMatch(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const candidate = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)
      ? value
      : `https://${value}`;
    return new URL(candidate).href;
  };
  try {
    return normalize(left) === normalize(right);
  } catch {
    return false;
  }
}

function showMessage(message: string, isError = false): void {
  statusMessage.textContent = message;
  toast.textContent = message;
  toast.classList.toggle("is-error", isError);
  toast.classList.add("is-visible");
  if (toastTimeout !== undefined) window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => toast.classList.remove("is-visible"), 4200);
}

function reportResult(result: ActionResult): void {
  if (!result.ok) {
    showMessage(result.message, true);
  } else if (result.message) {
    showMessage(result.message);
  }
}

function restoreBrowserView(): void {
  if (!browserViewHiddenForDownloadDialog || restoringBrowserView) return;
  restoringBrowserView = true;
  void window.bolivarBrowser
    .setBrowserViewVisible(true)
    .then((result) => {
      reportResult(result);
      if (result.ok) browserViewHiddenForDownloadDialog = false;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "No se pudo restaurar la vista del navegador.";
      showMessage(message, true);
    })
    .finally(() => {
      restoringBrowserView = false;
    });
}

function updateLayout(): void {
  const layout: BrowserLayout = {
    top: header.getBoundingClientRect().bottom,
    bottom: window.innerHeight - footer.getBoundingClientRect().top,
  };
  window.bolivarBrowser.setLayout(layout);
}

function setDownloadUiActive(active: boolean): void {
  downloadActive = active;
  addressInput.disabled = downloadActive;
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    ".navigation-controls button, #address-form button, #save-button, #folder-button",
  )) {
    button.disabled = downloadActive;
  }
  downloadUrlTemplate.disabled = downloadActive;
  downloadStartPage.disabled = downloadActive;
  downloadEndPage.disabled = downloadActive;
  downloadDestination.disabled = downloadActive;
  downloadChooseFolderButton.disabled = downloadActive;
  downloadStartButton.disabled = downloadActive;
  downloadResumeButton.disabled = downloadActive;
  downloadStopButton.disabled = !downloadActive;
}

function updateDownloadProgress(progress: DownloadProgress): void {
  setDownloadUiActive(progress.state === "running");
  const totalListings = progress.endPage - progress.startPage + 1;
  downloadProgressBar.max = Math.max(totalListings, 1);
  downloadProgressBar.value = Math.min(progress.completedListings, totalListings);
  downloadProgressCount.textContent =
    `${progress.completedListings}/${totalListings} listados · ${progress.completedDetails} detalles`;
  downloadProgressMessage.textContent = progress.message;
  downloadProgressState.textContent =
    progress.state === "running"
      ? "En curso"
      : progress.state === "paused"
        ? "Detenida"
        : progress.state === "blocked"
          ? "Bloqueada"
          : "Completada";
  statusMessage.textContent = progress.message;
}

function downloadConfigFromForm(): DownloadConfig {
  const startPage = downloadStartPage.valueAsNumber;
  const endPage = downloadEndPage.valueAsNumber;
  if (!downloadDestination.value) {
    throw new Error("Selecciona una carpeta de destino.");
  }
  if (
    !Number.isSafeInteger(startPage) ||
    !Number.isSafeInteger(endPage) ||
    startPage < 1 ||
    endPage < startPage
  ) {
    throw new Error("El rango de páginas no es válido.");
  }
  return {
    urlTemplate: downloadUrlTemplate.value.trim(),
    startPage,
    endPage,
    destination: downloadDestination.value,
  };
}

async function chooseDownloadFolder(): Promise<void> {
  const selectedFolder = await window.bolivarBrowser.chooseDownloadFolder();
  if (selectedFolder) downloadDestination.value = selectedFolder;
}

function runCommand(command: BrowserCommand): void {
  if (command === "home") {
    addressInput.value = "";
    addressEdited = false;
  }
  void window.bolivarBrowser.command(command).then(reportResult);
}

function navigateFromAddressBar(value: string): void {
  const requestedAddress = value.trim();
  console.log(
    "[Bolivar Browser][renderer] invocando navegación",
    JSON.stringify({
      address: addressLabel(requestedAddress),
      length: requestedAddress.length,
    }),
  );
  try {
    void window.bolivarBrowser
      .navigate(requestedAddress)
      .then((result) => {
        console.log(
          "[Bolivar Browser][renderer] resultado de navegación",
          JSON.stringify(result),
        );
        reportResult(result);
      })
      .catch((error: unknown) => {
        console.error("[Bolivar Browser][renderer] error al invocar navegación", error);
        showMessage("No se pudo iniciar la navegación.", true);
      });
  } catch (error) {
    console.error("[Bolivar Browser][renderer] fallo síncrono del puente IPC", error);
    showMessage("No se pudo comunicar con el proceso principal.", true);
  }
}

addressInput.addEventListener("input", () => {
  addressEdited = true;
});

addressInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    console.log(
      "[Bolivar Browser][renderer] keydown Enter",
      JSON.stringify({
        address: addressLabel(addressInput.value),
        length: addressInput.value.length,
      }),
    );
  }
});

addressForm.addEventListener("submit", (event) => {
  const requestedAddress = addressInput.value;
  console.log(
    "[Bolivar Browser][renderer] submit recibido",
    JSON.stringify({
      address: addressLabel(requestedAddress),
      length: requestedAddress.length,
    }),
  );
  event.preventDefault();
  console.log(
    "[Bolivar Browser][renderer] preventDefault aplicado",
    JSON.stringify({ defaultPrevented: event.defaultPrevented }),
  );
  addressEdited = true;
  navigateFromAddressBar(requestedAddress);
});

const commands: Array<[string, BrowserCommand]> = [
  ["#back-button", "back"],
  ["#forward-button", "forward"],
  ["#reload-button", "reload"],
  ["#stop-button", "stop"],
  ["#home-button", "home"],
];
for (const [selector, command] of commands) {
  document.querySelector<HTMLButtonElement>(selector)?.addEventListener("click", () => runCommand(command));
}

saveButton.addEventListener("click", () => {
  saveButton.disabled = true;
  void window.bolivarBrowser
    .saveHtml()
    .then(reportResult)
    .finally(() => {
      saveButton.disabled = false;
    });
});

downloadOpenButton.addEventListener("click", () => {
  if (downloadDialog.open) return;
  downloadOpenButton.disabled = true;
  void window.bolivarBrowser
    .setBrowserViewVisible(false)
    .then((result) => {
      if (!result.ok) {
        reportResult(result);
        return;
      }
      browserViewHiddenForDownloadDialog = true;
      downloadDialog.showModal();
    })
    .catch((error: unknown) => {
      restoreBrowserView();
      const message = error instanceof Error ? error.message : "No se pudo mostrar el formulario.";
      showMessage(message, true);
    })
    .finally(() => {
      downloadOpenButton.disabled = false;
    });
});

downloadCloseButton.addEventListener("click", () => {
  downloadDialog.close();
  void restoreBrowserView();
});
downloadDialog.addEventListener("cancel", () => {
  void restoreBrowserView();
});
downloadDialog.addEventListener("close", () => {
  void restoreBrowserView();
});

downloadChooseFolderButton.addEventListener("click", () => {
  void chooseDownloadFolder().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "No se pudo seleccionar la carpeta.";
    showMessage(message, true);
  });
});

downloadForm.addEventListener("submit", (event) => {
  event.preventDefault();
  let config: DownloadConfig;
  try {
    config = downloadConfigFromForm();
  } catch (error) {
    showMessage(error instanceof Error ? error.message : "Parámetros de descarga no válidos.", true);
    return;
  }
  downloadStartButton.disabled = true;
  void window.bolivarBrowser
    .startDownload(config)
    .then((result) => {
      reportResult(result);
      if (result.ok) {
        setDownloadUiActive(true);
      } else {
        setDownloadUiActive(false);
      }
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "No se pudo iniciar la descarga.";
      showMessage(message, true);
      downloadStartButton.disabled = false;
    });
});

downloadResumeButton.addEventListener("click", () => {
  if (!downloadDestination.value) {
    showMessage("Selecciona la carpeta que contiene control/progreso.json.", true);
    return;
  }
  downloadResumeButton.disabled = true;
  void window.bolivarBrowser
    .resumeDownload(downloadDestination.value)
    .then((result) => {
      reportResult(result);
      if (result.ok) {
        setDownloadUiActive(true);
      } else {
        downloadResumeButton.disabled = false;
      }
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "No se pudo reanudar la descarga.";
      showMessage(message, true);
      downloadResumeButton.disabled = false;
    });
});

downloadStopButton.addEventListener("click", () => {
  downloadStopButton.disabled = true;
  void window.bolivarBrowser
    .stopDownload()
    .then(reportResult)
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "No se pudo detener la descarga.";
      showMessage(message, true);
      downloadStopButton.disabled = false;
    });
});

document.querySelector<HTMLButtonElement>("#folder-button")?.addEventListener("click", () => {
  void window.bolivarBrowser.openSavedFolder().then(reportResult);
});

window.bolivarBrowser.onState((state) => {
  const canSyncCommittedAddress =
    state.navigationCommitted &&
    Boolean(state.url) &&
    (!addressEdited || addressesMatch(addressInput.value, state.url));
  const canSyncUncommittedAddress =
    !state.navigationCommitted &&
    Boolean(state.url) &&
    !addressEdited &&
    document.activeElement !== addressInput;
  console.log(
    "[Bolivar Browser][renderer] estado recibido",
    JSON.stringify({
      address: addressLabel(state.url),
      loading: state.loading,
      navigationCommitted: state.navigationCommitted,
      addressEdited,
      addressFocused: document.activeElement === addressInput,
      willUpdateAddress:
        canSyncCommittedAddress || canSyncUncommittedAddress,
    }),
  );
  if (canSyncCommittedAddress) {
    addressInput.value = state.url;
    addressEdited = false;
  } else if (canSyncUncommittedAddress) {
    addressInput.value = state.url;
  }
  pageTitle.textContent = state.title;
  document.title = `${state.title} — Bolivar Browser`;
  loadingIndicator.classList.toggle("is-loading", state.loading);
  document.querySelector<HTMLButtonElement>("#back-button")!.disabled = !state.canGoBack;
  document.querySelector<HTMLButtonElement>("#forward-button")!.disabled = !state.canGoForward;
  document.querySelector<HTMLButtonElement>("#reload-button")!.hidden = state.loading;
  document.querySelector<HTMLButtonElement>("#stop-button")!.hidden = !state.loading;
  if (!downloadActive) {
    statusMessage.textContent = state.loading
      ? "Cargando página…"
      : state.url
        ? state.title
        : "Listo para navegar";
  }
});

window.bolivarBrowser.onNotification((message) => showMessage(message, message.startsWith("Error") || message.startsWith("No se pudo")));
window.bolivarBrowser.onDownloadProgress(updateDownloadProgress);
window.bolivarBrowser.onDownloadComplete((result) => {
  setDownloadUiActive(false);
  reportResult(result);
});
new ResizeObserver(updateLayout).observe(header);
new ResizeObserver(updateLayout).observe(footer);
window.addEventListener("resize", updateLayout);
window.addEventListener("DOMContentLoaded", updateLayout);
updateLayout();
