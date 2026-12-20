/** `unsupported` : l'API n'existe pas (Safari iOS hors PWA installée…). */
export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'

export interface LocalNotification {
  title: string
  body: string
  /** Un bandeau par étiquette : le suivant remplace le précédent. */
  tag?: string
  data?: Record<string, unknown>
}
