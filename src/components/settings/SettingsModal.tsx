import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Database, Download, Eye, EyeOff, GraduationCap, Info, Moon, Palette, Rss, Sparkles, Upload } from 'lucide-react'
import { Button, Input, Modal, Select, Switch } from '@/components/ui'
import { useRssStore } from '@/stores/rssStore'
import type { RssReaderTextSize } from '@/types/rss'
import { useSettingsStore } from '@/stores/settingsStore'
import type { AccentColor, AiProvider, ConstellationStyle, Settings, TrendPalette } from '@/types/settings'
import { constellationNodeLook } from '@/components/rss/trendTone'
import { MOBILE_VISIBLE_PROVIDERS, PROVIDER_REGISTRY } from '@/lib/ai/providerRegistry'
import { getEffectiveProvider } from '@/lib/utils/aiProvider'
import { normalizeLocalAiTimeoutSeconds } from '@/lib/ai/localAiTimeout'
import { generateAppleFmSummary, isValidAppleFmBridgeUrl } from '@/lib/ai/appleFmService'
import { TREND_WINDOW_OPTIONS } from '@/lib/rss/trendAnalysis'
import { REFRESH_INTERVAL_OPTIONS, REFRESH_OFF } from '@/lib/rss/refreshIntervals'
import {
  normalizeReaderTextSize,
  READER_TEXT_SIZE_OPTIONS,
} from '@/lib/rss/readerTextSize'
import { SUPPORTED_LANGUAGES } from '@/lib/ai/languages'
import { cn } from '@/lib/utils/cn'
import { useMediaQuery } from '@/lib/hooks/useMediaQuery'
import { InstallAppSection } from '@/components/pwa/InstallAppSection'
import { AboutContent } from '@/components/about/AboutContent'
import {
  backupFilename,
  createBackup,
  readBackupFile,
  restoreBackup,
  summarizeBackup,
} from '@/lib/backup/backupService'
import { openFileDialog, saveFile } from '@/lib/platform/fileService'
import { confirmDialog } from '@/lib/platform/dialogService'
import { requestNotificationPermission } from '@/lib/platform/notificationService'

/**
 * Paramètres de l'outil de veille — un seul panneau pour les flux RSS et
 * les fournisseurs IA. Version web autonome de DiploRevue : les clés API
 * restent dans le localStorage du navigateur et chaque fournisseur est
 * repliable pour garder le panneau court.
 */

const ITEMS_LIMIT_OPTIONS = [
  { value: '50', label: '50 articles' },
  { value: '100', label: '100 articles' },
  { value: '200', label: '200 articles' },
  { value: '500', label: '500 articles' },
]

const TREND_WINDOW_SETTING_OPTIONS = [
  { value: '6', label: '6 heures' },
  { value: '24', label: '24 heures' },
  { value: '72', label: '3 jours' },
  { value: '168', label: '7 jours' },
]

const LANGUAGE_OPTIONS = SUPPORTED_LANGUAGES.map((language) => ({
  value: language.code,
  label: language.label,
}))

const AI_PROVIDER_SLOTS = [
  {
    field: 'aiProvider' as const,
    label: 'Par défaut',
    hint: 'Toutes les fonctions IA sans réglage spécifique.',
  },
  {
    field: 'translationAiProvider' as const,
    label: 'Traduction',
    hint: 'Vide : utilise le fournisseur par défaut.',
  },
  {
    field: 'rssAiProvider' as const,
    label: 'Veille (tendances & briefing)',
    hint: 'Tri IA des tendances et Briefing IA.',
  },
]

interface ProviderDescriptorLike {
  id: AiProvider
  label: string
  requiresApiKey: boolean
  settingsApiKeyField?: keyof Settings
  settingsModelField?: keyof Settings
  defaultModel?: string
  recommendedModels: Array<{ id: string; label: string; note?: string }>
}

/** Fournisseurs à clé — « heuristic » et « local » sont traités à part. */
const KEY_PROVIDERS = (Object.values(PROVIDER_REGISTRY) as ProviderDescriptorLike[]).filter(
  (descriptor) => descriptor.requiresApiKey && descriptor.settingsApiKeyField
)

const SELECTABLE_PROVIDERS = [
  ...KEY_PROVIDERS.map((descriptor) => ({
    value: descriptor.id as string,
    label: descriptor.label,
  })),
  { value: 'local', label: PROVIDER_REGISTRY.local.label },
  { value: 'apple', label: PROVIDER_REGISTRY.apple.label },
]

const LOCAL_TIMEOUT_OPTIONS = [
  { value: '60', label: '1 minute' },
  { value: '120', label: '2 minutes' },
  { value: '300', label: '5 minutes' },
  { value: '600', label: '10 minutes' },
]

