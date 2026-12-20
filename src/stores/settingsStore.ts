import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { Settings } from '@/types/settings'
import { defaultSettings, SECRET_SETTINGS_KEYS, SETTINGS_KEYS } from '@/lib/constants/settingsDefaults'
import { isKnownProvider } from '@/lib/ai/providerRegistry'
import { getSecretStore, webSecretStore, type SecretStore } from '@/lib/platform/secretStore'

const PROVIDER_SELECTION_FIELDS = ['aiProvider', 'translationAiProvider', 'rssAiProvider'] as const

/**
 * Magasin des secrets actif. Sur le web, les clés restent dans l'état
 * persisté ; un magasin externe (trousseau de l'app de bureau) les en retire.
 */
let secretStore: SecretStore = webSecretStore

/**
 * Réglages de l'outil de veille.
 *
 * Sur le web, tout est persisté dans le localStorage du navigateur : l'outil
 * tourne localement et n'envoie les clés qu'aux fournisseurs IA configurés
 * par l'utilisateur. Les clés passent par `SecretStore` pour que l'app de
 * bureau puisse les confier au trousseau macOS.
 */
interface SettingsState extends Settings {
  updateSettings: (updates: Partial<Settings>) => void
  resetSettings: () => void
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      ...defaultSettings,

      updateSettings: (updates) => {
        set((state) => ({
          ...state,
          ...updates,
        }))
      },

      resetSettings: () => {
        set({ ...defaultSettings })
      },
    }),
    {
      name: 'veille-web-settings',
      storage: createJSONStorage(() => localStorage),
      version: 5,
      partialize: (state) => (secretStore.persistsWithSettings ? state : omitSecrets(state)),
      /**
       * v2 : le modèle Mistral par défaut passe de `small` à `medium`.
       * Les réglages persistés contiennent toujours une valeur explicite —
       * `defaultSettings` l'y écrit dès la première visite. On ne remplace
       * donc que l'ancien défaut, jamais un modèle réellement choisi.
       * v3 : les sélections Vertex AI et CLIProxyAPI reviennent au fournisseur
       * par défaut ; les clés et modèles enregistrés restent intacts.
       * v4 : NVIDIA est retiré. Ses sélections et ses secrets persistés sont effacés.
       * v5 : Vertex AI et CLIProxyAPI sont supprimés du code. Leurs clés, adresses
       * et modèles persistés sont effacés ; toute sélection d'un fournisseur
       * inconnu du registre revient au fournisseur par défaut. Les réglages
       * hérités de DiploRevue (mise en page, Revue Magique…) sont abandonnés :
       * seuls les champs de `SETTINGS_KEYS` survivent.
       */
      migrate: (persisted, version) => {
        const state = persisted as Partial<Settings> | undefined
        const migrated = { ...state }
        if (version < 2 && migrated.mistralModel === 'mistral-small-latest') {
          migrated.mistralModel = defaultSettings.mistralModel
        }
        if (version < 5) {
          for (const field of PROVIDER_SELECTION_FIELDS) {
            if (migrated[field] && !isKnownProvider(migrated[field])) {
              migrated[field] = undefined
            }
          }
          const known = new Set<string>(SETTINGS_KEYS)
          const obsolete = migrated as Record<string, unknown>
          for (const key of Object.keys(obsolete)) {
            if (!known.has(key)) delete obsolete[key]
          }
        }
        return migrated as SettingsState
      },
    }
  )
)

function omitSecrets(state: SettingsState): SettingsState {
  const persisted = { ...state }
  for (const key of SECRET_SETTINGS_KEYS) delete persisted[key]
  return persisted
}

/**
 * Branche le magasin de secrets de la plateforme sur le store des réglages.
 *
 * Sans effet sur le web. Avec un magasin externe : les secrets qu'il connaît
 * hydratent le store, ceux encore présents dans l'état persisté lui sont
 * confiés (puis retirés du stockage local), et chaque modification ultérieure
 * lui est transmise. Renvoie la fonction de débranchement.
 */
export async function attachSecretStore(store: SecretStore = getSecretStore()): Promise<() => void> {
  secretStore = store
  if (store.persistsWithSettings) return () => {}

  if (!useSettingsStore.persist.hasHydrated()) {
    await new Promise<void>((resolve) => {
      const unsubscribe = useSettingsStore.persist.onFinishHydration(() => {
        unsubscribe()
        resolve()
      })
    })
  }

  const loaded = await store.load()
  const current = useSettingsStore.getState()
  for (const key of SECRET_SETTINGS_KEYS) {
    if (loaded[key] === undefined && current[key]) await store.save(key, current[key])
  }
  // L'écriture déclenche aussi la réécriture du stockage, désormais sans secrets.
  useSettingsStore.setState({ ...loaded })

  const unsubscribe = useSettingsStore.subscribe((state, previous) => {
    for (const key of SECRET_SETTINGS_KEYS) {
      if (state[key] !== previous[key]) void store.save(key, state[key] || undefined)
    }
  })
  return () => {
    unsubscribe()
    secretStore = webSecretStore
  }
}
