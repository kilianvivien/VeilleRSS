/**
 * Détection de la plateforme d'exécution : web (Vercel, Docker, dev Vite) ou
 * application de bureau (Tauri, à venir — voir docs/desktop-tauri-plan.md).
 *
 * Deux notions distinctes :
 *
 * - `IS_DESKTOP_BUILD` / `__DESKTOP__` : constante de BUILD, `true` seulement
 *   avec `vite --mode desktop`. Elle décide de ce qui entre dans le bundle
 *   (service worker, analytics, modules natifs). Pour que le code de bureau
 *   disparaisse du build web, garder un import dynamique derrière
 *   `if (__DESKTOP__)` écrit tel quel : la constante est remplacée par un
 *   littéral et la branche morte est éliminée.
 * - `isDesktop()` : constat d'EXÉCUTION, vrai seulement dans la fenêtre Tauri.
 *   Un build de bureau ouvert dans un navigateur (`npm run dev:desktop`) reste
 *   web à l'exécution et doit continuer de fonctionner.
 */

export type PlatformKind = 'web' | 'desktop'

export const IS_DESKTOP_BUILD: boolean = __DESKTOP__

/** Vrai dans la webview Tauri d'un build de bureau. */
export function isDesktop(): boolean {
  return __DESKTOP__ && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function platformKind(): PlatformKind {
  return isDesktop() ? 'desktop' : 'web'
}

/**
 * Le planificateur suspend ses ticks quand la page est masquée : sur le web,
 * cela évite de solliciter le proxy depuis un téléphone verrouillé. L'app de
 * bureau, elle, doit continuer la veille fenêtre fermée (mode barre de menus).
 */
export function shouldThrottleWhenHidden(): boolean {
  return !isDesktop()
}