const ACCENT_OPTIONS: { value: AccentColor; label: string; swatch: string }[] = [
  { value: 'violet', label: 'Violet', swatch: 'linear-gradient(135deg, #9a8cff, #6a5ae0)' },
  { value: 'cyan', label: 'Cyan', swatch: 'linear-gradient(135deg, #3dd6d0, #0e8c86)' },
  { value: 'amber', label: 'Ambre', swatch: 'linear-gradient(135deg, #ffb547, #b86a00)' },
  { value: 'rose', label: 'Rose', swatch: 'linear-gradient(135deg, #f472b6, #c2367a)' },
  { value: 'blue', label: 'Bleu', swatch: 'linear-gradient(135deg, #6ba4ff, #2f6fe4)' },
]

/**
 * Palettes des tendances. Les pastilles reprennent les teintes sombres de
 * index.css (hausse, nouveau, stable, baisse) pour rester lisibles partout.
 */
const TREND_PALETTE_OPTIONS: { value: TrendPalette; label: string; hint: string; swatches: string[] }[] = [
  { value: 'classic', label: 'Constellation', hint: 'Ambre, cyan, violet', swatches: ['#ffb547', '#3dd6d0', '#8b7cff', '#5b6172'] },
  { value: 'aurora', label: 'Aurore', hint: 'Corail, menthe, ciel', swatches: ['#ff7a8a', '#6ee7a8', '#7dd3fc', '#5b6172'] },
  { value: 'ember', label: 'Braise', hint: 'Tons chauds', swatches: ['#ff6b4a', '#ffd166', '#e8a87c', '#6b5f5a'] },
  { value: 'ocean', label: 'Océan', hint: 'Tons froids', swatches: ['#fb7185', '#5eead4', '#93c5fd', '#4b5568'] },
  { value: 'colorblind', label: 'Daltonisme', hint: 'Palette Okabe-Ito', swatches: ['#e69f00', '#56b4e9', '#cc79a7', '#6b7280'] },
]

const CONSTELLATION_STYLE_OPTIONS: { value: ConstellationStyle; label: string; hint: string }[] = [
  { value: 'orbs', label: 'Orbes', hint: 'Dégradés lumineux' },
  { value: 'rings', label: 'Anneaux', hint: 'Contours, liens pointillés' },
  { value: 'flat', label: 'Aplats', hint: 'Couleurs pleines, sans lueur' },
]

type SettingsTab = 'general' | 'flux' | 'ia' | 'donnees' | 'apropos'

const SETTINGS_TABS: { value: SettingsTab; label: string; shortLabel: string; icon: typeof Palette }[] = [
  { value: 'general', label: 'Général', shortLabel: 'Général', icon: Palette },
  { value: 'flux', label: 'Flux & tendances', shortLabel: 'Flux', icon: Rss },
  { value: 'ia', label: 'Intelligence artificielle', shortLabel: 'IA', icon: Sparkles },
  { value: 'donnees', label: 'Données', shortLabel: 'Données', icon: Database },
  { value: 'apropos', label: 'À propos', shortLabel: 'À propos', icon: Info },
]

