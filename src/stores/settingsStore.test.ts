import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachSecretStore, useSettingsStore } from './settingsStore'
import { webSecretStore, type SecretKey, type SecretStore } from '@/lib/platform/secretStore'

describe('settingsStore — migration', () => {
  it('efface les fournisseurs retirés et les réglages hérités, garde le reste', async () => {
    const migrate = useSettingsStore.persist.getOptions().migrate!
    const migrated = (await migrate(
      {
        theme: 'dark',
        aiProvider: 'vertex',
        translationAiProvider: 'cliproxy',
        rssAiProvider: 'mistral',
        geminiApiKey: 'cle-gemini',
        vertexApiKey: 'cle-vertex',
        cliProxyApiKey: 'cle-cliproxy',
        cliProxyBaseUrl: 'http://127.0.0.1:8317/v1',
        translationVertexModel: 'x',
        nvidiaApiKey: 'cle-nvidia',
        headerTitle: 'Revue de Presse',
        mcpAgent: { enabled: false },
        mistralModel: 'mistral-large-latest',
      },
      4
    )) as unknown as Record<string, unknown>

    expect(migrated).toEqual({
      theme: 'dark',
      aiProvider: undefined,
      translationAiProvider: undefined,
      rssAiProvider: 'mistral',
      geminiApiKey: 'cle-gemini',
      mistralModel: 'mistral-large-latest',
    })
  })
})

describe('settingsStore — magasin de secrets', () => {
  const persistedSettings = () =>
    JSON.parse(localStorage.getItem('veille-web-settings') ?? '{}').state as Record<string, unknown>

  afterEach(() => {
    useSettingsStore.getState().resetSettings()
    localStorage.clear()
  })

  it('garde les clés dans les réglages persistés sur le web', async () => {
    const detach = await attachSecretStore(webSecretStore)
    useSettingsStore.getState().updateSettings({ geminiApiKey: 'cle-web' })

    expect(persistedSettings().geminiApiKey).toBe('cle-web')
    detach()
  })

  it('confie les clés à un magasin externe et les retire du stockage local', async () => {
    useSettingsStore.getState().updateSettings({ mistralApiKey: 'cle-heritee', theme: 'dark' })
    const saved = new Map<SecretKey, string | undefined>()
    const store: SecretStore = {
      persistsWithSettings: false,
      load: vi.fn(async () => ({ geminiApiKey: 'cle-trousseau' })),
      save: vi.fn(async (key: SecretKey, value: string | undefined) => {
        saved.set(key, value)
      }),
    }

    const detach = await attachSecretStore(store)

    // Hydratation depuis le magasin, migration de la clé déjà présente.
    expect(useSettingsStore.getState().geminiApiKey).toBe('cle-trousseau')
    expect(useSettingsStore.getState().mistralApiKey).toBe('cle-heritee')
    expect(saved.get('mistralApiKey')).toBe('cle-heritee')

    // Plus aucun secret dans le localStorage, le reste est conservé.
    expect(persistedSettings()).not.toHaveProperty('geminiApiKey')
    expect(persistedSettings()).not.toHaveProperty('mistralApiKey')
    expect(persistedSettings().theme).toBe('dark')

    // Les modifications suivantes partent vers le magasin, effacement compris.
    useSettingsStore.getState().updateSettings({ openrouterApiKey: 'cle-or', mistralApiKey: '' })
    expect(saved.get('openrouterApiKey')).toBe('cle-or')
    expect(saved.get('mistralApiKey')).toBeUndefined()
    expect(saved.has('mistralApiKey')).toBe(true)
    expect(persistedSettings()).not.toHaveProperty('openrouterApiKey')

    detach()
    useSettingsStore.getState().updateSettings({ albertApiKey: 'cle-apres' })
    expect(saved.has('albertApiKey')).toBe(false)
    expect(persistedSettings().albertApiKey).toBe('cle-apres')
  })
})
