/// <reference types="vite/client" />

/** Version du package, injectée au build par `define` (cf. vite.config.ts). */
declare const __APP_VERSION__: string

/** Vrai seulement pour `vite --mode desktop` (cf. vite.config.ts et src/lib/platform/runtime.ts). */
declare const __DESKTOP__: boolean
