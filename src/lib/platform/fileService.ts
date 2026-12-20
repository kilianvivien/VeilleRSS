/**
 * Enregistrement et ouverture de fichiers. Point d'entrée stable :
 * l'implémentation navigateur (Blob + ancre, input[type=file]) vit dans
 * `web/file.ts` ; la version de bureau utilisera les dialogues natifs.
 */
export { openFileDialog, saveFile } from './web/file'
