import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { GET as getRssFeed } from './api/rss-proxy.ts'

type ProxyRequest = { url?: string }
type ProxyResponse = {
  writeHead: (status: number, headers: Record<string, string>) => void
  end: (body?: string) => void
}

async function handleRssProxy(req: ProxyRequest, res: ProxyResponse) {
  try {
    const requestUrl = new URL(req.url ?? '', 'http://localhost')
    const response = await getRssFeed(new Request(requestUrl))
    const body = await response.text()
    res.writeHead(response.status, { ...Object.fromEntries(response.headers), 'cache-control': 'no-store' })
    res.end(body)
  } catch (error) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(error instanceof Error ? error.message : 'RSS proxy failed')
  }
}

/**
 * Proxy RSS local : les flux refusent presque tous les requêtes CORS du
 * navigateur, le serveur Vite rapatrie donc le XML côté Node.
 *
 * Monté sur DEUX chemins, à dessein :
 *  - `/__rss-proxy` en dev, chemin qu'utilise `rssFetchService` sous `vite dev` ;
 *  - `/api/rss-proxy` en preview, chemin de la fonction Vercel de production.
 *
 * Sans le second, `npm run preview` sert un build qui ne peut charger aucun
 * flux — or c'est le seul mode où le service worker est actif, donc le seul
 * banc d'essai possible pour le hors-ligne et les mises à jour.
 */
function rssDevProxyPlugin(): Plugin {
  return {
    name: 'veille-web-rss-dev-proxy',
    configureServer(server) {
      server.middlewares.use('/__rss-proxy', handleRssProxy)
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/rss-proxy', handleRssProxy)
    },
  }
}


const SW_TEMPLATE_PATH = path.resolve(import.meta.dirname, 'src/pwa/sw.template.js')

/**
 * Ressources publiques non hachées, précachées en best-effort par le SW.
 * Leur contenu entre dans le calcul du BUILD_ID : remplacer une icône doit
 * suffire à déclencher une mise à jour.
 */
const SW_OPTIONAL_PRECACHE = [
  '/manifest.webmanifest',
  '/favicon.ico',
  '/favicon-64.png',
  '/favicon-dark-64.png',
  '/app-icon-light.png',
  '/app-icon-dark.png',
  '/apple-touch-icon.png',
  '/pwa-192.png',
  '/pwa-512.png',
  '/pwa-maskable-192.png',
  '/pwa-maskable-512.png',
]

/**
 * Génère `dist/sw.js` à partir de `src/pwa/sw.template.js`.
 *
 * Remplace le `CACHE_VERSION` incrémenté à la main, qu'il suffisait d'oublier
 * pour laisser les visiteurs sur une coquille périmée. Le plugin travaille
 * dans `generateBundle` pour avoir accès au graphe Rollup : on distingue ainsi
 * le graphe STATIQUE de l'entrée (à précacher, sinon pas de démarrage hors
 * connexion) des chunks dynamiques, précachés au mieux pour les vues locales
 * et mis en cache à l’usage pour le reste.
 *
 * Le BUILD_ID est DÉTERMINISTE — hachage des sorties, pas d'horodatage : deux
 * builds au contenu identique ne doivent pas déclencher de fausse bannière
 * « nouvelle version ».
 */
