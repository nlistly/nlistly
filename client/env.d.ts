/// <reference types="vite/client" />

// Injected from the root package version by Vite and Vitest.
interface ImportMetaEnv {
  readonly VITE_APP_VERSION: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
