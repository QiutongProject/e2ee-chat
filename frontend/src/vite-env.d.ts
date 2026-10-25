/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Empty means same-origin (Vite dev proxy in development). */
  readonly VITE_API_BASE_URL?: string;
  /** Empty means window.location.origin (Vite dev proxy in development). */
  readonly VITE_WS_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
