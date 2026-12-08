export const IPC_CHANNELS = {
  navigate: "browser:navigate",
  command: "browser:command",
  saveHtml: "browser:save-html",
  openSavedFolder: "browser:open-saved-folder",
  setLayout: "browser:set-layout",
  state: "browser:state",
  notification: "browser:notification",
  downloadStart: "downloads:start",
  downloadResume: "downloads:resume",
  downloadStop: "downloads:stop",
  chooseDownloadFolder: "downloads:choose-folder",
  downloadProgress: "downloads:progress",
  downloadComplete: "downloads:complete",
  setBrowserViewVisible: "browser:set-view-visible",
} as const;

export type BrowserCommand =
  | "back"
  | "forward"
  | "reload"
  | "stop"
  | "home";

export interface BrowserSnapshot {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  navigationCommitted: boolean;
}

export interface BrowserLayout {
  top: number;
  bottom: number;
}

export interface DownloadConfig {
  urlTemplate: string;
  startPage: number;
  endPage: number;
  destination: string;
}

export type DownloadState = "running" | "paused" | "blocked" | "completed";
export type DownloadPhase = "listing" | "detail" | "idle";

export interface DownloadProgress {
  state: DownloadState;
  phase: DownloadPhase;
  currentPage: number;
  startPage: number;
  endPage: number;
  completedListings: number;
  completedDetails: number;
  message: string;
}

export type ActionResult =
  | { ok: true; message?: string; cancelled?: boolean }
  | { ok: false; message: string };

export interface BolivarBrowserApi {
  navigate(url: string): Promise<ActionResult>;
  command(command: BrowserCommand): Promise<ActionResult>;
  saveHtml(): Promise<ActionResult>;
  openSavedFolder(): Promise<ActionResult>;
  startDownload(config: DownloadConfig): Promise<ActionResult>;
  resumeDownload(destination: string): Promise<ActionResult>;
  stopDownload(): Promise<ActionResult>;
  chooseDownloadFolder(): Promise<string | null>;
  setBrowserViewVisible(visible: boolean): Promise<ActionResult>;
  setLayout(layout: BrowserLayout): void;
  onState(callback: (state: BrowserSnapshot) => void): () => void;
  onNotification(callback: (message: string) => void): () => void;
  onDownloadProgress(callback: (progress: DownloadProgress) => void): () => void;
  onDownloadComplete(callback: (result: ActionResult) => void): () => void;
}
