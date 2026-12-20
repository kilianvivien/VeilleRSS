# Veille RSS for macOS (Tauri 2): plan

> Status: proposal, December 2026. Baseline: `v1.5.0` (`c4c5bc5`).
> Goal: ship a native macOS app built with Tauri 2 from the **same React codebase**, while the
> web/PWA version on **Vercel stays the primary target** (see `AGENTS.md`), then use the
> native shell for features a browser cannot provide.

---

## 1. Guiding principles

1. **One codebase, two shells.** `src/` stays a single React 19 SPA. Platform differences live
   behind `src/lib/platform/*`. No `if (isTauri)` checks spread through components.
2. **The web build does not change.** `npm run build` keeps producing the same `dist/`, service
   worker, `vercel.json` behaviour and `/api/rss-proxy`. The desktop build is a separate Vite mode
   (`--mode desktop`) with its own output folder (`dist-desktop/`). It never touches the Vercel
   build, and Tauri code is tree-shaken out of the web bundle.
3. **Security rules apply to the native fetcher too.** The Rust feed fetcher works like a public
   proxy, because a feed or redirect can point anywhere. It must keep the same rules as
   `api/rss-proxy.ts`: HTTP/HTTPS only, private and local networks blocked *after* DNS resolution,
   every redirect revalidated, a timeout and a maximum response size.
4. **Local-first stays local-first.** No account and no backend. Secrets move from `localStorage`
   to the macOS Keychain on desktop.
5. **Ship in small steps.** Each phase can be released and keeps all three proxy routes working:
   `/__rss-proxy` (Vite dev), `/api/rss-proxy` (Vercel) and `/api/rss-proxy` (Docker). The desktop
   app adds a fourth transport, the Tauri command `fetch_feed`, and replaces none of them.

---

## 2. Current state: what affects the port

| Area | Current implementation | Desktop impact |
| --- | --- | --- |
| Feed fetching | `src/lib/rss/rssFetchService.ts`: direct fetch, then proxy fallback (`/__rss-proxy` / `/api/rss-proxy`), plus a memory of failed direct fetches in `localStorage` | The webview has no proxy. **Replace it with a Rust command** that is not subject to CORS. |
| Persistence | `src/lib/storage/indexedDBStorage.ts` (Zustand `PersistStorage`, stores `feeds/items/meta`) | IndexedDB works in WKWebView and persists in the app container. Keep it for now (Phase 1), then optionally move to SQLite (Phase 4). |
| Settings and secrets | `src/stores/settingsStore.ts` → `localStorage`; keys `geminiApiKey`, `mistralApiKey`, `openrouterApiKey`, `albertApiKey` | Move secrets to the **Keychain**. Keep other preferences where they are. |
| PWA | `src/lib/pwa/pwaService.ts`, `src/pwa/sw.template.js`, `serviceWorkerPlugin()` in `vite.config.ts`, install prompts, `manifest.webmanifest` | Service workers do not run on Tauri's custom protocol. **Turn off SW registration and install UI** on desktop. Updates come from `tauri-plugin-updater`. |
| Notifications | `src/lib/pwa/keywordNotifications.ts` (Web Notifications), `api/keyword-push.ts` + `server/keywordPush.mjs` (Web Push) | Use native notifications (`tauri-plugin-notification`). Web Push is not needed on desktop. |
| Background refresh | `src/lib/hooks/useRssRefreshScheduler.ts` (skips ticks while `document.hidden`) | On desktop the app should keep refreshing with its window closed (menu bar mode). |
| Platform services | `src/lib/platform/{clipboard,dialog,file,share}Service.ts`, browser-only implementations | Already the right seam. Add native implementations. |
| Apple Foundation Models | `src/lib/ai/appleFmService.ts` → `scripts/apple-fm-bridge.mjs` (loopback relay, CORS, mkcert for Safari) → `fm serve` | On desktop, Rust calls the model directly. **No relay, no mkcert, no terminal.** |
| Local AI (Ollama / LM Studio) | `src/lib/ai/localAiService.ts`, called from the browser | The `tauri://` origin is often refused by Ollama's CORS. Route these calls through a loopback-only Rust command. |
| Analytics | `@vercel/analytics` in `src/App.tsx` | Turn it off on desktop. |
| Heavy computation | `src/lib/rss/trend.worker.ts` (Web Worker) | Works in WKWebView. Check this in Phase 1. |
| Backup | `src/lib/backup/backupService.ts` (JSON export/import, secrets excluded) | **This is the web → desktop migration path.** It already exists. |

