/**
 * Notifications locales — implémentation navigateur.
 *
 * Les bandeaux passent par le service worker (`showNotification`) : c'est la
 * seule voie acceptée par Android et par la PWA iOS, et le worker gère le
 * clic. Hors production, ou sans worker, rien n'est affiché.
 */
import { getServiceWorkerRegistration } from '@/lib/pwa/pwaService'
import type { LocalNotification, NotificationPermissionState } from '../notificationTypes'

export function getNotificationPermission(): NotificationPermissionState {
  // `Notification` n'existe pas dans Safari iOS en mode navigateur : il faut
  // que l'application soit installée sur l'écran d'accueil.
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

/**
 * À appeler sans `await` préalable dans un gestionnaire de clic : Safari
 * rejette silencieusement toute demande qui n'est plus portée par le geste.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.requestPermission()
}

export async function showLocalNotification(notification: LocalNotification): Promise<boolean> {
  const registration = await getServiceWorkerRegistration()
  if (!registration) return false
  await registration.showNotification(notification.title, {
    body: notification.body,
    tag: notification.tag,
    icon: '/pwa-192.png',
    badge: '/favicon-64.png',
    data: notification.data,
  })
  return true
}
