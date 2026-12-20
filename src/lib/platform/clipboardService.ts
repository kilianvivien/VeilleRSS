/**
 * Presse-papiers. Point d'entrée stable pour l'application : l'implémentation
 * navigateur vit dans `web/clipboard.ts`, la version de bureau viendra
 * s'aiguiller ici (voir `runtime.ts`).
 */
export { copyToClipboard, readFromClipboard } from './web/clipboard'
