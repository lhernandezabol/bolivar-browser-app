import type { BolivarBrowserApi } from "../types/ipc";

declare global {
  interface Window {
    bolivarBrowser: BolivarBrowserApi;
  }
}

export {};
