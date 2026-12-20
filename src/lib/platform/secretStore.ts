/**
 * Stockage des secrets (clés API des fournisseurs IA).
 *
 * Sur le web, les clés restent dans les réglages persistés en `localStorage`
 * (`persistsWithSettings: true`) : rien ne change pour les utilisateurs
 * existants. L'app de bureau fournira un magasin adossé au trousseau macOS ;
 * le store des réglages retire alors les secrets de son état persisté et les
 * confie à ce magasin (voir `attachSecretStore` dans `settingsStore.ts`).
 */
import type { Settings } from '@/types/settings'
import { SECRET_SETTINGS_KEYS } from '@/lib/constants/settingsDefaults'

export type SecretKey = (typeof SECRET_SETTINGS_KEYS)[number]
export type SecretValues = Partial<Pick<Settings, SecretKey>>

export interface SecretStore {
  /** Vrai quand les secrets voyagent avec les réglages persistés. */
  readonly persistsWithSettings: boolean
  /** Secrets connus du magasin, pour hydrater le store au démarrage. */
  load(): Promise<SecretValues>
  /** Écrit (ou efface, avec une valeur vide) un secret. */
  save(key: SecretKey, value: string | undefined): Promise<void>
}

export const webSecretStore: SecretStore = {
  persistsWithSettings: true,
  load: async () => ({}),
  save: async () => {},
}

/** Magasin de la plateforme courante. */
export function getSecretStore(): SecretStore {
  return webSecretStore
}