The `src/lib/platform/` folder already exists, which makes the port much easier.

---

## 3. Target architecture

```
VeilleRSS/
├─ src/                         # unchanged SPA
│  └─ lib/platform/
│     ├─ runtime.ts             # isDesktop() — compile-time __DESKTOP__ + runtime isTauri()
│     ├─ index.ts               # selects web/desktop implementation
│     ├─ web/…                  # existing browser implementations (moved)
│     └─ desktop/…              # Tauri implementations (dynamic imports only)
├─ src-tauri/
│  ├─ Cargo.toml
│  ├─ tauri.conf.json
│  ├─ capabilities/default.json # least-privilege permissions
│  ├─ Entitlements.plist / Info.plist additions
│  ├─ src/
│  │  ├─ main.rs / lib.rs       # builder, plugins, tray, menus
│  │  ├─ feed_fetch.rs          # SSRF-safe fetcher (port of api/rss-proxy.ts)
│  │  ├─ net_guard.rs           # IP classification, shared with every outbound command
│  │  ├─ secrets.rs             # Keychain via `keyring` crate
│  │  ├─ local_ai.rs            # loopback-only proxy to Ollama/LM Studio/fm serve
│  │  ├─ scheduler.rs           # background refresh engine (Phase 3)
│  │  ├─ extract.rs             # full-text extraction (Phase 3)
│  │  └─ db/…                   # SQLite + FTS5 (Phase 4)
│  └─ swift/ (Phase 3+)         # FoundationModels, NSSharingService, CoreSpotlight bridges
├─ dist/                        # web build (Vercel/Docker) — untouched
└─ dist-desktop/                # desktop build (gitignored)
```

### 3.1 Platform detection

- `vite.config.ts`: `define: { __DESKTOP__: JSON.stringify(mode === 'desktop') }`. In desktop mode,
  skip `serviceWorkerPlugin()` and set `build.outDir = 'dist-desktop'`, `base: './'` if needed, and
  `server.port 5174` (`tauri.conf.json` `devUrl`).
- `src/lib/platform/runtime.ts`: `export const isDesktop = () => __DESKTOP__ && isTauri()`.
  Because `__DESKTOP__` is constant-folded, `if (isDesktop()) await import('./desktop/…')` removes
  desktop code from the web bundle. **Acceptance check:** after `npm run build`, `dist/` contains
  no `@tauri-apps` strings.
- `src/main.tsx`: call `registerServiceWorker()` / `initInstallCapture()` only when
  `!isDesktop()`. `App.tsx`: render `<Analytics/>` only on web.

### 3.2 Feed transport (the main change)

Add a fourth transport to `rssFetchService.ts` without breaking the other three:

```ts
async function fetchValidatedFeedXml(url) {
  if (isDesktop()) return (await import('@/lib/platform/desktop/feedTransport')).fetchFeed(url)
  // …existing direct → proxy logic, unchanged
}
```

Rust `fetch_feed(url) -> { body, finalUrl, status, contentType }`:

- `reqwest` with `redirect(Policy::none())`, and a manual redirect loop (max 5) that revalidates each hop.
- Resolve DNS manually (`tokio::net::lookup_host`), reject loopback, private, link-local, CGNAT,
  ULA, multicast and IPv4-mapped IPv6. Then **connect to the vetted IP** (`reqwest`
  `resolve()` override) to prevent DNS rebinding.
