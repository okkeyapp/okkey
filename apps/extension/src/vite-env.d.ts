/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly OKKEY_EXTENSION_ISOLATED?: string;
  readonly OKKEY_SAAS_WEB_BASE_URL?: string;
  readonly BROWSER?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.wasm?url" {
  const src: string;
  export default src;
}
