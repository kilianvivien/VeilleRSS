import { afterEach, describe, expect, it, vi } from 'vitest'
import { isDesktop, platformKind, shouldThrottleWhenHidden } from './runtime'

const registration = { showNotification: vi.fn(async () => {}) }
let registrationResult: typeof registration | null = registration
vi.mock('@/lib/pwa/pwaService', () => ({
  getServiceWorkerRegistration: async () => registrationResult,
}))

const { getNotificationPermission, requestNotificationPermission, showLocalNotification } =
  await import('./notificationService')

describe('runtime', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  })

  it('reste web dans un build web, même si une webview Tauri est détectée', () => {
    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
    expect(isDesktop()).toBe(false)
    expect(platformKind()).toBe('web')
    expect(shouldThrottleWhenHidden()).toBe(true)
  })
})

describe('notificationService (web)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    registration.showNotification.mockClear()
    registrationResult = registration
  })

  it('signale une API absente', async () => {
    vi.stubGlobal('Notification', undefined)
    expect(getNotificationPermission()).toBe('unsupported')
    expect(await requestNotificationPermission()).toBe('unsupported')
  })

  it('relaie la permission du navigateur', async () => {
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => 'granted' })
    expect(getNotificationPermission()).toBe('default')
    expect(await requestNotificationPermission()).toBe('granted')
  })

  it('affiche via le service worker avec les icônes de la PWA', async () => {
    const shown = await showLocalNotification({ title: 'Veille : climat', body: 'Titre', tag: 'veille-kw-climat' })
    expect(shown).toBe(true)
    expect(registration.showNotification).toHaveBeenCalledWith('Veille : climat', {
      body: 'Titre',
      tag: 'veille-kw-climat',
      icon: '/pwa-192.png',
      badge: '/favicon-64.png',
      data: undefined,
    })
  })

  it('renvoie false sans service worker', async () => {
    registrationResult = null
    expect(await showLocalNotification({ title: 't', body: 'b' })).toBe(false)
  })
})