- Timeout of 15 s (a desktop app is not limited by Vercel's 10 s), a 5 MiB streaming cap, and the
  same `Accept` and `User-Agent` as `api/rss-proxy.ts`.
- Reuse the error taxonomy from `feedError.ts`: return a structured `{ issue, message, status }`
  that maps to `FeedReadError`.
- Port the proxy test cases to `cargo test` (private IPs, redirect to `127.0.0.1`, oversized body,
  non-HTTP scheme).

**Do not** give the webview `tauri-plugin-http` with a `https://*` scope. It would bypass the
private-network rules. Keep one narrow command.

Feed autodiscovery (`discoverFeedUrlInHtml`) and parsing (`rssParser.ts`) stay in TypeScript for
Phase 1, so web and desktop parse the same way.

### 3.3 Capabilities (least privilege)

`capabilities/default.json` for the `main` window: `core:default`, the custom commands
(`fetch_feed`, `secret_get/set/delete`, `local_ai_chat`, …), `notification:default`,
`dialog:allow-save`/`allow-open`, `clipboard-manager:allow-write-text`/`allow-read-text`,
`opener:allow-open-url` (scoped to `https://*` and `http://*`), `updater:default`,
`window-state:default`, `global-shortcut:*` (Phase 3). No `fs` plugin access to arbitrary paths:
file saves go through the dialog, which grants per-file access.

Strict CSP in `tauri.conf.json`: `default-src 'self'`; `connect-src` limited to the AI provider
origins already used by the web build (Gemini, Mistral, OpenRouter, Albert) plus `ipc:` and
`http://ipc.localhost`; `img-src 'self' https: data: blob:`, because feed images are remote.

---

## 4. Phased roadmap

### Phase 0: preparation (web-only, safe; ship as 1.6.0) ✅ done

No visible change. The work makes the port mechanical.

> **Done:** the facades live in `src/lib/platform/*Service.ts`, the browser implementations in
> `web/`, and runtime detection in `runtime.ts`. There are also a `secretStore.ts` seam with
> `attachSecretStore()` in `settingsStore.ts`, a `notificationService` and a `linkService`. The
> `vite --mode desktop` build writes to `dist-desktop/` with no SW or analytics. Scripts:
> `build:desktop` and `dev:desktop`. Remaining direct uses: `navigator.serviceWorker` in
> `RssFeeds.tsx` (SW message listener, a no-op without a SW) and `KeywordPushControls.tsx` (Web
> Push UI, hidden on desktop in Phase 1).

1. Move the browser implementations into `src/lib/platform/web/` and add a `src/lib/platform/index.ts`
   facade. Update imports.
2. Add the `runtime.ts` + `__DESKTOP__` define (always `false` for now) and the `vite --mode desktop`
   config branch (outDir, no SW).
3. Wrap direct accesses to `window.confirm`, `Notification`, `navigator.share`,
   `navigator.serviceWorker` and `window.open` behind platform functions. Check with
   `rg "window\.open|Notification\b|serviceWorker|navigator\.share" src`.
4. Wrap secret settings behind a `secretStore` interface (`get/set/delete`, async). The web
   implementation still reads `localStorage` through Zustand. The `SECRET_SETTINGS_KEYS` list
   already exists.
5. Isolate `useRssRefreshScheduler`'s `document.hidden` guard behind a `shouldThrottleWhenHidden()`
   platform flag.
6. Checks: `npm run typecheck && npm test && npm run build`, then confirm `dist/` is byte-for-byte
   equivalent in behaviour (SW build id may change).

### Phase 1: Tauri shell MVP (`2.0.0-beta.x`, desktop only)

1. `npm i -D @tauri-apps/cli` and `npm i @tauri-apps/api`, then `npx tauri init` with:
   identifier `app.veillerss.desktop` (to confirm), `frontendDist: ../dist-desktop`,
   `devUrl: http://localhost:5174`, `beforeDevCommand: npm run dev -- --mode desktop`,
   `beforeBuildCommand: npm run build:desktop`.
2. Scripts: `build:desktop` (`tsc -b && vite build --mode desktop`), `tauri:dev`, `tauri:build`.
   Add `src-tauri/target/` and `dist-desktop/` to `.gitignore` and `.dockerignore`.
3. Rust: `feed_fetch.rs` + `net_guard.rs` (§3.2) with tests.
4. Plugins: `notification`, `dialog`, `clipboard-manager`, `opener`, `window-state`,
   `single-instance`, `log` (logs must never contain API keys or prompts).
5. Desktop implementations: `fileService` (native save/open dialogs: backups, OPML, Markdown export),
   `dialogService` (native `ask()` with title and button labels, which the web version cannot
   provide), `clipboardService`, `shareService` (Phase 1: copy; Phase 3: `NSSharingServicePicker`),
   and `keywordNotifications` (native).
6. Secrets: `secrets.rs` using the `keyring` crate (Keychain service `Veille RSS`). On first desktop
   launch, an empty Keychain means nothing to migrate. Keys typed in Settings go straight to the
   Keychain and are **never** written to `localStorage`.
7. Local AI: `local_ai_chat` command that only accepts `127.0.0.1` / `localhost` / `::1` targets
   with a size cap and timeout. `localAiService.ts` and `appleFmService.ts` use it on desktop. On
   desktop, the Apple FM settings call `fm serve` directly (`http://127.0.0.1:1976`) and the relay
   URL field and mkcert instructions are hidden.
8. macOS shell: native menu bar (File: New source ⌘N, Import OPML, Export backup; View: All/Unread/
   Saved ⌘1–3, Trends ⌘T, text size ⌘+/⌘−; Article: open in browser ⌘↩, save ⌘S, mark read ⌘U),
   overlay title bar (`titleBarStyle: Overlay`, `hiddenTitle`) adapted to `AppNavRail`, vibrancy
   on the sidebar, and min window size 900×600.
9. UI differences: hide the PWA install sections (`InstallAppSection`, `PwaPrompts`,
   `IosInstallSteps`), `KeywordPushControls` remote-push options and Vercel analytics. Add an
   onboarding step **"Importer depuis la version web"** that uses the existing backup flow.
10. External links open in the default browser through `opener`, never inside the webview.
11. Check in WKWebView: `trend.worker.ts`, IndexedDB quota/persistence, Radix portals,
    `fake-indexeddb` tests still pass, fonts (`@fontsource-variable/*` bundled locally), and
    `backdrop-filter`.
12. Tests: Vitest with `@tauri-apps/api/mocks` (`mockIPC`) for the desktop platform modules,
    `cargo test` for Rust, plus a manual smoke checklist (add source, refresh 200 catalog feeds,
    offline packs, backup round-trip, translation, briefing).

**Exit criteria:** the full catalog (`npm run check:feeds` list) refreshes from the desktop app with
a failure rate equal to or lower than Vercel's, and all existing features work except
PWA-specific ones.

### Phase 2: distribution (`2.0.0`)

1. Apple Developer ID certificate, hardened runtime, notarization (`APPLE_ID`, `APPLE_PASSWORD`/
   app-specific password or API key, `APPLE_TEAM_ID`), all as CI secrets, never committed.
2. Universal binary (`--target universal-apple-darwin`) and a DMG with a background image and an
   app-icon set generated from `public/app-icon-*.png` (`npx tauri icon`).
3. `tauri-plugin-updater` with signed `latest.json` attached to GitHub Releases. The signing private
   key is stored only in CI secrets. Add an **"Mises à jour"** section in À propos, replacing the
   PWA update banner on desktop.
4. GitHub Actions workflow `desktop-release.yml` (`tauri-apps/tauri-action`) triggered by `v*`
   tags. Web CI stays as it is. Vercel builds only `npm run build`, as today.
5. Release process (update `AGENTS.md`): the version in `package.json` must match
   `src-tauri/tauri.conf.json` and `Cargo.toml` (add a `scripts/sync-version.mjs` check to
   `npm test`). Release notes: **Vercel is still the recommended route**, Docker is self-hosting,
   and the Mac app is an additional native option.
6. README (French, non-technical first): new section **"Application Mac"** (download, first launch,
   import from the web version), plus a technical subsection. Add a desktop screenshot to
   `public/screenshots/`, then update `README.md` **and** `manifest.webmanifest` with its real
   dimensions.
7. Optional: Mac App Store build later. This needs the sandbox entitlement, which constrains
   background work and file access. Keep it out of scope for 2.0.

### Phase 3: native features (`2.1`–`2.3`)

These features make the Mac app worth installing.

#### 3a. Menu bar mode and true background monitoring
- Tray icon (core Tauri 2 tray API) with unread count, the last 5 keyword alerts, "Actualiser
  maintenant", "Nouvelle source…", "Ouvrir Veille RSS" and "Quitter".
- Closing the window hides it. The app keeps running and refreshing (`RunEvent::ExitRequested` →
  `prevent_exit`), as a user setting ("Continuer la veille en arrière-plan").
- MVP implementation: keep the hidden webview running the existing `useRssRefreshScheduler` with
  WebView background throttling turned off (Tauri `backgroundThrottling` window option, available
  on recent macOS versions; confirm the supported versions when implementing). Phase 4 moves the
  scheduler into Rust.
- Dock badge with unread or alert count (`window.setBadgeCount`). Launch at login via
  `tauri-plugin-autostart`.
- Native notifications grouped by keyword. Clicking one opens the matching article in the reader
  (deep link into the store).
- Respect Low Power Mode and metered networks: back off refresh intervals (`refreshQueue.ts` already
  has backoff logic to extend).

#### 3b. Global quick capture and command palette
- `tauri-plugin-global-shortcut`: ⌥⌘V opens a small floating panel (separate window,
  always-on-top) with: add the URL from the clipboard as a source, search all articles, jump to a
  trend, or ask for a briefing on the current selection.
- In-app ⌘K command palette shared with the web build. It is useful on web too and costs nothing
  extra.

#### 3c. Get into the app from anywhere
- URL scheme `veillerss://add?url=…` and `veillerss://article/<id>` via `tauri-plugin-deep-link`.
  This replaces the PWA `share_target` on desktop.
- macOS **Services** menu entry "Ajouter à Veille RSS" for selected URLs in any app. A Share
  Extension for Safari can come later, because it needs an App Extension target.
- Drag and drop: drop a URL or an `.opml`/backup file on the window or Dock icon.

#### 3d. Native Apple Foundation Models
- Swift bridge (Tauri plugin with a Swift package, or a small signed sidecar) that calls the
  `FoundationModels` framework in-process. No `fm serve`, no relay, no port. Detect availability at
  runtime and show the provider only when Apple Intelligence is available.
- Streaming tokens into the briefing panel for perceived speed.
- Keep the web route through `scripts/apple-fm-bridge.mjs` unchanged for PWA users.

#### 3e. Full-text extraction (fixes truncated feeds)
- Rust `extract_article(url)` uses the same network guard as `fetch_feed`, plus a Readability-style
  extractor (for example the `dom_smoothie` or `readability` crates; check which is maintained and
  how good its output is), then `ammonia` sanitizing. DOMPurify still runs on the TS side.
- Reader: "Lire l'article complet" button. Offline packs (`offlineReading.ts`) get real full text
  instead of the feed excerpt, which makes `fullText: true` the common case.
- Per-feed setting "Toujours extraire le texte complet".
- Respect publishers: extract only on user action or for feeds the user opts in, rate-limit per
  host, and use no paywall-bypass behaviour.

#### 3f. Native share and export
- `NSSharingServicePicker` (Swift) gives a real share sheet (Messages, Mail, Notes, AirDrop).
- PDF export of briefings with `WKWebView.createPDF` (Swift) or the print dialog.
- "Exporter vers un dossier": write saved articles and briefings as Markdown with YAML front matter
  to a chosen folder (works with Obsidian and iA Writer), using a security-scoped bookmark so access
  survives restarts.

### Phase 4: data engine and analysis (`2.4`–`2.6`)

#### 4a. SQLite storage (desktop)
- `rusqlite` (bundled) database in the app data dir, tables `feeds`, `items`, `meta`,
  `keyword_alerts`, `briefings` and `fts_items` (FTS5 with an `unicode61 remove_diacritics 2`
  tokenizer, matching `foldForMatching.mjs`).
- Implement a `PersistStorage` adapter (`src/lib/storage/sqliteStorage.ts`) with the same contract
  as `indexedDBStorage.ts`, so the Zustand stores do not change. One-time migration copies
  IndexedDB → SQLite, then marks the old store migrated (keep it for one version as a rollback).
- Gains: an unlimited archive (years of articles), instant search over large archives, and data the
  Rust scheduler can read and write while the webview is closed.

#### 4b. Rust-owned scheduler
- Move refresh, dedup (`rssDeduplication.ts` rules) and keyword matching (the
  `server/keywordPush.mjs` logic) into Rust, writing directly to SQLite. The webview subscribes to
  `items-updated` events. This gives true background monitoring with low energy use, with the
  window fully closed.
- Keep the TS implementations for web. Share **test fixtures** (feeds and expected items) between
  `vitest` and `cargo test` to prevent drift.

#### 4c. Powerful search
- Query syntax: `"exact phrase"`, `-exclude`, `source:lemonde`, `after:2026-11-01`, `is:saved`, and
  saved searches using it (the `RssSavedSearch` type exists already).
- Optional **semantic search and clustering**: local embeddings (Apple `NLContextualEmbedding` via
  Swift, or an Ollama embedding model) stored in SQLite (`sqlite-vec`). Use them to:
  - find related articles across languages ("autres sources qui couvrent le sujet" becomes much more
    accurate than term overlap);
  - group trend topics by meaning instead of shared terms, as an optional mode of
    `trendAnalysis.ts` / `topicGraph.ts`.

#### 4d. Scheduled briefings
- "Briefing du matin": at a time the user chooses, generate the period briefing with the configured
  provider (including on-device Apple FM, so it can be free and private), store it, send a native
  notification, and optionally export to the Markdown folder (3f) or as PDF.
- Weekly digest per source group or per watched keyword.

#### 4e. Spotlight
- Index saved articles and briefings with CoreSpotlight (Swift), so ⌘Space → "élections" finds them
  and opens `veillerss://article/<id>`.

### Phase 5: later options

- **Web ↔ Mac sync** without an account: automatic encrypted backup to a folder the user picks
  (for example iCloud Drive) on a schedule, plus "importer la dernière sauvegarde" on the web. True
  merge sync (CRDT or last-write-wins per record) is a separate project and needs a separate design.
- **Watch pages without RSS**: monitor a URL plus a CSS selector and turn changes into feed items.
  This is possible on desktop because Rust is not limited by CORS, and it uses the same network
  guard.
- **Shortcuts / App Intents**: "Obtenir le briefing", "Ajouter une source" and "Articles
  sauvegardés aujourd'hui" for the Shortcuts app.
- Newsletter-to-feed (IMAP folder → items), and podcast enclosures with a native audio player.
- iOS/iPadOS using Tauri mobile. This is unlikely to be worth it while the PWA covers mobile well.

---

## 5. Changes to existing files (summary)

| File | Change | Phase |
| --- | --- | --- |
| `vite.config.ts` | `mode`-aware config: `__DESKTOP__` define, `dist-desktop`, skip SW plugin in desktop mode. Web branch unchanged. | 0 |
| `package.json` | `build:desktop`, `tauri`, `tauri:dev`, `tauri:build`; deps `@tauri-apps/api`, `@tauri-apps/plugin-*`; devDep `@tauri-apps/cli` | 0–1 |
| `src/main.tsx`, `src/App.tsx` | SW, install capture and analytics only on web | 0 |
| `src/lib/platform/*` | facade + `web/` + `desktop/` | 0–1 |
| `src/lib/rss/rssFetchService.ts` | desktop transport branch | 1 |
| `src/stores/settingsStore.ts` | secrets through `secretStore` (Keychain on desktop) | 0–1 |
| `src/lib/ai/localAiService.ts`, `appleFmService.ts` | desktop routes through Rust | 1 / 3d |
| `src/lib/hooks/useRssRefreshScheduler.ts` | platform throttling flag | 0 |
| `src/components/pwa/*`, `onboarding/*`, `settings/SettingsModal.tsx` | hide PWA bits on desktop, add web→Mac import step, updater section | 1–2 |
| `.gitignore`, `.dockerignore` | `dist-desktop/`, `src-tauri/target/`, `src-tauri/gen/` | 1 |
| `AGENTS.md` | desktop section: checks (`cargo test`, `npm run tauri build`), version sync, signing secrets rule, "never ship `tauri-plugin-http` with a wildcard scope" | 1–2 |
| `README.md`, `manifest.webmanifest` | Mac app section and screenshot (with real dimensions) | 2 |
| `vercel.json`, `api/*`, `docker/*`, `Dockerfile` | **no change** | — |

---

## 6. Verification matrix

| Check | Web | Docker | Desktop |
| --- | --- | --- | --- |
| `npm run typecheck` / `npm test` | ✓ | ✓ | ✓ (with `mockIPC` tests) |
| `npm run build` → `dist/` has no Tauri code | ✓ | ✓ | — |
| `node --check docker/server.mjs`, `docker compose config`, `docker build` | — | ✓ | — |
| `cargo clippy -- -D warnings`, `cargo test` (net guard, redirects, size cap) | — | — | ✓ |
| `npm run tauri build` (universal, signed, notarized in CI) | — | — | ✓ |
| Catalog refresh success rate vs. Vercel (`npm run check:feeds` list) | baseline | ≈ | ≥ baseline |
| Manual: offline packs, backup round-trip web→Mac, notifications, updater from N−1 | ✓ | ✓ | ✓ |

---

## 7. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| The SSRF guard in Rust drifts from `api/rss-proxy.ts` | Shared table of test cases (JSON fixtures) run by both Vitest and `cargo test`. |
| WKWebView quirks (Safari engine) | The app already supports Safari and iOS. Spike in week 1 on workers, IndexedDB, fonts and `backdrop-filter`. |
| IndexedDB data lost on reinstall or bundle-id change | Freeze the bundle identifier before the first public build. Offer automatic local backups. Phase 4 moves to SQLite in a known path. |
| Notarization or signing secrets leak | Use CI secrets only. Add `.p12`, `.p8` and the updater key patterns to `.gitignore`, and document them in `AGENTS.md`. |
| Background mode drains the battery | Off by default until Phase 4b. Respect intervals and backoff, and pause on Low Power Mode. |
| Swift bridges add build complexity | Keep them behind feature flags. Phases 1–2 ship pure Rust and TS. |
| Desktop work slows web releases | The Phase 0 facade means most features land once for both. Desktop-only features stay in `platform/desktop` and `src-tauri`. |

---

## 8. Suggested order and effort (one developer)

| Step | Effort |
| --- | --- |
| Phase 0: platform facade, build modes | 2–3 days |
| Phase 1: Tauri MVP (fetcher, Keychain, native services, menus) | 1.5–2 weeks |
| Phase 2: signing, updater, CI, docs | 3–5 days |
| Phase 3a–3c: menu bar, background, shortcuts, deep links | 1–1.5 weeks |
| Phase 3d–3f: Apple FM native, full text, share/export | 1.5–2 weeks |
| Phase 4: SQLite, Rust scheduler, search, scheduled briefings, Spotlight | 3–4 weeks |

**First concrete step:** Phase 0, items 1–3, as a single web-only PR. It is low risk, testable with
the existing suite, and every later step depends on it.