export function SettingsModal({
  open,
  onOpenChange,
  target,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  target?: 'briefing'
}) {
  const [tab, setTab] = useState<SettingsTab>(target ? 'ia' : 'general')
  const briefingProvider = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open || target !== 'briefing') return
    setTab('ia')
    const frame = requestAnimationFrame(() => briefingProvider.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, target])
  const rssSettings = useRssStore((state) => state.settings)
  const updateRssSettings = useRssStore((state) => state.updateSettings)
  const aiSettings = useSettingsStore()
  const updateAiSettings = useSettingsStore((state) => state.updateSettings)

  /** Même seuil que la vue de veille : en dessous, on est en composition mobile. */
  const isDesktop = useMediaQuery('(min-width: 1024px)')

  const [showKeys, setShowKeys] = useState(false)
  const [openSections, setOpenSections] = useState<Set<string>>(new Set())
  const [notificationNotice, setNotificationNotice] = useState<string | null>(null)
  const [appleTestBusy, setAppleTestBusy] = useState(false)
  const [appleTestResult, setAppleTestResult] = useState<string | null>(null)

  const isRefreshing = useRssStore((state) => state.isRefreshing)
  const [backupStatus, setBackupStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null
  )

  const handleExportBackup = async () => {
    setBackupStatus(null)
    try {
      const backup = createBackup()
      await saveFile(JSON.stringify(backup), backupFilename(backup.exportedAt), 'application/json')
      const { feedCount, itemCount } = summarizeBackup(backup)
      setBackupStatus({
        kind: 'ok',
        text: `Sauvegarde exportée : ${plural(feedCount, 'flux', 'flux')}, ${plural(itemCount, 'article', 'articles')}.`,
      })
    } catch (error) {
      setBackupStatus({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Impossible d’exporter la sauvegarde.',
      })
    }
  }

  const handleRestoreBackup = async () => {
    setBackupStatus(null)
    try {
      const files = await openFileDialog({
        filters: [{ name: 'Sauvegarde Veille RSS', extensions: ['json'] }],
      })
      if (!files) return

      const backup = await readBackupFile(files[0])
      const summary = summarizeBackup(backup)
      const date = new Date(summary.exportedAt).toLocaleDateString('fr-FR', { dateStyle: 'long' })
      const confirmed = await confirmDialog(
        `Sauvegarde du ${date} : ${plural(summary.feedCount, 'flux', 'flux')}, ${plural(summary.itemCount, 'article', 'articles')} dont ${summary.savedCount} sauvegardé${summary.savedCount > 1 ? 's' : ''}.\n\nElle remplacera les flux, articles et réglages de ce navigateur. Les clés API restent inchangées. Continuer ?`
      )
      if (!confirmed) return

      await restoreBackup(backup)
      setBackupStatus({
        kind: 'ok',
        text: `Sauvegarde restaurée : ${plural(summary.feedCount, 'flux', 'flux')}, ${plural(summary.itemCount, 'article', 'articles')}.`,
      })
    } catch (error) {
      setBackupStatus({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Impossible de restaurer cette sauvegarde.',
      })
    }
  }

  const hasWatchedKeywords = (rssSettings.watchedKeywords?.length ?? 0) > 0

  /**
   * Sur mobile on n'expose que les fournisseurs utilisables depuis un
   * téléphone (cf. `MOBILE_VISIBLE_PROVIDERS`) : les autres restent
   * configurés et actifs, simplement masqués de ce panneau.
   */
  const visibleKeyProviders = useMemo(
    () =>
      isDesktop
        ? KEY_PROVIDERS
        : KEY_PROVIDERS.filter((descriptor) => MOBILE_VISIBLE_PROVIDERS.includes(descriptor.id)),
    [isDesktop]
  )

  const selectableProviders = useMemo(
    () =>
      isDesktop
        ? SELECTABLE_PROVIDERS
        : SELECTABLE_PROVIDERS.filter((option) =>
            MOBILE_VISIBLE_PROVIDERS.includes(option.value as AiProvider)
          ),
    [isDesktop]
  )

  /**
   * Options d'un slot d'affectation. Un fournisseur choisi sur bureau mais
   * masqué ici reste listé : sans lui, Radix afficherait un menu vide et le
   * moindre changement effacerait silencieusement le réglage.
   */
  const optionsForSlot = (current: AiProvider | undefined) => {
    const options = [{ value: '', label: 'Par défaut' }, ...selectableProviders]
    if (current && !options.some((option) => option.value === current)) {
      options.push({ value: current, label: PROVIDER_REGISTRY[current].label })
    }
    return options
  }

  /**
   * Active les alertes de mots-clés.
   *
   * La demande d'autorisation doit être atteinte depuis le geste
   * utilisateur : Safari rejette silencieusement tout appel différé. D'où
   * l'absence de tout `await` avant la demande.
   */
  const handleToggleKeywordNotifications = async (enabled: boolean) => {
    setNotificationNotice(null)

    if (!enabled) {
      updateRssSettings({ keywordNotificationsEnabled: false })
      return
    }

    const permission = await requestNotificationPermission()
    if (permission === 'unsupported') {
      // Cas iPhone le plus courant : l'API n'existe qu'en PWA installée (16.4+).
      setNotificationNotice(
        'Ce navigateur ne gère pas les notifications. Sur iPhone, ajoutez d’abord l’application à votre écran d’accueil.'
      )
      return
    }
    if (permission !== 'granted') {
      setNotificationNotice(
        'Autorisation refusée. Réactivez les notifications pour ce site dans les réglages du navigateur.'
      )
      return
    }

    updateRssSettings({ keywordNotificationsEnabled: true })
  }

  const toggleSection = (id: string) => {
    setOpenSections((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const keyType = showKeys ? 'text' : 'password'
  const trendWindowHours = rssSettings.trendWindowHours ?? 24

  const testAppleFm = async () => {
    setAppleTestBusy(true)
    setAppleTestResult(null)
    try {
      await generateAppleFmSummary('Réponds uniquement OK.', 'Réponds brièvement en français.', 32, {
        timeoutMs: 30_000,
      }, aiSettings.appleFmBridgeUrl)
      setAppleTestResult('Connexion à Apple Foundation Models réussie.')
    } catch (error) {
      setAppleTestResult(error instanceof Error ? error.message : 'Échec de la connexion locale.')
    } finally {
      setAppleTestBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Paramètres"
      description="Réglages des flux RSS et des fournisseurs IA. Les données restent dans ce navigateur."
      size="xl"
      bodyClassName="flex min-h-0 flex-col overflow-hidden! sm:pb-0!"
    >
      <div className="flex min-h-0 flex-col gap-3 sm:max-h-[min(620px,calc(100dvh-12rem))] sm:flex-row sm:gap-6">
        <nav
          aria-label="Rubriques des paramètres"
          className="grid shrink-0 grid-cols-5 gap-1 pb-2 sm:flex sm:w-[190px] sm:flex-col sm:pb-6"
        >
          {SETTINGS_TABS.map((entry) => (
            <button
              key={entry.value}
              type="button"
              onClick={() => setTab(entry.value)}
              aria-current={tab === entry.value ? 'page' : undefined}
              className={cn(
                'flex h-14 min-w-0 shrink-0 flex-col items-center justify-center gap-1 rounded-xl px-1 text-center text-[10px] whitespace-nowrap transition-colors sm:h-11 sm:flex-row sm:justify-start sm:gap-2.5 sm:px-3 sm:text-left sm:text-[13px]',
                tab === entry.value
                  ? 'bg-[var(--accent-muted)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] pointer-fine:hover:bg-[var(--hover)]'
              )}
            >
              <entry.icon className={cn('h-4 w-4 shrink-0', tab === entry.value ? 'text-[var(--link)]' : 'text-[var(--text-muted)]')} aria-hidden="true" />
              <span className="sm:hidden">{entry.shortLabel}</span>
              <span className="hidden sm:inline">{entry.label}</span>
            </button>
          ))}
        </nav>
      <div key={tab} className="cst-rise min-h-0 min-w-0 flex-1 space-y-6 overflow-y-auto overscroll-contain pr-1 sm:pb-6">
        {tab === 'general' ? (
          <>
        {/* ── Apparence ──────────────────────────────────────────────── */}
        <section className="space-y-3">
          <h3 className="rss-section-label text-[var(--text-secondary)]">APPARENCE</h3>
          <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--text-primary)]">Couleur d’accent</p>
                <p className="text-[11px] leading-4 text-[var(--text-muted)]">
                  Navigation, sélection, liens. Les tendances ont leur propre palette.
                </p>
              </div>
              <div role="radiogroup" aria-label="Couleur d’accent" className="flex items-center gap-2">
                {ACCENT_OPTIONS.map((option) => {
                  const selected = (aiSettings.accentColor ?? 'violet') === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={option.label}
                      title={option.label}
                      onClick={() => updateAiSettings({ accentColor: option.value })}
                      tabIndex={selected ? 0 : -1}
                      onKeyDown={(event) => {
                        const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
                        if (!direction) return
                        event.preventDefault()
                        const index = (ACCENT_OPTIONS.indexOf(option) + direction + ACCENT_OPTIONS.length) % ACCENT_OPTIONS.length
                        updateAiSettings({ accentColor: ACCENT_OPTIONS[index].value })
                        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus()
                      }}
                      className={cn(
                        'h-8 w-8 rounded-full transition-transform duration-150 pointer-fine:hover:scale-110',
                        selected && 'ring-2 ring-[var(--text-primary)] ring-offset-2 ring-offset-[var(--surface)]'
                      )}
                      style={{ background: option.swatch }}
                    />
                  )
                })}
              </div>
            </div>
            <div className="flex flex-col gap-2.5 border-t border-[var(--border)] pt-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--text-primary)]">Palette des tendances</p>
                <p className="text-[11px] leading-4 text-[var(--text-muted)]">
                  Forte hausse, nouveau, stable, en baisse : constellation, flux et pastilles.
                </p>
              </div>
              <ChoiceGroup
                label="Palette des tendances"
                value={aiSettings.trendPalette ?? 'classic'}
                options={TREND_PALETTE_OPTIONS}
                onChange={(value) => updateAiSettings({ trendPalette: value })}
                className="grid-cols-2 sm:grid-cols-3"
                renderPreview={(option) => (
                  <span className="flex -space-x-1" aria-hidden="true">
                    {option.swatches.map((swatch) => (
                      <span key={swatch} className="h-3.5 w-3.5 rounded-full ring-2 ring-[var(--surface)]" style={{ background: swatch }} />
                    ))}
                  </span>
                )}
              />
            </div>
            <div className="flex flex-col gap-2.5 border-t border-[var(--border)] pt-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--text-primary)]">Style de la constellation</p>
                <p className="text-[11px] leading-4 text-[var(--text-muted)]">Rendu des sujets et de leurs liens dans la vue Tendances.</p>
              </div>
              <ChoiceGroup
                label="Style de la constellation"
                value={aiSettings.constellationStyle ?? 'orbs'}
                options={CONSTELLATION_STYLE_OPTIONS}
                onChange={(value) => updateAiSettings({ constellationStyle: value })}
                className="grid-cols-3"
                renderPreview={(option) => (
                  <span className="flex items-end gap-1" aria-hidden="true">
                    {(['var(--trend-hot)', 'var(--trend-new)', 'var(--trend-calm)'] as const).map((color, index) => {
                      const size = [22, 16, 12][index]
                      return (
                        <span
                          key={color}
                          className="rounded-full"
                          style={{ width: size, height: size, ...constellationNodeLook(option.value, color, false).disc }}
                        />
                      )
                    })}
                  </span>
                )}
              />
            </div>
            {!isDesktop ? (
              <div className="flex items-center justify-between gap-4 border-t border-[var(--border)] pt-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <Moon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[var(--text-primary)]">Mode sombre</p>
                    <p className="text-[11px] leading-4 text-[var(--text-muted)]">
                      Appliqué immédiatement, mémorisé pour les prochaines visites.
                    </p>
                  </div>
                </div>
                <Switch
                  checked={aiSettings.theme === 'dark'}
                  onChange={(checked) => updateAiSettings({ theme: checked ? 'dark' : 'light' })}
                  label="Mode sombre"
                />
              </div>
            ) : null}
          </div>
        </section>
          </>
        ) : null}

        {tab === 'flux' ? (
          <>
        {/* ── Flux RSS ─────────────────────────────────────────────── */}
        <section className="space-y-3">
          <h3 className="rss-section-label text-[var(--text-secondary)]">FLUX RSS</h3>
          <div className="grid gap-x-4 gap-y-3.5 sm:grid-cols-2">
            <div>
              <Select
                size="sm"
                label="Actualisation par défaut"
                value={
                  rssSettings.defaultRefreshIntervalMinutes !== null
                    ? String(rssSettings.defaultRefreshIntervalMinutes)
                    : REFRESH_OFF
                }
                onValueChange={(value) =>
                  updateRssSettings({
                    defaultRefreshIntervalMinutes: value === REFRESH_OFF ? null : Number(value),
                  })
                }
                options={REFRESH_INTERVAL_OPTIONS}
              />
              <p className="mt-1 text-[11px] leading-4 text-[var(--text-muted)]">
                Pour les nouveaux flux, le catalogue et les imports OPML.
              </p>
            </div>

            <div>
              <Select
                size="sm"
                label="Articles conservés par flux"
                value={String(rssSettings.itemsPerFeedLimit)}
                onValueChange={(value) =>
                  updateRssSettings({ itemsPerFeedLimit: Number(value) })
                }
                options={ITEMS_LIMIT_OPTIONS}
              />
              <p className="mt-1 text-[11px] leading-4 text-[var(--text-muted)]">
                Les articles sauvegardés ou importés restent conservés au-delà de la limite.
              </p>
            </div>

            <div>
              <Select
                size="sm"
                label="Fenêtre d’analyse des tendances"
                value={String(
                  TREND_WINDOW_OPTIONS.includes(trendWindowHours as never) ? trendWindowHours : 24
                )}
                onValueChange={(value) => updateRssSettings({ trendWindowHours: Number(value) })}
                options={TREND_WINDOW_SETTING_OPTIONS}
              />
              <p className="mt-1 text-[11px] leading-4 text-[var(--text-muted)]">
                Comparée à la période précédente de même durée.
              </p>
            </div>

            <div>
              <Select
                size="sm"
                label="Taille du texte des articles"
                value={normalizeReaderTextSize(rssSettings.readerTextSize)}
                onValueChange={(value) =>
                  updateRssSettings({ readerTextSize: value as RssReaderTextSize })
                }
                options={READER_TEXT_SIZE_OPTIONS}
              />
              <p className="mt-1 text-[11px] leading-4 text-[var(--text-muted)]">
                Corps du texte dans le volet de lecture, sur mobile comme sur ordinateur.
              </p>
            </div>

            <div>
              <Select
                size="sm"
                label="Langue de traduction"
                value={rssSettings.translationTargetLanguage || 'fr'}
                onValueChange={(value) =>
                  updateRssSettings({ translationTargetLanguage: value })
                }
                options={LANGUAGE_OPTIONS}
              />
              <p className="mt-1 text-[11px] leading-4 text-[var(--text-muted)]">
                Langue du bouton Traduire ; la source est détectée automatiquement.
              </p>
            </div>

            <div>
              <Select size="sm" label="Densité de la liste" value={rssSettings.density ?? 'comfortable'}
                onValueChange={(value) => updateRssSettings({ density: value === 'compact' ? 'compact' : 'comfortable' })}
                options={[{ value: 'comfortable', label: 'Confortable' }, { value: 'compact', label: 'Compacte' }]} />
              <p className="mt-1 text-[11px] leading-4 text-[var(--text-muted)]">Plus de place pour lire, ou davantage de titres à l’écran.</p>
            </div>
            <div className="sm:col-span-2">
              <SettingToggle
                checked={rssSettings.refreshImportedFeeds}
                onChange={(checked) => updateRssSettings({ refreshImportedFeeds: checked })}
                label="Rafraîchir les flux après import OPML"
                hint="Lance un premier chargement automatiquement après un import."
              />
            </div>

            <div className="sm:col-span-2">
              <SettingToggle
                checked={rssSettings.markReadOnOpen !== false}
                onChange={(checked) => updateRssSettings({ markReadOnOpen: checked })}
                label="Marquer comme lu à l’ouverture"
                hint="Un article ouvert dans le volet de lecture passe automatiquement en lu."
              />
            </div>

            <div className="sm:col-span-2">
              <SettingToggle
                checked={rssSettings.showTrendsByDefault !== false}
                onChange={(checked) => updateRssSettings({ showTrendsByDefault: checked })}
                label="Ouvrir sur le panneau Tendances"
                hint="Affiche le tableau de bord des tendances à l’arrivée sur la veille presse."
              />
            </div>

            <div className="sm:col-span-2">
              <SettingToggle
                checked={rssSettings.keywordNotificationsEnabled === true}
                disabled={!hasWatchedKeywords}
                onChange={(checked) => void handleToggleKeywordNotifications(checked)}
                label="Alerter sur les mots-clés suivis"
                hint={
                  hasWatchedKeywords
                    ? 'Notifications locales en arrière-plan. Pour les recevoir après fermeture, ouvrez Alertes de veille.'
                    : 'Ajoutez d’abord un mot-clé suivi depuis le panneau Tendances.'
                }
              />
              {notificationNotice ? (
                <p className="mt-1 pl-6 text-[11px] leading-4 text-[var(--warning)]">
                  {notificationNotice}
                </p>
              ) : null}
            </div>
          </div>
        </section>
          </>
        ) : null}

        {tab === 'donnees' ? (
          <>
        {/* ── Sauvegarde ───────────────────────────────────────────────
            Les données ne vivent que dans ce navigateur : c'est le seul
            moyen de les mettre à l'abri ou de les porter ailleurs. */}
        <section className="space-y-3">
          <h3 className="rss-section-label text-[var(--text-secondary)]">SAUVEGARDE</h3>
          <p className="text-xs leading-5 text-[var(--text-secondary)]">
            Un fichier contenant vos flux, vos articles (lus, sauvegardés, traduits), vos
            mots-clés suivis et vos réglages. Les clés API n’y figurent jamais.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => void handleExportBackup()}>
              <Download className="h-4 w-4" aria-hidden="true" />
              Exporter une sauvegarde
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={isRefreshing}
              title={isRefreshing ? 'Attendez la fin de l’actualisation des flux.' : undefined}
              onClick={() => void handleRestoreBackup()}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              Restaurer une sauvegarde
            </Button>
          </div>
          {backupStatus ? (
            <p
              role="status"
              className={cn(
                'text-xs leading-5',
                backupStatus.kind === 'error'
                  ? 'text-[var(--warning)]'
                  : 'text-[var(--text-secondary)]'
              )}
            >
              {backupStatus.text}
            </p>
          ) : null}
        </section>
          </>
        ) : null}

        {tab === 'general' ? (
          <>
        {/* ── Application (PWA) ─────────────────────────────────────── */}
        <div className="border-t border-[var(--border)] pt-5">
          <InstallAppSection />
        </div>
          </>
        ) : null}

        {tab === 'ia' ? (
          <>
        {/* ── Intelligence artificielle ────────────────────────────── */}
        <section className="space-y-3">
          <h3 className="rss-section-label text-[var(--text-secondary)]">
            INTELLIGENCE ARTIFICIELLE
          </h3>

          {/* Affectation des fournisseurs par fonctionnalité */}
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            {AI_PROVIDER_SLOTS.map((slot) => (
              <Select
                key={slot.field}
                ref={slot.field === 'rssAiProvider' ? briefingProvider : undefined}
                size="sm"
                label={slot.label}
                value={aiSettings[slot.field] ?? ''}
                onValueChange={(value) =>
                  updateAiSettings({ [slot.field]: value || undefined } as Partial<Settings>)
                }
                options={optionsForSlot(aiSettings[slot.field])}
              />
            ))}
          </div>
          <p className="text-[11px] leading-4 text-[var(--text-muted)]">
            Sans choix spécifique, la traduction et la veille utilisent le fournisseur par défaut.
          </p>

          {/* Clés API et modèles : un bloc repliable par fournisseur */}
          <div className="flex items-center justify-between pt-1">
            <h4 className="rss-section-label text-[var(--text-secondary)]">CLÉS API & MODÈLES</h4>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setShowKeys((current) => !current)}
              title={showKeys ? 'Masquer les clés' : 'Afficher les clés'}
            >
              {showKeys ? (
                <EyeOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Eye className="h-4 w-4" aria-hidden="true" />
              )}
              {showKeys ? 'Masquer' : 'Afficher'}
            </Button>
          </div>

          <div className="space-y-1.5">
            {visibleKeyProviders.map((descriptor) => {
              const keyField = descriptor.settingsApiKeyField as keyof Settings
              const modelField = descriptor.settingsModelField as keyof Settings | undefined
              const currentKey = (aiSettings[keyField] as string | undefined) ?? ''
              const currentModel = modelField
                ? ((aiSettings[modelField] as string | undefined) ?? '')
                : ''
              const configured = Boolean(currentKey.trim())

              return (
                <Collapsible
                  key={descriptor.id}
                  id={descriptor.id}
                  title={descriptor.label}
                  configured={configured}
                  open={openSections.has(descriptor.id)}
                  onToggle={() => toggleSection(descriptor.id)}
                >
                  <Input
                    type={keyType}
                    label="Clé API"
                    value={currentKey}
                    onChange={(event) =>
                      updateAiSettings({ [keyField]: event.target.value } as Partial<Settings>)
                    }
                    placeholder="Collez la clé API…"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {modelField ? (
                    <Input
                      label="Modèle"
                      value={currentModel}
                      onChange={(event) =>
                        updateAiSettings({
                          [modelField]: event.target.value,
                        } as Partial<Settings>)
                      }
                      placeholder={
                        descriptor.defaultModel
                          ? `${descriptor.defaultModel} (par défaut)`
                          : 'Modèle'
                      }
                      autoComplete="off"
                      spellCheck={false}
                      list={`models-${descriptor.id}`}
                    />
                  ) : null}
                  {descriptor.recommendedModels.length > 0 ? (
                    <datalist id={`models-${descriptor.id}`}>
                      {descriptor.recommendedModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.label}
                        </option>
                      ))}
                    </datalist>
                  ) : null}
                </Collapsible>
              )
            })}

            {/* IA locale : endpoint + délai d'attente, pas de clé.
                Masquée sur mobile — un téléphone n'atteint pas un serveur
                qui tourne sur la machine de bureau. */}
            {isDesktop ? (
              <Collapsible
                id="local"
                title={PROVIDER_REGISTRY.local.label}
                configured={Boolean(aiSettings.localAiEndpoint?.trim())}
                open={openSections.has('local')}
                onToggle={() => toggleSection('local')}
              >
                <Input
                  label="Endpoint (Ollama, LM Studio…)"
                  value={aiSettings.localAiEndpoint ?? ''}
                  onChange={(event) => updateAiSettings({ localAiEndpoint: event.target.value })}
                  placeholder="http://localhost:11434"
                  autoComplete="off"
                  spellCheck={false}
                />
                <Select
                  size="sm"
                  label="Délai d’attente"
                  value={String(normalizeLocalAiTimeoutSeconds(aiSettings.localAiTimeoutSeconds))}
                  onValueChange={(value) =>
                    updateAiSettings({ localAiTimeoutSeconds: Number(value) })
                  }
                  options={LOCAL_TIMEOUT_OPTIONS}
                />
              </Collapsible>
            ) : null}
            {isDesktop ? (
              <Collapsible
                id="apple"
                title={PROVIDER_REGISTRY.apple.label}
                configured={isValidAppleFmBridgeUrl(aiSettings.appleFmBridgeUrl)}
                open={openSections.has('apple')}
                onToggle={() => toggleSection('apple')}
              >
                <p className="text-xs leading-5 text-[var(--text-secondary)]">
                  Modèle « system » embarqué sur un Mac compatible macOS 27. Aucune clé API.
                  Dans le Terminal du Mac, lancez ces deux commandes :
                </p>
                <code className="block select-all rounded bg-[var(--hover)] px-2 py-1.5 text-xs">
                  fm serve --host 127.0.0.1 --port 1976
                </code>
                <code className="block select-all rounded bg-[var(--hover)] px-2 py-1.5 text-xs">
                  npm run apple:bridge
                </code>
                <p className="text-xs leading-5 text-[var(--text-secondary)]">
                  Gardez la PWA ouverte sur https://veille-rss.vercel.app. Dans Safari, le relais
                  doit utiliser HTTPS avec un certificat local approuvé. Dans Chrome ou Edge,
                  autorisez l’accès au réseau local si demandé.{' '}
                  <a
                    href="https://github.com/kilianvivien/VeilleRSS#avec-safari-sur-le-mac"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[var(--accent)] underline"
                  >
                    Instructions Safari
                  </a>
                </p>
                <Input
                  label="Adresse du relais local"
                  value={aiSettings.appleFmBridgeUrl ?? ''}
                  onChange={(event) => updateAiSettings({ appleFmBridgeUrl: event.target.value })}
                  placeholder="http://127.0.0.1:1977/v1/chat/completions"
                  autoComplete="off"
                  spellCheck={false}
                />
                <Button size="sm" variant="secondary" onClick={testAppleFm} disabled={appleTestBusy || !isValidAppleFmBridgeUrl(aiSettings.appleFmBridgeUrl)}>
                  {appleTestBusy ? 'Connexion…' : 'Tester la connexion'}
                </Button>
                {appleTestResult ? <p role="status" className="text-xs text-[var(--text-secondary)]">{appleTestResult}</p> : null}
              </Collapsible>
            ) : null}
          </div>

          {/* Rappel de l'affectation effective */}
          <p className="flex items-start gap-1.5 rounded-lg bg-[var(--hover)] px-3 py-2 text-xs leading-5 text-[var(--text-secondary)]">
            <Sparkles
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
            <span>
              Traduction : {describeSlot(aiSettings.translationAiProvider, aiSettings)} · Veille :{' '}
              {describeSlot(aiSettings.rssAiProvider, aiSettings)}
            </span>
          </p>
        </section>
          </>
        ) : null}

        {tab === 'general' ? (
          <>
        {/* ── Tutoriel ─────────────────────────────────────────────── */}
        <section className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <GraduationCap
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-secondary)]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-sm font-medium text-[var(--text-primary)]">Tutoriel de démarrage</p>
              <p className="text-[11px] leading-4 text-[var(--text-muted)]">
                Revoir la présentation des fonctions clés.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              // Fermer d'abord : le tutoriel s'affiche par-dessus l'application,
              // pas par-dessus le panneau qui vient de le lancer.
              onOpenChange(false)
              updateAiSettings({ onboardingCompleted: false })
            }}
          >
            Revoir
          </Button>
        </section>
          </>
        ) : null}

        {tab === 'apropos' ? (
          <>
        {/* ── À propos ─────────────────────────────────────────────────
            Plus d'icône « i » dans les barres d'outils : les mentions
            atterrissent ici, sur mobile comme sur bureau. */}
        <section className="space-y-3">
          <h3 className="rss-section-label text-[var(--text-secondary)]">À PROPOS</h3>
          <AboutContent />
        </section>
          </>
        ) : null}

      </div>
      </div>
    </Modal>
  )
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count > 1 ? pluralForm : singular}`
}

function SettingToggle({
  checked,
  onChange,
  label,
  hint,
  disabled = false,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  hint: string
  disabled?: boolean
}) {
  return (
    <div
      className={cn(
        'flex min-h-14 items-center justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text-primary)]',
        disabled && 'opacity-60'
      )}
    >
      <span className="min-w-0">
        {label}
        <span className="mt-0.5 block text-[11px] leading-4 text-[var(--text-muted)]">{hint}</span>
      </span>
      <Switch checked={checked} disabled={disabled} onChange={onChange} label={label} />
    </div>
  )
}

function Collapsible({
  id,
  title,
  configured,
  open,
  onToggle,
  children,
}: {
  id: string
  title: string
  configured: boolean
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  void id
  return (
    <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)]">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[var(--hover)]"
      >
        <span
          aria-hidden="true"
          className={cn(
            'h-1.5 w-1.5 shrink-0 rounded-full',
            configured ? 'bg-emerald-500' : 'bg-[var(--text-muted)]'
          )}
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-primary)]">
          {title}
        </span>
        <span
          className={cn(
            'shrink-0 text-xs',
            configured ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--text-muted)]'
          )}
        >
          {configured ? 'Prêt' : 'À configurer'}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-200',
            open && 'rotate-180'
          )}
        />
      </button>
      {open ? (
        <div className="space-y-2.5 border-t border-[var(--border)] px-3 py-3">{children}</div>
      ) : null}
    </div>
  )
}

function describeSlot(slotProvider: AiProvider | undefined, settings: Settings): string {
  const effective = getEffectiveProvider(slotProvider, settings.aiProvider)
  const descriptor = PROVIDER_REGISTRY[effective]
  const configured = isConfigured(effective, settings)
  const suffix = slotProvider ? '' : ' (par défaut)'
  return `${descriptor.label}${suffix} — ${configured ? 'prêt' : 'à configurer'}`
}

function isConfigured(provider: AiProvider, settings: Settings): boolean {
  const descriptor = PROVIDER_REGISTRY[provider] as ProviderDescriptorLike | undefined
  if (!descriptor) return false
  if (descriptor.settingsApiKeyField) {
    const key = settings[descriptor.settingsApiKeyField]
    if (typeof key !== 'string' || !key.trim()) return false
    return true
  }
  if (provider === 'local') {
    return Boolean(settings.localAiEndpoint?.trim())
  }
  if (provider === 'apple') return isValidAppleFmBridgeUrl(settings.appleFmBridgeUrl)
  return true
}

/**
 * Choix exclusif en cartes : un aperçu, un libellé et une précision. Mêmes
 * raccourcis clavier qu'un groupe radio natif (flèches).
 */
function ChoiceGroup<T extends string, O extends { value: T; label: string; hint: string }>({
  label,
  value,
  options,
  onChange,
  renderPreview,
  className,
}: {
  label: string
  value: T
  options: O[]
  onChange: (value: T) => void
  renderPreview: (option: O) => ReactNode
  className?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('grid gap-2', className)}>
      {options.map((option, index) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => {
              const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
              if (!direction) return
              event.preventDefault()
              const next = (index + direction + options.length) % options.length
              onChange(options[next].value)
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus()
            }}
            className={cn(
              'flex min-h-11 min-w-0 flex-col items-start gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors',
              selected
                ? 'border-[var(--accent)] bg-[var(--accent-muted)]'
                : 'border-[var(--border)] pointer-fine:hover:bg-[var(--hover)]'
            )}
          >
            <span className="flex h-6 items-center">{renderPreview(option)}</span>
            <span className="min-w-0">
              <span className="block text-xs font-medium text-[var(--text-primary)]">{option.label}</span>
              <span className="block text-[10px] leading-4 text-[var(--text-muted)]">{option.hint}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
