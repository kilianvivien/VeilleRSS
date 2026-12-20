/** Ouverture d'un lien externe — implémentation navigateur. */
export async function openExternalUrl(url: string): Promise<void> {
  if (!url) return
  window.open(url, '_blank', 'noopener,noreferrer')
}