function serviceWorkerPlugin(): Plugin {
  return {
    name: 'veille-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find(
        (file) => file.type === 'chunk' && file.isEntry
      )
      if (!entry || entry.type !== 'chunk') {
        this.error("Aucun chunk d'entrée : service worker non généré.")
        return
      }

      // Parcours du graphe statique depuis l'entrée, CSS compris.
      const critical = new Set<string>([`/${entry.fileName}`])
      const walk = (fileName: string, paths: Set<string>) => {
        const chunk = bundle[fileName]
        if (!chunk || chunk.type !== 'chunk') return
        for (const css of chunk.viteMetadata?.importedCss ?? []) paths.add(`/${css}`)
        for (const dependency of chunk.imports) {
          if (paths.has(`/${dependency}`)) continue
          paths.add(`/${dependency}`)
          walk(dependency, paths)
        }
      }
      walk(entry.fileName, critical)

      // Disponibles hors connexion sans charger ni évaluer ces vues dans la page au démarrage.
      const offlineViews = new Set<string>()
      const offlineViewNames = new Set(['ConstellationView', 'TrendBriefingPanel', 'FeedCatalogModal', 'SettingsModal', 'OnboardingTour', 'KeywordPushControls', 'offlineReading'])
      for (const file of Object.values(bundle)) {
        if (file.type === 'asset' && /^assets\/trend\.worker-.*\.js$/.test(file.fileName)) {
          offlineViews.add(`/${file.fileName}`)
        }
        if (file.type !== 'chunk' || !offlineViewNames.has(file.name)) continue
        offlineViews.add(`/${file.fileName}`)
        walk(file.fileName, offlineViews)
      }
      for (const asset of critical) offlineViews.delete(asset)

      const assetManifest = Object.keys(bundle)
        .filter((fileName) => fileName.startsWith('assets/'))
        .map((fileName) => `/${fileName}`)
        .sort()

      const template = readFileSync(SW_TEMPLATE_PATH, 'utf8')
      const hash = createHash('sha256').update(template)
      for (const file of Object.values(bundle).sort((a, b) =>
        a.fileName.localeCompare(b.fileName)
      )) {
        hash.update(file.fileName)
        hash.update(file.type === 'chunk' ? file.code : Buffer.from(file.source))
      }
      for (const url of SW_OPTIONAL_PRECACHE) {
        hash.update(readFileSync(path.resolve(import.meta.dirname, 'public', url.slice(1))))
      }
      const buildId = hash.digest('hex').slice(0, 12)

      const source = template
        .replace('__BUILD_ID__', buildId)
        .replace(
          /\/\*__PRECACHE_CRITICAL_ASSETS__\*\/\s*\[\]/,
          JSON.stringify([...critical].sort())
        )
        .replace(/\/\*__PRECACHE_OPTIONAL__\*\/\s*\[\]/, JSON.stringify(SW_OPTIONAL_PRECACHE))
        .replace(/\/\*__PRECACHE_LAZY_ASSETS__\*\/\s*\[\]/, JSON.stringify([...offlineViews].sort()))
        .replace(/\/\*__ASSET_MANIFEST__\*\/\s*\[\]/, JSON.stringify(assetManifest))

      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

/**
 * Version affichée dans « À propos ». Lue depuis package.json pour qu'un
 * `npm version` suffise : aucune constante à re-synchroniser à la main.
 */
const APP_VERSION = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8')
).version as string

/**
 * Mode `desktop` (`vite --mode desktop`) : build destiné à la webview de
 * l'application Mac (Tauri, voir docs/desktop-tauri-plan.md).
 *
 * - `__DESKTOP__` vaut `true` : le code propre au web (service worker,
 *   analytics Vercel, installation PWA) est éliminé du bundle ;
 * - pas de service worker : il ne fonctionne pas sur le protocole de Tauri ;
 * - sortie dans `dist-desktop/`, pour ne jamais mélanger avec le `dist/`
 *   servi par Vercel et Docker.
 *
 * Tous les autres modes produisent exactement le build web habituel.
 */
const DESKTOP_MODE = 'desktop'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const desktop = mode === DESKTOP_MODE

  return {
    define: {
      __APP_VERSION__: JSON.stringify(APP_VERSION),
      __DESKTOP__: JSON.stringify(desktop),
    },
    plugins: [react(), rssDevProxyPlugin(), ...(desktop ? [] : [serviceWorkerPlugin()])],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, './src'),
      },
    },
    build: {
      outDir: desktop ? 'dist-desktop' : 'dist',
      rollupOptions: {
        output: {
          /**
           * React est isolé pour que le cache d'assets NON versionné du service
           * worker le conserve d'un déploiement à l'autre : son nom haché ne
           * change que si React change. Volontairement limité à React —
           * `lucide-react` est déjà tree-shaké par icône, et `@google/genai` est
           * séparé naturellement par les imports dynamiques de
           * `translationService`, qu'un chunk manuel viendrait contrarier.
           */
          manualChunks: (id) =>
            /node_modules\/(react|react-dom|scheduler)\//.test(id) ? 'vendor-react' : undefined,
        },
      },
    },
    server: {
      port: 5174,
      strictPort: true,
    },
  }
})
