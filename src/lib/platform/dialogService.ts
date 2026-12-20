/**
 * Dialogues de confirmation. Point d'entrée stable : l'implémentation
 * navigateur (`window.confirm`) vit dans `web/dialog.ts` ; la version de
 * bureau pourra restituer titre et libellés des boutons.
 */
export { confirmDialog } from './web/dialog'
