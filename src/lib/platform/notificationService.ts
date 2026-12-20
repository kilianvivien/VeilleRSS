/**
 * Notifications locales. Point d'entrée stable : l'implémentation navigateur
 * (Web Notifications via le service worker) vit dans `web/notifications.ts` ;
 * la version de bureau utilisera les notifications natives de macOS.
 */
export {
  getNotificationPermission,
  requestNotificationPermission,
  showLocalNotification,
} from './web/notifications'
export type { LocalNotification, NotificationPermissionState } from './notificationTypes'
