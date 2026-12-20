/**
 * Partage d'un contenu. Point d'entrée stable : l'implémentation navigateur
 * (Web Share puis presse-papiers) vit dans `web/share.ts`.
 *
 * Toute future branche de bureau devra préserver la contrainte de
 * `shareOrCopy` : aucun `await` avant `navigator.share` côté web, qui exige
 * le geste utilisateur encore actif.
 */
export { shareOrCopy } from './web/share'
export type { ShareableContent, ShareOutcome } from './web/share'
