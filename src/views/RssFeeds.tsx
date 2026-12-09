import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ArrowUp,
  Bell,
  BookmarkPlus,
  Check,
  CheckCheck,
  Download,
  FileDown,
  Inbox,
  ListChecks,
  Loader2,
  Library,
  Link2,
  MoreHorizontal,
  RefreshCw,
  Rss,
  Rows2,
  Rows3,
  ScrollText,
  Sparkles,
  Settings,
  Upload,
  WifiOff,
  X,
} from 'lucide-react'
import { Button, Input, LoadingSpinner, Modal, Select } from '@/components/ui'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { MenuButton } from '@/components/ui/MenuButton'
import { Sparkline } from '@/components/rss/Sparkline'
import { TrendFocusCard } from '@/components/rss/TrendFocusCard'
import { AppNavRail, ArticlesIcon, ConstellationIcon } from '@/components/rss/AppNavRail'
import { AppIcon } from '@/components/rss/AppIcon'
import { AddSourcesButton } from '@/components/rss/AddSourcesButton'
import { SourceHealthModal } from '@/components/rss/SourceHealthModal'
import { KeywordInbox } from '@/components/rss/KeywordInbox'
import { ReadingLibrary, type LibrarySection } from '@/components/rss/ReadingLibrary'
import { TREND_TONE_COLOR, formatTrendDelta, trendTone } from '@/components/rss/trendTone'
import { SearchBar } from '@/components/search'
import {
  FeedRail,
  RssArticleRow,
  RssReadingPane,
  formatRefreshInterval,
  type FeedRailGroup,
  type SmartView,
} from '@/components/rss'
import { computeFeedStats, getFeedHealth, useRssStore, type RssFeedHealth } from '@/stores/rssStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { RssDensity, RssFeed, RssItem, RssItemTranslation, RssSavedSearch, RssSortMode } from '@/types/rss'
import { cn } from '@/lib/utils/cn'
import { validateRssFeedUrl } from '@/lib/rss/rssUrlValidation'
import { exportFeedsToOpml, parseOpml } from '@/lib/rss/opml'
import {
  filterItemsByKeyword,
  filterItemsByTerm,
  TREND_WINDOW_OPTIONS,
  type TrendFocusSelection,
} from '@/lib/rss/trendAnalysis'
import { useTrendReport } from '@/lib/hooks/useTrendReport'
import { REFRESH_INTERVAL_OPTIONS, REFRESH_OFF } from '@/lib/rss/refreshIntervals'
import { applyStoredTrendSelection } from '@/lib/rss/trendSelection'
import { foldForMatching } from '@/lib/rss/textAnalysis'
import { searchableArticleText } from '@/lib/rss/articleSearch'
import type { CatalogFeed } from '@/lib/rss/feedCatalog'
import { openFileDialog, saveFile } from '@/lib/platform/fileService'
import { confirmDialog } from '@/lib/platform/dialogService'
import type { LanguageCode } from '@/lib/ai/languages'
import { isAbortError } from '@/lib/ai/requestControl'
import { useMediaQuery } from '@/lib/hooks/useMediaQuery'
import { useOnlineStatus } from '@/lib/hooks/useOnlineStatus'
import { usePullToRefresh } from '@/lib/hooks/usePullToRefresh'
import { useHistoryBackGesture } from '@/lib/hooks/useHistoryBackGesture'
import { readLaunchIntent } from '@/lib/pwa/launchIntent'
import {
  getEffectiveProvider,
  getProviderLabel,
  isProviderConfigured,
} from '@/lib/utils/aiProvider'
import { aiErrorToUserMessage } from '@/lib/ai/aiProviderError'

/**
 * Vues secondaires chargées à la demande : le briefing, le catalogue et les paramètres représentent une part importante du bundle pour
 * des écrans qu'une session n'ouvre pas forcément. Import direct (et non via
 * le baril `@/components/rss`) : un export de baril les ramènerait dans le
 * chunk d'entrée.
 */
const FeedCatalogModal = lazy(() =>
  import('@/components/rss/FeedCatalogModal').then((m) => ({ default: m.FeedCatalogModal }))
)
const TrendBriefingPanel = lazy(() =>
  import('@/components/rss/TrendBriefingPanel').then((m) => ({ default: m.TrendBriefingPanel }))
)
const ConstellationView = lazy(() =>
  import('@/components/rss/ConstellationView').then((m) => ({ default: m.ConstellationView }))
)
const SettingsModal = lazy(() =>
  import('@/components/settings/SettingsModal').then((m) => ({ default: m.SettingsModal }))
)

/** Attente d'un volet paresseux : occupe toute la hauteur pour ne pas sauter. */
const lazyPanelFallback = (
  <div className="flex h-full items-center justify-center">
    <LoadingSpinner size="lg" className="text-[var(--text-muted)]" />
  </div>
)

const SORT_OPTIONS = [
  { value: 'recent', label: 'Plus récents' },
  { value: 'oldest', label: 'Plus anciens' },
  { value: 'source', label: 'Par source' },
]

const UNCATEGORIZED = 'Sources'
const ARTICLE_BATCH_SIZE = 80
const TREND_WINDOW_LABELS: Record<number, string> = { 6: '6 h', 24: '24 h', 72: '3 j', 168: '7 j' }
/** Sujets proposés en pastilles au-dessus de la liste. */
const TREND_CHIP_LIMIT = 4
/** Sujets candidats pour l'étiquette affichée sur chaque article. */
const TOPIC_TAG_TERM_LIMIT = 12
const SMART_VIEW_OPTIONS: { value: SmartView; label: string }[] = [
  { value: 'all', label: 'Tous' },
  { value: 'unread', label: 'Non lus' },
  { value: 'saved', label: 'Sauvegardés' },
]

/** Échappe une valeur pour un sélecteur d'attribut entre guillemets. */
function escapeAttributeValue(value: string): string {
  return value.replace(/["\\]/g, '\\$&')
}

/** Défilement, en px, au-delà duquel le bouton « Haut de page » apparaît. */
const BACK_TO_TOP_SCROLL_THRESHOLD = 700

/** Durée d'affichage d'un bandeau d'information avant effacement automatique. */
const BANNER_AUTO_DISMISS_MS = 30_000
const EMPTY_RSS_ITEMS: RssItem[] = []

/** Vue principale : liste et lecture, tendances, ou briefing. */
type RightPane = 'article' | 'trends' | 'briefing'

async function openExternalUrl(url: string) {
  if (!url) return
  window.open(url, '_blank', 'noopener,noreferrer')
}

function itemTime(item: RssItem): number {
  return item.publishedAt ?? item.fetchedAt
}

export function RssFeeds({ startAction }: { startAction?: 'catalog' | 'url' } = {}) {
  const feeds = useRssStore((state) => state.feeds)
  const items = useRssStore((state) => state.items)
  const selectedItemIds = useRssStore((state) => state.selectedItemIds)
  const isRefreshing = useRssStore((state) => state.isRefreshing)
  const refreshProgress = useRssStore((state) => state.refreshProgress)
  const refreshingFeedIds = useRssStore((state) => state.refreshingFeedIds)
  const settings = useRssStore((state) => state.settings)
  const addFeed = useRssStore((state) => state.addFeed)
  const importFeeds = useRssStore((state) => state.importFeeds)
  const addCatalogFeeds = useRssStore((state) => state.addCatalogFeeds)
  const updateRssSettings = useRssStore((state) => state.updateSettings)
  const updateFeed = useRssStore((state) => state.updateFeed)
  const deleteFeed = useRssStore((state) => state.deleteFeed)
  const refreshFeed = useRssStore((state) => state.refreshFeed)
  const refreshAllFeeds = useRssStore((state) => state.refreshAllFeeds)
  const markRead = useRssStore((state) => state.markRead)
  const markUnread = useRssStore((state) => state.markUnread)
  const markAllRead = useRssStore((state) => state.markAllRead)
  const toggleSaved = useRssStore((state) => state.toggleSaved)
  const setSelectedItems = useRssStore((state) => state.setSelectedItems)
  const markSelectedImported = useRssStore((state) => state.markSelectedImported)
  const getSelectedItemsAsMagicReviewText = useRssStore(
    (state) => state.getSelectedItemsAsMagicReviewText
  )
  const setItemTranslation = useRssStore((state) => state.setItemTranslation)
  const watchKeyword = useRssStore((state) => state.watchKeyword)
  const unwatchKeyword = useRssStore((state) => state.unwatchKeyword)
  const aiTrendSelection = useRssStore((state) => state.aiTrendSelection)
  const setAiTrendSelection = useRssStore((state) => state.setAiTrendSelection)
  const clearAiTrendSelection = useRssStore((state) => state.clearAiTrendSelection)
  const trendBriefing = useRssStore((state) => state.trendBriefing)
  const setTrendBriefing = useRssStore((state) => state.setTrendBriefing)
  const clearTrendBriefing = useRssStore((state) => state.clearTrendBriefing)
  const aiSettings = useSettingsStore()
  const updateAiSettings = useSettingsStore((state) => state.updateSettings)
  const isDarkTheme = aiSettings.theme === 'dark'
  const translationProvider = getEffectiveProvider(
    aiSettings.translationAiProvider,
    aiSettings.aiProvider
  )
  const translationProviderReady = isProviderConfigured(translationProvider, aiSettings)
  const trendProvider = getEffectiveProvider(aiSettings.rssAiProvider, aiSettings.aiProvider)
  const trendProviderLabel = getProviderLabel(trendProvider)
  const trendProviderReady =
    trendProvider !== 'heuristic' && isProviderConfigured(trendProvider, aiSettings)

  const [feedUrl, setFeedUrl] = useState('')
  const [scope, setScope] = useState<RssSavedSearch['source']>(null)
  const activeFeedId = scope?.kind === 'feed' ? scope.value : null
  const [activePackId, setActivePackId] = useState<string | null>(null)
  const [librarySection, setLibrarySection] = useState<LibrarySection | null>(null)
  const readerQueueRef = useRef<string[]>([])
  const setActiveFeedId = (id: string | null) => {
    setActivePackId(null)
    setScope(id ? { kind: 'feed', value: id } : null)
  }
  const [smartView, setSmartView] = useState<SmartView>('all')
  const [query, setQuery] = useState('')
  const [sortMode, setSortMode] = useState<RssSortMode>('recent')
  const [activeTerm, setActiveTerm] = useState<TrendFocusSelection | null>(null)
  const [openItemId, setOpenItemId] = useState<string | null>(null)
  const [error, setErrorState] = useState<string | null>(null)
  const [notice, setNoticeState] = useState<string | null>(null)
  /**
   * Relancé à chaque message affiché. Sans lui, réexporter deux fois d'affilée
   * réafficherait le même texte sans relancer le compte à rebours : le bandeau
   * disparaîtrait aussitôt, 30 s après le premier passage.
   */
  const [bannerNonce, setBannerNonce] = useState(0)

  const setError = useCallback((message: string | null) => {
    setErrorState(message)
    if (message) setBannerNonce((current) => current + 1)
  }, [])

  const setNotice = useCallback((message: string | null) => {
    setNoticeState(message)
    if (message) setBannerNonce((current) => current + 1)
  }, [])

  /**
   * Les bandeaux s'effacent seuls : ils accusent réception d'une action déjà
   * terminée et n'ont pas à occuper la barre jusqu'au prochain clic. La croix
   * reste là pour les congédier plus tôt.
   */
  useEffect(() => {
    if (!error && !notice) return
    const timeout = window.setTimeout(() => {
      setErrorState(null)
      setNoticeState(null)
    }, BANNER_AUTO_DISMISS_MS)
    return () => window.clearTimeout(timeout)
  }, [error, notice, bannerNonce])
  const [isAddingFeed, setIsAddingFeed] = useState(false)
  const [showAddFeedModal, setShowAddFeedModal] = useState(false)
  const [addFeedError, setAddFeedError] = useState<string | null>(null)
  const [editingFeed, setEditingFeed] = useState<RssFeed | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editUrl, setEditUrl] = useState('')
  const [editCategory, setEditCategory] = useState('')
  const [editRefreshInterval, setEditRefreshInterval] = useState<number | null>(null)
  const [showBackToTop, setShowBackToTop] = useState(false)
  const [showSettingsModal, setShowSettingsModal] = useState(false)
  const [settingsTarget, setSettingsTarget] = useState<'briefing' | undefined>()
  const [showCatalog, setShowCatalog] = useState(false)
  /**
   * Les modales paresseuses restent montées une fois ouvertes : Radix a besoin
   * du composant dans l'arbre pour animer la fermeture, on ne peut donc pas
   * les conditionner directement sur `open`.
   */
  const [hasOpenedCatalog, setHasOpenedCatalog] = useState(false)
  const [hasOpenedSettings, setHasOpenedSettings] = useState(false)

  useEffect(() => {
    if (showCatalog) setHasOpenedCatalog(true)
  }, [showCatalog])
  useEffect(() => {
    if (showSettingsModal) setHasOpenedSettings(true)
  }, [showSettingsModal])
  useEffect(() => {
    if (!startAction) return
    setRightPane('article')
    setShowCatalog(startAction === 'catalog')
    setShowAddFeedModal(startAction === 'url')
  }, [startAction])
  const [translatingId, setTranslatingId] = useState<string | null>(null)
  const [translationErrors, setTranslationErrors] = useState<Record<string, string>>({})
  const [showOriginalIds, setShowOriginalIds] = useState<Set<string>>(new Set())
  const [isRefiningTrends, setIsRefiningTrends] = useState(false)
  const [trendRefinementError, setTrendRefinementError] = useState<string | null>(null)
  const trendRefinementAbortRef = useRef<AbortController | null>(null)
  const [selectedPane, setRightPane] = useState<RightPane | null>(null)
  const [startedOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine)
  const rightPane = selectedPane ?? (startedOffline || settings.showTrendsByDefault === false || !feeds.length ? 'article' : 'trends')
  const [isGeneratingBriefing, setIsGeneratingBriefing] = useState(false)
  const [briefingError, setBriefingError] = useState<string | null>(null)
  const briefingAbortRef = useRef<AbortController | null>(null)
  const [renderedItemCount, setRenderedItemCount] = useState(ARTICLE_BATCH_SIZE)
  const articleListRef = useRef<HTMLDivElement | null>(null)
  /**
   * Le volet Articles se démonte à chaque changement d'onglet mobile et au
   * passage dans le lecteur. Une `ref` seule ne le signale à personne : les
   * effets qui doivent s'attacher au conteneur défilant s'accrochent donc à
   * cet état, réévalué par la callback ref à chaque (dé)montage.
   */
  const [articleListNode, setArticleListNode] = useState<HTMLDivElement | null>(null)
  const setArticleListElement = useCallback((node: HTMLDivElement | null) => {
    articleListRef.current = node
    setArticleListNode(node)
  }, [])
  const listScrollTopRef = useRef(0)
  /**
   * Dernier article atteint en balayant d'un article à l'autre. La position
   * mémorisée à l'ouverture ne dit plus rien après dix articles parcourus :
   * au retour, on recentre la liste sur celui que l'on vient de lire.
   */
  const readerNavigatedIdRef = useRef<string | null>(null)
  const prefersReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null)

  /**
   * Composition mobile (< 1024 px) : un seul volet à l'écran, navigation par
   * onglets bas + tiroir de sources. Le bureau conserve la grille trois
   * colonnes ; `isDesktop` évite de monter deux fois les mêmes composants.
   */
  const isDesktop = useMediaQuery('(min-width: 1024px)')
  const isWideDesktop = useMediaQuery('(min-width: 1280px)')
  const isOnline = useOnlineStatus()
  const [isSourcesOpen, setIsSourcesOpen] = useState(false)
  const [showSourceHealth, setShowSourceHealth] = useState(false)
  const [showKeywordInbox, setShowKeywordInbox] = useState(false)
  const [catchupRequested, setCatchupRequested] = useState(false)
  const keywordAlerts = useRssStore((state) => state.keywordAlerts)
  const markKeywordAlertsSeen = useRssStore((state) => state.markKeywordAlertsSeen)
  const unseenAlerts = keywordAlerts.filter(({ seenAt }) => !seenAt).length

  /**
   * Raccourcis d'application et cible de partage (cf. manifeste).
   * Lu une seule fois : `readLaunchIntent` nettoie la query au passage.
   */
  useEffect(() => {
    const intent = readLaunchIntent()

    if (intent.view === 'alerts') {
      setShowKeywordInbox(true)
      setCatchupRequested(true)
    } else if (intent.view === 'trends' || intent.view === 'briefing') {
      setRightPane(intent.view)
    } else if (intent.view) {
      setSmartView(intent.view)
      setRightPane('article')
    }

    if (intent.sharedUrl) {
      setFeedUrl(intent.sharedUrl)
      setAddFeedError(null)
      setShowAddFeedModal(true)
    }
  }, [])

  /**
   * Clic sur une notification de mot-clé suivi : le service worker remet la
   * fenêtre au premier plan puis transmet le terme, on filtre la liste dessus.
   */
  useEffect(() => {
    const onServiceWorkerMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; term?: string } | null
      if (data?.type === 'KEYWORD_PUSH_CLICK') {
        setShowKeywordInbox(true)
        setCatchupRequested(true)
        return
      }
      if (data?.type !== 'NOTIFICATION_CLICK' || !data.term) return
      setActiveTerm({ key: foldForMatching(data.term), label: data.term, kind: 'keyword' })
      setQuery('')
      setRightPane('article')
      setOpenItemId(null)
    }

    navigator.serviceWorker?.addEventListener('message', onServiceWorkerMessage)
    return () => navigator.serviceWorker?.removeEventListener('message', onServiceWorkerMessage)
  }, [])

  useEffect(() => {
    if (!catchupRequested || !isOnline) return
    const refresh = () => {
      setCatchupRequested(false)
      void refreshAllFeeds()
    }
    if (useRssStore.persist.hasHydrated()) {
      refresh()
      return
    }
    return useRssStore.persist.onFinishHydration(refresh)
  }, [catchupRequested, isOnline, refreshAllFeeds])

  useEffect(() => {
    if (isWideDesktop) setIsSourcesOpen(false)
  }, [isWideDesktop])

  const deferredQuery = useDeferredValue(query)
  const deferredTrendItems = useDeferredValue(items, EMPTY_RSS_ITEMS)
  const normalizedQuery = deferredQuery.trim()
  const density: RssDensity = settings.density ?? 'comfortable'
  const trendWindowHours = settings.trendWindowHours ?? 24
  const watchedKeywords = useMemo(
    () => (settings.watchedKeywords ?? []).map((keyword) => keyword.term),
    [settings.watchedKeywords]
  )

  const selectedIds = useMemo(() => new Set(selectedItemIds), [selectedItemIds])
  const refreshingSet = useMemo(() => new Set(refreshingFeedIds), [refreshingFeedIds])
  const feedById = useMemo(() => new Map(feeds.map((feed) => [feed.id, feed])), [feeds])
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
  const feedStats = useMemo(() => computeFeedStats(items), [items])

  const latestItemByFeed = useMemo(() => {
    const latest = new Map<string, number>()
    for (const item of items) {
      const timestamp = itemTime(item)
      const current = latest.get(item.feedId)
      if (current === undefined || timestamp > current) latest.set(item.feedId, timestamp)
    }
    return latest
  }, [items])

  const feedHealth = useMemo(() => {
    const health = new Map<string, RssFeedHealth>()
    for (const feed of feeds) {
      health.set(feed.id, getFeedHealth(feed, latestItemByFeed.get(feed.id) ?? null))
    }
    return health
  }, [feeds, latestItemByFeed])

  const railGroups = useMemo<FeedRailGroup[]>(() => {
    const byCategory = new Map<string, RssFeed[]>()
    for (const feed of feeds) {
      const category = feed.category?.trim() || UNCATEGORIZED
      byCategory.set(category, [...(byCategory.get(category) ?? []), feed])
    }
    return Array.from(byCategory.entries())
      .map(([category, groupFeeds]) => ({
        category,
        feeds: [...groupFeeds].sort((a, b) => a.title.localeCompare(b.title, 'fr')),
      }))
      .sort((a, b) => {
        // La catégorie fourre-tout reste en bas, les régions sont alphabétiques.
        if (a.category === UNCATEGORIZED) return 1
        if (b.category === UNCATEGORIZED) return -1
        return a.category.localeCompare(b.category, 'fr')
      })
  }, [feeds])

  const sourceGroup = scope?.kind === 'group' ? settings.sourceGroups?.find(({ id }) => id === scope.value) : null
  const sourceIds = useMemo(() => {
    if (!scope) return undefined
    if (scope.kind === 'feed') return [scope.value]
    if (scope.kind === 'group') return sourceGroup?.feedIds ?? []
    return feeds.filter((feed) => (feed.category?.trim() || UNCATEGORIZED) === scope.value).map(({ id }) => id)
  }, [scope, feeds, sourceGroup])
  const scopedFeeds = useMemo(() => sourceIds ? new Set(sourceIds) : null, [sourceIds])
  const activePack = settings.readingPacks?.find(({ id }) => id === activePackId)
  const packIds = useMemo(() => activePack ? new Set(activePack.itemIds) : null, [activePack])

  const totals = useMemo(
    () => ({
      all: items.length,
      unread: items.filter((item) => !item.readAt).length,
      saved: items.filter((item) => item.savedAt).length,
    }),
    [items]
  )

  const visibleItems = useMemo(() => {
    const foldedQuery = foldForMatching(normalizedQuery)

    let filtered = items.filter((item) => {
      if (scopedFeeds && !scopedFeeds.has(item.feedId)) return false
      if (packIds && !packIds.has(item.id)) return false
      if (smartView === 'unread' && item.readAt) return false
      if (smartView === 'saved' && !item.savedAt) return false
      if (!foldedQuery) return true

      return searchableArticleText(item, feedById.get(item.feedId)?.title).includes(foldedQuery)
    })

    if (activeTerm) {
      filtered = activeTerm.kind === 'keyword'
        ? filterItemsByKeyword(filtered, activeTerm.label)
        : filterItemsByTerm(filtered, activeTerm.key)
    }

    if (sortMode === 'recent') return filtered
    const collator = new Intl.Collator('fr')
    return filtered.sort((a, b) => {
      if (sortMode === 'oldest') return itemTime(a) - itemTime(b)
      if (sortMode === 'source') {
        const titleA = feedById.get(a.feedId)?.title ?? ''
        const titleB = feedById.get(b.feedId)?.title ?? ''
        const byTitle = collator.compare(titleA, titleB)
        if (byTitle !== 0) return byTitle
      }
      return itemTime(b) - itemTime(a)
    })
  }, [activeTerm, feedById, items, normalizedQuery, packIds, scopedFeeds, smartView, sortMode])
  const visibleItemsRef = useRef(visibleItems)
  useLayoutEffect(() => { visibleItemsRef.current = visibleItems }, [visibleItems])

  const trendRequest = useMemo(
    () => ({
        items: deferredTrendItems,
        windowHours: trendWindowHours,
        watchedKeywords,
        feedIds: sourceIds,
        focus: activeTerm,
      }),
    [sourceIds, activeTerm, deferredTrendItems, trendWindowHours, watchedKeywords]
  )
  const { report: trendReport, pending: trendsPending } = useTrendReport(trendRequest, trendWindowHours)

  // Le tri IA est rejoué sur chaque rapport recalculé : il survit donc à
  // l’arrivée de nouveaux articles, à un changement de fenêtre et à toute
  // interaction dans l’interface. Seul le bouton « Local » l’annule.
  const displayedTrendReport = useMemo(
    () =>
      aiTrendSelection ? applyStoredTrendSelection(trendReport, aiTrendSelection) : trendReport,
    [aiTrendSelection, trendReport]
  )

  // Étiquette de sujet par article : le premier terme du classement qui le
  // contient. Les objets sont créés une fois par rapport, pour que les lignes
  // mémoïsées ne se repeignent pas à chaque rendu.
  const topicByItemId = useMemo(() => {
    const map = new Map<string, { label: string; color: string }>()
    for (const term of displayedTrendReport.terms.slice(0, TOPIC_TAG_TERM_LIMIT)) {
      const topic = { label: term.label, color: TREND_TONE_COLOR[trendTone(term)] }
      for (const itemId of term.itemIds) {
        if (!map.has(itemId)) map.set(itemId, topic)
      }
    }
    return map
  }, [displayedTrendReport])

  const trendChips = useMemo(
    () => displayedTrendReport.terms.slice(0, TREND_CHIP_LIMIT),
    [displayedTrendReport]
  )

  useEffect(() => () => trendRefinementAbortRef.current?.abort(), [])
  useEffect(() => () => briefingAbortRef.current?.abort(), [])


  // Un échec d’affinage porte sur un rapport précis : il n’a plus de sens dès
  // que les articles ou la fenêtre changent. La sélection, elle, reste.
  useEffect(() => setTrendRefinementError(null), [trendReport])

  const handleRefineTrends = useCallback(async () => {
    if (!trendProviderReady || isRefiningTrends || trendsPending) return

    trendRefinementAbortRef.current?.abort()
    const controller = new AbortController()
    trendRefinementAbortRef.current = controller
    setIsRefiningTrends(true)
    setTrendRefinementError(null)

    try {
      const { refineTrendReportWithAi, toStoredTrendSelection } = await import(
        '@/lib/rss/trendRefinementService'
      )
      const refinement = await refineTrendReportWithAi({
        report: trendReport,
        items,
        feeds,
        provider: trendProvider,
        settings: aiSettings,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return

      setAiTrendSelection(
        toStoredTrendSelection(refinement, {
          providerLabel: getProviderLabel(refinement.provider),
          windowHours: trendWindowHours,
        })
      )
      setActiveTerm((current) =>
        current && refinement.rejectedKeys.includes(current.key) ? null : current
      )
    } catch (refinementError) {
      if (controller.signal.aborted || isAbortError(refinementError)) return
      setTrendRefinementError(aiErrorToUserMessage(refinementError, trendProviderLabel))
    } finally {
      if (trendRefinementAbortRef.current === controller) {
        trendRefinementAbortRef.current = null
        setIsRefiningTrends(false)
      }
    }
  }, [
    aiSettings,
    feeds,
    isRefiningTrends,
    items,
    setAiTrendSelection,
    trendProvider,
    trendProviderLabel,
    trendProviderReady,
    trendReport,
    trendWindowHours,
    trendsPending,
  ])

  // Le briefing a sa propre période : on ne veut pas qu’un réglage de la
  // fenêtre des tendances change la portée d’un briefing déjà rédigé.
  const briefingWindowHours = settings.briefingWindowHours ?? 24
  const briefingTopic = settings.briefingTopic ?? ''
  const briefingRequest = useMemo(
    () =>
      rightPane !== 'briefing' || (briefingWindowHours === trendWindowHours && !activeTerm)
        ? null
        : ({
            items: deferredTrendItems,
            windowHours: briefingWindowHours,
            watchedKeywords,
            feedIds: sourceIds,
          }),
    [
      sourceIds,
      activeTerm,
      rightPane,
      briefingWindowHours,
      deferredTrendItems,
      trendWindowHours,
      watchedKeywords,
    ]
  )
  const alternateBriefing = useTrendReport(briefingRequest, briefingWindowHours)
  const briefingReport = briefingRequest ? alternateBriefing.report : trendReport
  const briefingPending = (briefingRequest ? alternateBriefing.pending : trendsPending) || deferredTrendItems !== items

  const displayedBriefingReport = useMemo(
    () =>
      aiTrendSelection
        ? applyStoredTrendSelection(briefingReport, aiTrendSelection)
        : briefingReport,
    [aiTrendSelection, briefingReport]
  )

  const handleGenerateBriefing = useCallback(async () => {
    if (!trendProviderReady || isGeneratingBriefing || briefingPending) return

    briefingAbortRef.current?.abort()
    const controller = new AbortController()
    briefingAbortRef.current = controller
    setIsGeneratingBriefing(true)
    setBriefingError(null)

    try {
      const { generateTrendBriefing } = await import('@/lib/rss/trendBriefingService')
      const briefing = await generateTrendBriefing({
        report: displayedBriefingReport,
        items,
        feeds,
        feedIds: sourceIds,
        topic: briefingTopic,
        provider: trendProvider,
        settings: aiSettings,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return

      setTrendBriefing({
        lines: briefing.lines,
        citations: briefing.citations,
        stats: briefing.stats,
        windowHours: briefingWindowHours,
        topic: briefingTopic.trim(),
        generatedAt: briefing.generatedAt,
        providerLabel: getProviderLabel(briefing.provider),
      })
    } catch (generationError) {
      if (controller.signal.aborted || isAbortError(generationError)) return
      setBriefingError(aiErrorToUserMessage(generationError, trendProviderLabel))
    } finally {
      if (briefingAbortRef.current === controller) {
        briefingAbortRef.current = null
        setIsGeneratingBriefing(false)
      }
    }
  }, [
    sourceIds,
    aiSettings,
    briefingTopic,
    briefingWindowHours,
    briefingPending,
    displayedBriefingReport,
    feeds,
    isGeneratingBriefing,
    items,
    setTrendBriefing,
    trendProvider,
    trendProviderLabel,
    trendProviderReady,
  ])

  const activeFeed = activeFeedId ? feedById.get(activeFeedId) : null
  const scopeLabel = activeFeed?.title ?? sourceGroup?.name ?? (scope?.kind === 'category' ? scope.value : null)
  const openItem = openItemId ? (itemById.get(openItemId) ?? null) : null
  const selectedCount = selectedItemIds.length

  // Un article retiré du cache ou d’un flux supprimé ne doit pas laisser le volet
  // de lecture sur un identifiant fantôme.
  useEffect(() => {
    if (openItemId && !itemById.has(openItemId)) {
      setOpenItemId(null)
    }
  }, [itemById, openItemId])

  const handleOpenItem = useCallback(
    (item: RssItem) => {
      // Sur mobile la liste est démontée pendant la lecture : on garde la
      // position pour ne pas renvoyer l'utilisateur en haut au retour.
      listScrollTopRef.current = articleListRef.current?.scrollTop ?? 0
      readerNavigatedIdRef.current = null
      const currentItems = visibleItemsRef.current
      readerQueueRef.current = currentItems.some(({ id }) => id === item.id)
        ? currentItems.map(({ id }) => id)
        : [item.id]
      setOpenItemId(item.id)
      setRightPane('article')
      if (settings.markReadOnOpen !== false && !item.readAt) {
        markRead([item.id])
      }
    },
    [markRead, settings.markReadOnOpen]
  )

  /**
   * Rang de l'article ouvert dans la liste filtrée — la même que celle que
   * l'on vient de quitter, filtres et tri compris. Naviguer depuis le lecteur
   * suit donc exactement l'ordre affiché à l'écran.
   */
  const readingQueue = useMemo(() => openItemId
    ? readerQueueRef.current.filter((id) => itemById.has(id))
    : [], [itemById, openItemId])
  const openItemIndex = openItemId ? readingQueue.indexOf(openItemId) : -1

  /**
   * Article précédent (-1) ou suivant (+1) depuis le lecteur.
   *
   * À la différence de `handleOpenItem`, on ne touche PAS à la position
   * mémorisée de la liste : sur mobile elle est démontée, son `scrollTop`
   * vaut zéro, et la lire ici ramènerait l'utilisateur en haut au retour.
   */
  const goToAdjacentItem = useCallback(
    (offset: 1 | -1) => {
      if (openItemIndex < 0) return
      const targetIndex = openItemIndex + offset
      const target = itemById.get(readingQueue[targetIndex])
      if (!target) return

      // La liste ne peint qu'un lot à la fois : au-delà, la ligne n'existerait
      // pas au retour et le recentrage tomberait à côté.
      const visibleIndex = visibleItems.findIndex(({ id }) => id === target.id)
      setRenderedItemCount((count) => Math.max(count, visibleIndex + 1))
      readerNavigatedIdRef.current = target.id
      setOpenItemId(target.id)
      if (settings.markReadOnOpen !== false && !target.readAt) {
        markRead([target.id])
      }
    },
    [itemById, markRead, openItemIndex, readingQueue, settings.markReadOnOpen, visibleItems]
  )

  const handleAddFeed = async () => {
    setAddFeedError(null)
    setNotice(null)
    const validation = validateRssFeedUrl(feedUrl)
    let allowHttp = false

    if (!validation.ok) {
      const httpValidation = validateRssFeedUrl(feedUrl, { allowHttp: true })
      if (httpValidation.ok && httpValidation.isHttp) {
        allowHttp = await confirmDialog(
          'Ce flux utilise HTTP, donc son contenu peut être observé ou modifié sur le réseau. Voulez-vous quand même l’ajouter ?',
          {
            title: 'Flux non sécurisé',
            okLabel: 'Ajouter',
            cancelLabel: 'Annuler',
            kind: 'warning',
          }
        )
        if (!allowHttp) return
      } else {
        setAddFeedError(validation.error)
        return
      }
    }

    setIsAddingFeed(true)
    try {
      const id = await addFeed(feedUrl, { allowHttp })
      setFeedUrl('')
      setActiveFeedId(id)
      setRightPane('article')
      setShowAddFeedModal(false)
    } catch (addError) {
      setAddFeedError(
        addError instanceof Error ? addError.message : 'Impossible d’ajouter ce flux.'
      )
    } finally {
      setIsAddingFeed(false)
    }
  }

  const closeAddFeedModal = () => {
    setShowAddFeedModal(false)
    setFeedUrl('')
    setAddFeedError(null)
  }

  const handleAddCatalogFeeds = useCallback(
    async (catalogFeeds: CatalogFeed[], category: string) => {
      setError(null)
      const result = addCatalogFeeds(catalogFeeds, category)
      if (result.added === 0) {
        setNotice('Ces sources sont déjà dans votre liste.')
        return { added: 0, failed: 0 }
      }

      setNotice(
        `${result.added} source${result.added > 1 ? 's' : ''} ajoutée${result.added > 1 ? 's' : ''}. Chargement en cours…`
      )
      setRightPane('article')
      let done = 0
      let failed = 0
      await Promise.all(result.feedIds.map(async (feedId) => {
        try {
          await refreshFeed(feedId)
        } catch {
          failed++
        } finally {
          done++
          setNotice(`${result.added} sources ajoutées · ${done}/${result.added} chargées${failed ? ` · ${failed} échec(s)` : ''}`)
        }
      }))
      setNotice(
        `${result.added} source(s) ajoutée(s). ${failed ? `${failed} flux en échec, à consulter dans Sources.` : 'Chargement terminé.'}`
      )
      return { added: result.added, failed }
    },
    [addCatalogFeeds, refreshFeed]
  )

  // Lu dans le store au moment du clic : la fonction reste stable et ne
  // force pas chaque ligne mémoïsée à se repeindre à chaque sélection.
  const handleSelectItem = useCallback(
    (id: string, checked: boolean) => {
      const current = useRssStore.getState().selectedItemIds
      setSelectedItems(
        checked ? [...current, id] : current.filter((itemId) => itemId !== id)
      )
    },
    [setSelectedItems]
  )

  const handleSwipeToggleRead = useCallback(
    (item: RssItem) => (item.readAt ? markUnread([item.id]) : markRead([item.id])),
    [markRead, markUnread]
  )

  const handleSelectVisible = () => {
    const visibleIds = visibleItems.map((item) => item.id)
    const visibleIdSet = new Set(visibleIds)
    const allVisibleSelected =
      visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id))
    setSelectedItems(
      allVisibleSelected
        ? selectedItemIds.filter((id) => !visibleIdSet.has(id))
        : Array.from(new Set([...selectedItemIds, ...visibleIds]))
    )
  }

  const renderedItems = useMemo(
    () => visibleItems.slice(0, renderedItemCount),
    [renderedItemCount, visibleItems]
  )
  const hasMoreItems = renderedItems.length < visibleItems.length

  const loadMoreItems = useCallback(() => {
    setRenderedItemCount((count) =>
      Math.min(count + ARTICLE_BATCH_SIZE, visibleItems.length)
    )
  }, [visibleItems.length])

  // Chaque nouveau périmètre repart d'une première peinture bornée. Les
  // compteurs et les actions de masse continuent d'utiliser `visibleItems`.
  useEffect(() => {
    setRenderedItemCount(ARTICLE_BATCH_SIZE)
    listScrollTopRef.current = 0
  }, [scope, activePackId, activeTerm?.key, query, smartView, sortMode])

  /**
   * Restaure la position de la liste au retour du lecteur (mobile).
   * `useLayoutEffect` pour éviter un saut visible, et une seconde passe à la
   * frame suivante : le premier lot d'articles peut être encore en peinture.
   */
  useLayoutEffect(() => {
    if (isDesktop || openItemId) return
    const scroller = articleListRef.current
    if (!scroller) return

    // Sortie après avoir balayé d'un article à l'autre : on se cale sur le
    // dernier lu plutôt que sur le point de départ, devenu sans rapport.
    const navigatedId = readerNavigatedIdRef.current
    readerNavigatedIdRef.current = null
    if (navigatedId) {
      const selector = `[data-item-id="${escapeAttributeValue(navigatedId)}"]`
      const row = scroller.querySelector(selector)
      if (row) {
        const align = () => row.scrollIntoView({ block: 'center' })
        align()
        const frame = requestAnimationFrame(align)
        return () => cancelAnimationFrame(frame)
      }
    }

    const target = listScrollTopRef.current
    if (target === 0) return

    scroller.scrollTop = target
    const frame = requestAnimationFrame(() => {
      scroller.scrollTop = target
    })
    return () => cancelAnimationFrame(frame)
  }, [isDesktop, openItemId])

  useEffect(() => {
    const root = articleListNode
    const sentinel = loadMoreSentinelRef.current
    if (!root || !sentinel || !hasMoreItems || typeof IntersectionObserver === 'undefined') {
      return
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreItems()
      },
      { root, rootMargin: '400px 0px', threshold: 0 }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [articleListNode, hasMoreItems, loadMoreItems])

  const handleExportSelection = async () => {
    const markdown = getSelectedItemsAsMagicReviewText()
    if (!markdown.trim()) return

    try {
      await saveFile(markdown, 'veille-selection.md', 'text/markdown')
      markSelectedImported()
      setNotice('Sélection exportée en Markdown.')
    } catch (exportError) {
      setError(
        exportError instanceof Error
          ? exportError.message
          : 'Impossible d’exporter la sélection.'
      )
    }
  }

  const startEditFeed = (feed: RssFeed) => {
    setEditingFeed(feed)
    setEditTitle(feed.title)
    setEditUrl(feed.url)
    setEditCategory(feed.category ?? '')
    setEditRefreshInterval(feed.refreshIntervalMinutes)
  }

  const saveFeedEdit = () => {
    if (!editingFeed) return
    const validation = validateRssFeedUrl(editUrl, { allowHttp: true })
    if (!validation.ok) {
      setError(validation.error)
      return
    }
    const urlChanged = validation.url !== editingFeed.url
    if (urlChanged && feeds.some(({ id, url }) => id !== editingFeed.id && url === validation.url)) {
      setError('Cette adresse est déjà utilisée par une autre source.')
      return
    }
    updateFeed(editingFeed.id, {
      title: editTitle.trim() || new URL(validation.url).hostname,
      url: validation.url,
      category: editCategory.trim() || undefined,
      refreshIntervalMinutes: editRefreshInterval,
      ...(urlChanged ? { lastFetchedAt: null, lastSuccessAt: null, lastError: null, issue: null, consecutiveFailures: 0 } : {}),
    })
    if (urlChanged && editingFeed.enabled && isOnline) void refreshFeed(editingFeed.id).catch(() => undefined)
    setEditingFeed(null)
  }

  const handleDeleteFeed = async (feed: RssFeed) => {
    const confirmed = await confirmDialog(
      `Supprimer le flux « ${feed.title} » ? Les articles non sauvegardés seront retirés.`,
      {
        title: 'Supprimer ce flux ?',
        okLabel: 'Supprimer',
        cancelLabel: 'Annuler',
        kind: 'warning',
      }
    )
    if (confirmed) {
      deleteFeed(feed.id)
      if (activeFeedId === feed.id) {
        setActiveFeedId(null)
      }
    }
  }

  const handleMarkAllRead = async () => {
    const scopedUnread = scope || activePack ? items.filter((item) =>
      !item.readAt && (!scopedFeeds || scopedFeeds.has(item.feedId)) && (!packIds || packIds.has(item.id))
    ) : null
    const scopeName = scopeLabel ?? activePack?.name
    const confirmationScope = scopeName ? `« ${scopeName} »` : 'tous les flux'
    const unreadCount = scopedUnread?.length ?? totals.unread
    if (unreadCount === 0) return

    const confirmed = await confirmDialog(
      unreadCount === 1
        ? `Marquer comme lu l’unique article non lu de ${confirmationScope} ?`
        : `Marquer comme lus les ${unreadCount} articles non lus de ${confirmationScope} ?`,
      {
        title: 'Tout marquer comme lu ?',
        okLabel: 'Marquer lu',
        cancelLabel: 'Annuler',
      }
    )
    if (confirmed) {
      if (scopedUnread) markRead(scopedUnread.map(({ id }) => id))
      else markAllRead()
    }
  }

  const handleImportOpml = async () => {
    setError(null)
    setNotice(null)
    try {
      const files = await openFileDialog({
        multiple: false,
        filters: [{ name: 'OPML', extensions: ['opml', 'xml'] }],
      })
      const file = files?.[0]
      if (!file) return

      const entries = parseOpml(await file.text())
      const containsHttp = entries.some((entry) =>
        entry.url.trim().toLowerCase().startsWith('http://')
      )
      const allowHttp = containsHttp
        ? await confirmDialog(
            'Cet OPML contient au moins un flux HTTP non chiffré. Voulez-vous importer ces flux quand même ?',
            {
              title: 'Flux non sécurisés',
              okLabel: 'Importer',
              cancelLabel: 'Annuler',
              kind: 'warning',
            }
          )
        : false
      const result = importFeeds(entries, { allowHttp })
      let failed = 0
      if (settings.refreshImportedFeeds && result.feedIds.length > 0) {
        let complete = 0
        await Promise.all(result.feedIds.map(async (feedId) => {
          try {
            await refreshFeed(feedId)
          } catch {
            failed++
          } finally {
            complete++
            setNotice(`Import OPML · ${complete}/${result.added} flux traités`)
          }
        }))
      }

      setNotice(
        result.added > 0
          ? `${result.added} flux importé${result.added > 1 ? 's' : ''}. ${result.skipped} ignoré${result.skipped > 1 ? 's' : ''}.${failed ? ` ${failed} flux en échec.` : ''}`
          : `Aucun nouveau flux importé. ${result.skipped} ignoré${result.skipped > 1 ? 's' : ''}.`
      )
    } catch (importError) {
      setError(
        importError instanceof Error ? importError.message : 'Impossible d’importer cet OPML.'
      )
    }
  }

  const handleTranslateItem = useCallback(
    async (item: RssItem) => {
      if (translatingId) return
      const targetLanguage = (settings.translationTargetLanguage || 'fr') as LanguageCode
      const cached = item.translation
      if (cached && cached.targetLanguage === targetLanguage) {
        setShowOriginalIds((prev) => {
          const next = new Set(prev)
          if (next.has(item.id)) next.delete(item.id)
          else next.add(item.id)
          return next
        })
        return
      }

      if (!translationProviderReady) {
        setTranslationErrors((prev) => ({
          ...prev,
          [item.id]:
            'Configurez un fournisseur IA dans les paramètres pour traduire.',
        }))
        return
      }

      setTranslatingId(item.id)
      setTranslationErrors((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })

      const sourceSummary = item.summary || item.contentSnippet || ''
      const composed = sourceSummary ? `${item.title}\n\n${sourceSummary}` : item.title
      try {
        // Import dynamique : la pile IA (SDK fournisseurs) ne doit pas peser
        // sur le chunk d'entrée, seule la première traduction la télécharge.
        const { translateText } = await import('@/lib/ai/translationService')
        const result = await translateText({
          sourceText: composed,
          sourceLanguage: 'auto',
          targetLanguage,
          settings: aiSettings,
        })
        const lines = result.translatedText.split(/\n{2,}/)
        const translatedTitle = (lines[0] ?? '').trim() || item.title
        const translatedSummary = lines.slice(1).join('\n\n').trim()
        const translation: RssItemTranslation = {
          title: translatedTitle,
          summary: translatedSummary,
          targetLanguage,
          detectedSourceLanguage: result.detectedSourceLanguage,
          translatedAt: Date.now(),
        }
        setItemTranslation(item.id, translation)
        setShowOriginalIds((prev) => {
          if (!prev.has(item.id)) return prev
          const next = new Set(prev)
          next.delete(item.id)
          return next
        })
      } catch (translationError) {
        if (isAbortError(translationError)) return
        const message =
          translationError instanceof Error ? translationError.message : 'La traduction a échoué.'
        setTranslationErrors((prev) => ({ ...prev, [item.id]: message }))
      } finally {
        setTranslatingId((current) => (current === item.id ? null : current))
      }
    },
    [
      aiSettings,
      settings.translationTargetLanguage,
      setItemTranslation,
      translatingId,
      translationProviderReady,
    ]
  )

  const handleExportOpml = async () => {
    setError(null)
    setNotice(null)
    try {
      await saveFile(exportFeedsToOpml(feeds), 'diplorevue-flux-rss.opml', 'text/x-opml+xml')
      setNotice(`${feeds.length} flux exporté${feeds.length > 1 ? 's' : ''} en OPML.`)
    } catch (exportError) {
      setError(
        exportError instanceof Error ? exportError.message : 'Impossible d’exporter les flux OPML.'
      )
    }
  }

  const targetLanguage = (settings.translationTargetLanguage || 'fr') as LanguageCode
  const subscribedUrls = useMemo(() => new Set(feeds.map((feed) => feed.url)), [feeds])
  const lastRefreshAt = useMemo(
    () => feeds.reduce<number | null>((latest, feed) => (feed.lastSuccessAt && (!latest || feed.lastSuccessAt > latest) ? feed.lastSuccessAt : latest), null),
    [feeds]
  )
  const listTitle = activeFeed
    ? activeFeed.title
    : smartView === 'unread'
      ? 'Non lus'
      : smartView === 'saved'
        ? 'Sauvegardés'
        : 'Tous les articles'

  /** Ferme la lecture : bouton retour du volet mobile. */
  const closeReader = useCallback(() => setOpenItemId(null), [])

  /**
   * Retour système (bouton Android, geste de bord) : referme le panneau
   * ouvert au lieu de quitter l'application — c'est le réflexe le plus
   * courant sur mobile, et il donnait jusqu'ici le pire résultat possible.
   */
  useHistoryBackGesture(!isDesktop && Boolean(openItemId), closeReader)
  useHistoryBackGesture(isSourcesOpen, () => setIsSourcesOpen(false))

  /** Navigation mobile : re-taper l'onglet actif ramène à la racine (liste). */
  const handleMobileTab = useCallback(
    (value: RightPane | 'sources' | 'settings') => {
      if (value === 'sources') {
        setIsSourcesOpen(true)
        return
      }
      if (value === 'settings') {
        setSettingsTarget(undefined)
        setShowSettingsModal(true)
        return
      }
      if (value === rightPane) {
        if (value === 'article' && openItemId) setOpenItemId(null)
        return
      }
      setRightPane(value)
    },
    [openItemId, rightPane]
  )

  /** Rester sur les tendances permet de consulter immédiatement le détail du sujet. */
  const selectTerm = useCallback(
    (term: { key: string; label: string }) => {
      setActiveTerm({ key: term.key, label: term.label })
      setQuery('')
    },
    []
  )

  const startAddUrl = () => {
    setShowCatalog(false)
    setIsSourcesOpen(false)
    setAddFeedError(null)
    setShowAddFeedModal(true)
  }

  function showLibrary(section: LibrarySection) {
    setIsSourcesOpen(false)
    setLibrarySection(section)
  }

  function openLibraryView(source: RssSavedSearch['source'], search?: RssSavedSearch, packId?: string) {
    setScope(source)
    setActivePackId(packId ?? null)
    setSmartView(search?.view ?? 'all')
    setQuery(search?.query ?? '')
    setActiveTerm(search?.term ?? null)
    setOpenItemId(null)
    setRightPane('article')
    setLibrarySection(null)
    if (packId) {
      setSelectedItems([])
      const pack = settings.readingPacks?.find(({ id }) => id === packId)
      if (pack) setShowOriginalIds((current) => new Set([...current, ...pack.itemIds]))
    }
  }

  const sourceGroupButton = (
    <Button variant="ghost" className="mb-1 w-full justify-start" onClick={() => showLibrary('groups')}>
      <Library className="h-4 w-4" aria-hidden="true" /> Groupes de sources
    </Button>
  )

  // ── Blocs partagés entre la composition bureau et la composition mobile ──

  /** Rail des sources : colonne de gauche au bureau, tiroir sur mobile. */
  const feedRailElement = (
    <FeedRail
      groups={railGroups}
      stats={feedStats}
      health={feedHealth}
      refreshingFeedIds={refreshingSet}
      activeFeedId={activeFeedId}
      totals={totals}
      variant={isDesktop ? 'sidebar' : 'drawer'}
      onSelectFeed={(feedId) => {
        setActiveFeedId(feedId)
        setIsSourcesOpen(false)
      }}
      onRefreshFeed={(feedId) => void refreshFeed(feedId).catch(() => undefined)}
      onToggleFeed={(feed) => updateFeed(feed.id, { enabled: !feed.enabled })}
      onEditFeed={(feed) => {
        // Le formulaire d'édition s'ouvre en modal au-dessus du tiroir :
        // on replie le tiroir pour laisser la place sur mobile.
        setIsSourcesOpen(false)
        startEditFeed(feed)
      }}
      onDeleteFeed={(feed) => void handleDeleteFeed(feed)}
    />
  )

  /** Pied du tiroir des sources (mobile) : mêmes actions que le rail du bureau. */
  const railActionBar = (
    <div className="flex flex-shrink-0 gap-1.5 border-t border-[var(--border)] px-3 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
      <AddSourcesButton
        onClick={() => {
          setShowCatalog(true)
          setIsSourcesOpen(false)
        }}
      />
      <MenuButton
        label="Autres actions sur les sources"
        placement="top"
        className="flex h-12 w-11 items-center justify-center rounded-xl border border-[var(--border)] text-[var(--text-secondary)]"
        entries={[
          {
            label: 'État des sources',
            icon: <Rss className="h-4 w-4" aria-hidden="true" />,
            onSelect: () => { setIsSourcesOpen(false); setShowSourceHealth(true) },
          },
          {
            label: 'Coller l’adresse d’un flux',
            icon: <Link2 className="h-4 w-4" aria-hidden="true" />,
            onSelect: () => {
              setAddFeedError(null)
              setShowAddFeedModal(true)
              setIsSourcesOpen(false)
            },
          },
          { label: 'Importer un fichier OPML', icon: <Upload className="h-4 w-4" aria-hidden="true" />, onSelect: () => void handleImportOpml() },
          {
            label: 'Exporter en OPML',
            icon: <Download className="h-4 w-4" aria-hidden="true" />,
            onSelect: () => void handleExportOpml(),
            disabled: feeds.length === 0,
          },
        ]}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </MenuButton>
    </div>
  )

  const handleRefreshAll = useCallback(async () => {
    if (useRssStore.getState().isRefreshing) return
    await refreshAllFeeds()
    const progress = useRssStore.getState().refreshProgress
    if (progress?.failed) setNotice(`${progress.failed} flux en échec sur ${progress.total}. Consultez État des sources pour les réessayer.`)
  }, [refreshAllFeeds, setNotice])


  /**
   * Tirer pour rafraîchir : seul geste de rafraîchissement sur mobile, le
   * pull-to-refresh natif étant neutralisé globalement. Désarmé au bureau
   * (souris) et hors connexion, où il ne pourrait qu'échouer.
   */
  const pullToRefresh = usePullToRefresh(articleListNode, {
    enabled: !isDesktop && isOnline && feeds.length > 0,
    onRefresh: handleRefreshAll,
  })

  /**
   * Bouton « Haut de page » : la liste mobile se déroule sur des centaines
   * d'articles, et le geste de remontée au pouce y est long. Réattaché à
   * chaque (re)montage du volet — le conteneur défilant disparaît du DOM dès
   * qu'un autre onglet ou le lecteur prend la place.
   */
  useEffect(() => {
    if (isDesktop) {
      setShowBackToTop(false)
      return
    }
    const scroller = articleListNode
    if (!scroller) return

    // React ignore un `setState` de valeur identique : inutile d'amortir
    // l'écouteur, seuls les passages de seuil provoquent un rendu.
    const onScroll = () => setShowBackToTop(scroller.scrollTop > BACK_TO_TOP_SCROLL_THRESHOLD)

    onScroll()
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [isDesktop, articleListNode])

  const scrollListToTop = useCallback(() => {
    articleListRef.current?.scrollTo({
      top: 0,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    })
  }, [prefersReducedMotion])

  /** La barre d'actions occupe le bas du volet : le bouton flottant la dégage. */
  // Barre contextuelle : elle n'apparaît qu'avec une sélection, partout.
  const showListActionBar = selectedCount > 0

  const articleListSection = (
    <section className="relative flex h-full min-h-0 flex-col" aria-label="Articles">
        {/* Deux rangées : vues et actions, puis recherche et filtres. */}
        <div className="flex flex-shrink-0 flex-col gap-2.5 border-b border-[var(--border)] px-4 pt-3.5 pb-3">
          <h2 className="sr-only">{listTitle}</h2>
          <div className="flex min-w-0 items-center gap-1">
            <SegmentedControl<SmartView>
              size="sm"
              value={smartView}
              onChange={setSmartView}
              options={SMART_VIEW_OPTIONS}
              className="mr-auto min-w-0 flex-1"
            />
            <MenuButton
              label="Options des articles"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--hover)]"
              entries={[
                { label: 'Recherches enregistrées', icon: <Library className="h-4 w-4" aria-hidden="true" />, onSelect: () => showLibrary('searches') },
                { label: 'Groupes de sources', onSelect: () => showLibrary('groups') },
                { label: 'Packs hors connexion', icon: <Download className="h-4 w-4" aria-hidden="true" />, onSelect: () => showLibrary('packs') },
                { label: 'Sélectionner les articles visibles', icon: <ListChecks className="h-4 w-4" aria-hidden="true" />, onSelect: handleSelectVisible, disabled: visibleItems.length === 0 },
                { label: 'Marquer tout comme lu', icon: <CheckCheck className="h-4 w-4" aria-hidden="true" />, onSelect: () => void handleMarkAllRead(), disabled: totals.unread === 0 },
                ...SORT_OPTIONS.map((option) => ({
                  label: option.label,
                  icon: option.value === sortMode ? <Check className="h-4 w-4" aria-hidden="true" /> : undefined,
                  onSelect: () => setSortMode(option.value as RssSortMode),
                })),
                { label: density === 'compact' ? 'Affichage confortable' : 'Affichage compact', icon: density === 'compact' ? <Rows2 className="h-4 w-4" aria-hidden="true" /> : <Rows3 className="h-4 w-4" aria-hidden="true" />, onSelect: () => updateRssSettings({ density: density === 'compact' ? 'comfortable' : 'compact' }) },
              ]}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </MenuButton>
          </div>

        </div>
        <div
          ref={setArticleListElement}
          data-testid="article-scroller"
          className={cn(
            'min-h-0 flex-1 overflow-auto overscroll-contain',
            !isDesktop && 'touch-pan-y'
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 py-2">
            <SearchBar value={query} onChange={setQuery} placeholder="Rechercher…" className="min-w-[8rem] flex-1" />
            <span
              className="shrink-0 font-mono text-xs text-[var(--text-muted)] tabular-nums"
              data-testid="filtered-article-count"
              title={`${visibleItems.length} articles`}
            >
              {visibleItems.length}
            </span>
            <button type="button" className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--hover)]"
              onClick={() => showLibrary('searches')} aria-label="Recherches enregistrées" title="Recherches enregistrées">
              <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
            </button>
            {scopeLabel || activePack ? (
              <span className="flex min-h-11 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-[var(--border-strong)] pl-3 text-xs text-[var(--text-primary)]">
                <span className="truncate font-medium">{scopeLabel ?? activePack?.name}</span>
                <button
                  type="button"
                  onClick={() => setActiveFeedId(null)}
                  aria-label="Afficher toutes les sources"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] pointer-fine:hover:bg-[var(--hover)] pointer-fine:hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            ) : null}
            {smartView === 'saved' && !activePack ? (
              <Button variant="ghost" size="sm" onClick={() => showLibrary('packs')}>
                <Download className="h-4 w-4" aria-hidden="true" /> Packs
              </Button>
            ) : null}
            {activeTerm ? (
              <span className="flex min-h-11 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-[var(--accent)] bg-[var(--accent-muted)] pl-3 text-xs text-[var(--text-primary)]">
                <span className="sr-only">Filtré sur « {activeTerm.label} »</span>
                <span aria-hidden="true" className="truncate font-medium">{activeTerm.label}</span>
                <button
                  type="button"
                  onClick={() => setActiveTerm(null)}
                  aria-label="Retirer le filtre de tendance"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] pointer-fine:hover:bg-[var(--hover)] pointer-fine:hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            ) : null}
          </div>
          {pullToRefresh.pull > 0 || pullToRefresh.refreshing ? (
            <div
              className="pointer-events-none flex items-center justify-center overflow-hidden"
              style={{ height: pullToRefresh.refreshing ? 44 : pullToRefresh.pull }}
              aria-hidden="true"
            >
              {/* Pastille pleine plutôt qu'une icône nue : sur fond sombre, un
                  glyphe de 16 px se perd dans la bande dégagée par la traction. */}
              <span
                data-testid="pull-indicator"
                data-armed={pullToRefresh.armed || pullToRefresh.refreshing ? 'true' : 'false'}
                className={cn(
                  'flex h-9 w-9 items-center justify-center rounded-full border shadow-sm transition-colors duration-150',
                  pullToRefresh.armed || pullToRefresh.refreshing
                    ? 'border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-muted)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text-muted)]'
                )}
              >
                <RefreshCw
                  className={cn('h-4 w-4', pullToRefresh.refreshing && 'animate-spin')}
                  style={
                    prefersReducedMotion || pullToRefresh.refreshing
                      ? undefined
                      : { transform: `rotate(${pullToRefresh.pull * 3}deg)` }
                  }
                />
              </span>
            </div>
          ) : null}
          {visibleItems.length === 0 ? (
            <EmptyState
              hasFeeds={feeds.length > 0 || items.length > 0}
              hasFilters={Boolean(normalizedQuery || activeTerm || scope || activePack)}
              hasItems={items.length > 0}
              view={smartView}
              onOpenCatalog={() => setShowCatalog(true)}
              onAddUrl={startAddUrl}
              onReset={() => openLibraryView(null)}
            />
          ) : (
            <>
              {trendChips.length > 0 && !activeTerm && !normalizedQuery ? (
                <div className="flex min-w-0 items-center gap-2 overflow-x-auto px-4 pt-3 pb-1 [scrollbar-width:none]">
                  <span className="rss-section-label shrink-0 uppercase text-[var(--text-muted)]">En ce moment</span>
                  {trendChips.map((term) => {
                    const color = TREND_TONE_COLOR[trendTone(term)]
                    return (
                      <button
                        key={term.key}
                        type="button"
                        onClick={() => selectTerm(term)}
                        className="rss-trend-chip flex min-h-11 shrink-0 items-center gap-2 rounded-full border border-[var(--border)] pr-3 pl-2.5 text-xs text-[var(--text-primary)] transition-[background-color,transform] duration-200 sm:min-h-8 pointer-fine:hover:-translate-y-px pointer-fine:hover:bg-[var(--hover)]"
                      >
                        <Sparkline values={term.buckets} width={26} height={11} color={color} lineOnly />
                        <span className="max-w-[9rem] truncate font-medium">{term.label}</span>
                        <span className="font-mono text-[11px] tabular-nums" style={{ color }}>
                          {formatTrendDelta(term)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : null}
              <ul className="flex flex-col gap-0.5 py-1.5">
                {renderedItems.map((item) => {
                  const cached =
                    item.translation && item.translation.targetLanguage === targetLanguage
                      ? item.translation
                      : null
                  const showTranslated = Boolean(cached) && !showOriginalIds.has(item.id)
                  return (
                    <RssArticleRow
                      key={item.id}
                      item={item}
                      feed={feedById.get(item.feedId)}
                      selected={selectedIds.has(item.id)}
                      selectionMode={showListActionBar}
                      active={openItemId === item.id}
                      density={density}
                      displayTitle={showTranslated && cached ? cached.title : item.title}
                      displaySummary={
                        showTranslated && cached
                          ? cached.summary || item.contentSnippet || item.summary
                          : item.contentSnippet || item.summary
                      }
                      topic={topicByItemId.get(item.id)}
                      highlight={normalizedQuery || undefined}
                      onOpen={handleOpenItem}
                      onSelectedChange={handleSelectItem}
                      onToggleSaved={toggleSaved}
                      onSwipeToggleRead={isDesktop ? undefined : handleSwipeToggleRead}
                      onSwipeToggleSaved={isDesktop ? undefined : toggleSaved}
                    />
                  )
                })}
              </ul>
              {hasMoreItems ? (
                <div className="flex flex-col items-center gap-2 px-3 py-4">
                  <div ref={loadMoreSentinelRef} className="h-px w-full" aria-hidden="true" />
                  <Button variant="ghost" size="sm" onClick={loadMoreItems}>
                    Afficher{' '}
                    {Math.min(ARTICLE_BATCH_SIZE, visibleItems.length - renderedItems.length)}{' '}
                    articles supplémentaires
                  </Button>
                  <span className="text-xs text-[var(--text-muted)] tabular-nums" aria-live="polite">
                    {renderedItems.length} sur {visibleItems.length} affichés
                  </span>
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* Barre de sélection flottante : n'apparaît qu'avec au moins un
            article coché, pour laisser la place aux contenus le reste du temps. */}
        {showListActionBar ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3">
            <div className="cst-menu pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-1.5 shadow-[0_14px_40px_rgba(0,0,0,0.28)] sm:rounded-full sm:pl-3">
              <span className="mr-1 text-xs font-medium whitespace-nowrap text-[var(--text-primary)] tabular-nums">
                {selectedCount} sélectionné{selectedCount > 1 ? 's' : ''}
              </span>
              <button
                type="button"
                onClick={handleSelectVisible}
                disabled={visibleItems.length === 0}
                className="flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs text-[var(--text-secondary)] transition-colors sm:min-h-9 pointer-fine:hover:bg-[var(--hover)] pointer-fine:hover:text-[var(--text-primary)]"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sm:hidden">Tout</span><span className="hidden sm:inline">Tout le visible</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedItems([])}
                className="flex min-h-11 items-center rounded-full px-3 text-xs text-[var(--text-secondary)] transition-colors sm:min-h-9 pointer-fine:hover:bg-[var(--hover)] pointer-fine:hover:text-[var(--text-primary)]"
              >
                Effacer
              </button>
              <button
                type="button"
                onClick={() => showLibrary('packs')}
                className="flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--hover)]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" /> Créer un pack
              </button>
              <button
                type="button"
                onClick={() => void handleExportSelection()}
                className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--text-primary)] px-4 text-xs font-semibold text-[var(--bg-primary)] transition-opacity sm:min-h-9 pointer-fine:hover:opacity-90"
              >
                <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                Exporter
              </button>
            </div>
          </div>
        ) : null}

        {/* Haut de page — mobile seulement : au bureau, la molette et la
            barre de défilement rendent le raccourci superflu. */}
        {!isDesktop && showBackToTop ? (
          <button
            type="button"
            onClick={scrollListToTop}
            aria-label="Revenir en haut de la liste"
            className={cn(
              'absolute right-4 z-10 flex h-11 w-11 items-center justify-center rounded-full',
              'glass-surface-strong border border-[var(--glass-border)] text-[var(--text-primary)]',
              'shadow-[0_10px_28px_rgba(15,23,42,0.24)] transition-transform duration-150 active:scale-95',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
              showListActionBar ? 'bottom-16' : 'bottom-4',
              !prefersReducedMotion && 'animate-lift-in'
            )}
          >
            <ArrowUp className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}
      </section>
  )

  const constellationProps = {
    report: displayedTrendReport,
    itemById,
    feedById,
    activeKey: activeTerm && activeTerm.kind !== 'keyword' ? activeTerm.key : null,
    watchedTerms: watchedKeywords,
    onSelectTerm: selectTerm,
    onClearSelection: () => setActiveTerm(null),
    onOpenItem: handleOpenItem,
    onViewArticles: () => {
      if (!isDesktop) setOpenItemId(null)
      setRightPane('article')
    },
    onWatchTerm: watchKeyword,
  }



  const trendRefinementLabel = aiTrendSelection?.providerLabel ?? trendProviderLabel
  const trendsToolbarElement = (
    <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
      <SegmentedControl<string>
        size="sm"
        className="flex-1 sm:flex-none"
        value={String(trendWindowHours)}
        onChange={(value) => updateRssSettings({ trendWindowHours: Number(value) })}
        options={TREND_WINDOW_OPTIONS.map((hours) => ({ value: String(hours), label: TREND_WINDOW_LABELS[hours] ?? `${hours} h` }))}
      />
      {aiTrendSelection ? (
        // Affinage actif : l'état tient dans le bouton lui-même (relancer ou
        // revenir au classement local) plutôt que dans un bandeau séparé.
        <div
          role="group"
          aria-label="Affinage IA"
          className="flex h-9 shrink-0 items-center rounded-xl border border-[color-mix(in_srgb,var(--trend-new)_45%,transparent)] bg-[color-mix(in_srgb,var(--trend-new)_10%,transparent)] text-xs"
        >
          <button
            type="button"
            onClick={() => void handleRefineTrends()}
            disabled={!trendProviderReady || isRefiningTrends || trendsPending}
            title={`Sélection affinée par ${trendRefinementLabel}. Les volumes restent calculés localement. Cliquer pour relancer.`}
            aria-label={`Sélection affinée par ${trendRefinementLabel}. Relancer l’affinage`}
            className="flex h-full items-center gap-1.5 rounded-l-xl pr-2 pl-2.5 font-medium text-[var(--text-primary)] disabled:cursor-not-allowed pointer-fine:enabled:hover:bg-[var(--hover)]"
          >
            {isRefiningTrends ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" style={{ color: 'var(--trend-new)' }} />
            )}
            <span className="hidden sm:inline">Affiné · {trendRefinementLabel}</span>
            <span className="sm:hidden">IA</span>
          </button>
          <button
            type="button"
            onClick={() => {
              clearAiTrendSelection()
              setTrendRefinementError(null)
            }}
            aria-label="Revenir au classement local"
            title="Revenir au classement local"
            className="flex h-full w-9 items-center justify-center rounded-r-xl border-l border-[color-mix(in_srgb,var(--trend-new)_35%,transparent)] text-[var(--text-muted)] sm:w-8 pointer-fine:hover:bg-[var(--hover)] pointer-fine:hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void handleRefineTrends()}
          disabled={!trendProviderReady || isRefiningTrends || trendsPending}
          title={trendProviderReady ? `Écarter les termes génériques avec ${trendProviderLabel}` : 'Configurez un fournisseur dans Paramètres → IA'}
          aria-label="Affiner les tendances avec l’IA"
          className="shrink-0"
        >
          {isRefiningTrends ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          <span className="hidden sm:inline">Affiner avec l’IA</span>
          <span className="sm:hidden">IA</span>
        </Button>
      )}
      <span role="status" className="sr-only">
        {aiTrendSelection ? `Sélection affinée par ${trendRefinementLabel}. Les volumes restent calculés localement.` : ''}
      </span>
      {trendRefinementError ? (
        <p
          role="alert"
          title={trendRefinementError}
          className="flex min-w-0 basis-full items-center gap-1.5 text-[11px] text-[var(--error)] sm:max-w-[18rem] sm:basis-auto"
        >
          <span className="min-w-0 flex-1 truncate">{trendRefinementError}</span>
          <button
            type="button"
            onClick={() => setTrendRefinementError(null)}
            aria-label="Masquer l’erreur"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full sm:h-7 sm:w-7 pointer-fine:hover:bg-[var(--hover)]"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </p>
      ) : null}
    </div>
  )

  /** Vue « Tendances » du bureau : la constellation, avec le classement détaillé à droite. */
  const constellationElement = (
    <Suspense fallback={lazyPanelFallback}>
    <ConstellationView
      {...constellationProps}
      compact={!isDesktop}
      emptyActions={feeds.length === 0 ? (
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={() => setShowCatalog(true)}>Choisir des sources</Button>
          <Button variant="secondary" onClick={startAddUrl}>Coller une URL</Button>
        </div>
      ) : undefined}
      toolbar={trendsToolbarElement}
      activeWatched={activeTerm?.kind === 'keyword' ? activeTerm.label : null}
      onSelectWatched={(term) => {
        if (activeTerm?.kind === 'keyword' && activeTerm.label === term) {
          setActiveTerm(null)
          return
        }
        setActiveTerm({ key: foldForMatching(term), label: term, kind: 'keyword' })
        setQuery('')
      }}
      onUnwatchTerm={unwatchKeyword}
      focusPanel={
        displayedTrendReport.focus ? (
          <TrendFocusCard
            focus={displayedTrendReport.focus}
            report={displayedTrendReport}
            onClear={() => setActiveTerm(null)}
            onViewArticles={() => {
              if (!isDesktop) setOpenItemId(null)
              setRightPane('article')
            }}
          />
        ) : undefined
      }
    />
    </Suspense>
  )

  const briefingPanelElement = (
    <Suspense fallback={lazyPanelFallback}>
      <TrendBriefingPanel
        briefing={trendBriefing}
        windowHours={briefingWindowHours}
        onWindowChange={(hours) => updateRssSettings({ briefingWindowHours: hours })}
        topic={briefingTopic}
        onTopicChange={(value) => updateRssSettings({ briefingTopic: value })}
        currentItemCount={briefingReport.itemCount}
        preparing={briefingPending}
        available={trendProviderReady}
        loading={isGeneratingBriefing}
        providerLabel={trendProviderLabel}
        error={briefingError}
        onGenerate={() => void handleGenerateBriefing()}
        onClear={() => {
          clearTrendBriefing()
          setBriefingError(null)
        }}
        onOpenSettings={() => {
          setSettingsTarget('briefing')
          setShowSettingsModal(true)
        }}
        topicSuggestions={displayedTrendReport.terms.slice(0, 6).map((term) => term.label)}
      />
    </Suspense>
  )

  // Le sujet de l'article ouvert et ses voisins, pour le relier à la constellation.
  const readerTopicTerm = useMemo(
    () => (openItem ? displayedTrendReport.terms.slice(0, TOPIC_TAG_TERM_LIMIT).find((term) => term.itemIds.includes(openItem.id)) ?? null : null),
    [displayedTrendReport, openItem]
  )
  const readerTopic = useMemo(() => {
    if (!readerTopicTerm || !openItem) return undefined
    const itemSet = new Set(readerTopicTerm.itemIds)
    const related = displayedTrendReport.terms
      .slice(0, TOPIC_TAG_TERM_LIMIT)
      .filter((term) => term.key !== readerTopicTerm.key && term.itemIds.some((id) => itemSet.has(id)))
      .slice(0, 3)
      .map((term) => ({ label: term.label, color: TREND_TONE_COLOR[trendTone(term)] }))
    const alsoCoveredBy = Array.from(
      new Set(
        readerTopicTerm.feedIds
          .filter((feedId) => feedId !== openItem.feedId)
          .map((feedId) => feedById.get(feedId)?.title)
          .filter((title): title is string => Boolean(title))
      )
    ).slice(0, 4)
    return {
      label: readerTopicTerm.label,
      color: TREND_TONE_COLOR[trendTone(readerTopicTerm)],
      delta: formatTrendDelta(readerTopicTerm),
      related,
      alsoCoveredBy,
    }
  }, [displayedTrendReport, feedById, openItem, readerTopicTerm])
  const readerSuggestions = displayedTrendReport.terms.slice(0, 4).map((term) => ({
    key: term.key,
    label: term.label,
    color: TREND_TONE_COLOR[trendTone(term)],
    delta: formatTrendDelta(term),
    count: term.count,
    onSelect: () => selectTerm(term),
  }))

  const readingPaneElement = (
    <RssReadingPane
      item={openItem}
      feed={openItem ? feedById.get(openItem.feedId) : undefined}
      targetLanguage={targetLanguage}
      isTranslating={translatingId === openItem?.id}
      translationError={openItem ? translationErrors[openItem.id] : undefined}
      showOriginal={openItem ? showOriginalIds.has(openItem.id) : false}
      textSize={settings.readerTextSize}
      onBack={isDesktop ? undefined : closeReader}
      // Navigation d'article en article : mobile uniquement, comme le retour.
      // Aux extrémités de la liste, le rappel est absent — le volet en déduit
      // seul quoi désactiver et jusqu'où résister au balayage.
      onPreviousItem={
        !isDesktop && openItemIndex > 0 ? () => goToAdjacentItem(-1) : undefined
      }
      onNextItem={
        !isDesktop && openItemIndex >= 0 && openItemIndex < readingQueue.length - 1
          ? () => goToAdjacentItem(1)
          : undefined
      }
      position={
        !isDesktop && openItemIndex >= 0
          ? { index: openItemIndex, total: readingQueue.length }
          : undefined
      }
      onTranslate={() => {
        if (openItem) void handleTranslateItem(openItem)
      }}
      onToggleRead={() => {
        if (!openItem) return
        if (openItem.readAt) markUnread([openItem.id])
        else markRead([openItem.id])
      }}
      onToggleSaved={() => {
        if (openItem) toggleSaved(openItem.id)
      }}
      onOpenOriginal={() => {
        if (openItem) void openExternalUrl(openItem.link)
      }}
      topic={readerTopic}
      onShowTopic={readerTopicTerm ? () => {
        selectTerm(readerTopicTerm)
        setRightPane('trends')
      } : undefined}
      suggestions={readerSuggestions}
    />
  )

  const statusBanner =
    !isOnline ? (
        <div
          className="flex flex-shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-500/8 px-4 py-1.5 text-xs text-amber-800 dark:text-amber-300"
          role="status"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">
            Hors connexion — vos articles restent consultables.
          </span>
        </div>
      ) : isRefreshing && refreshProgress && refreshProgress.total > 0 ? (
        <div role="status" className="shrink-0 border-b border-[var(--border)] px-4 py-1.5 text-xs text-[var(--text-secondary)]">
          Actualisation · {refreshProgress.done}/{refreshProgress.total} flux traités
          {refreshProgress.failed ? ` · ${refreshProgress.failed} échec(s)` : ''}
        </div>
      ) : error || notice ? (
        <div
          className={cn(
            'flex flex-shrink-0 items-center gap-2 border-b px-4 py-1.5 text-xs',
            error
              ? 'border-red-500/20 bg-red-500/8 text-red-700 dark:text-red-300'
              : 'border-emerald-500/20 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300'
          )}
          role="status"
        >
          <span className="min-w-0 flex-1 truncate">{error ?? notice}</span>
          <button
            type="button"
            onClick={() => {
              setError(null)
              setNotice(null)
            }}
            aria-label="Masquer ce message"
            className="rounded p-0.5 hover:bg-[var(--hover)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-[var(--bg-primary)]">
      {isDesktop || (rightPane === 'article' && openItem) ? null : (
        /* En-tête compact mobile : marque, état et rafraîchissement. Sources
           et réglages vivent dans la barre d'onglets. */
        <header className="relative z-20 flex flex-shrink-0 items-center gap-1 bg-transparent px-2 pt-[calc(env(safe-area-inset-top)+0.625rem)] pb-2">
          <AppIcon size={30} className="mr-1.5 ml-2" />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[17px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">Veille</p>
            <p className="truncate text-[11px] text-[var(--text-muted)]">
              {feeds.length === 0
                ? 'Aucune source suivie'
                : !isOnline
                  ? 'Hors connexion'
                  : `${totals.unread} non lu${totals.unread > 1 ? 's' : ''} · ${feeds.length} source${feeds.length > 1 ? 's' : ''}`}
            </p>
          </div>
          <button type="button" onClick={() => setShowKeywordInbox(true)}
            className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] active:bg-[var(--hover)]"
            aria-label={unseenAlerts ? `Alertes de veille · ${unseenAlerts} nouvelles` : 'Alertes de veille'}>
            <Bell className="h-5 w-5" aria-hidden="true" />
            {unseenAlerts ? <span className="absolute top-2.5 right-2.5 h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden="true" /> : null}
          </button>
          <button
            type="button"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] disabled:opacity-40 active:bg-[var(--hover)]"
            onClick={() => void handleRefreshAll()}
            disabled={feeds.length === 0 || !isOnline || isRefreshing}
            title="Rafraîchir toutes les sources"
            aria-label="Rafraîchir toutes les sources"
          >
            <RefreshCw className={cn('h-5 w-5', isRefreshing && 'animate-spin')} aria-hidden="true" />
          </button>
        </header>
      )}

      {/* Messages en bandeau fin : ils ne doivent pas repousser les volets */}
      {isDesktop ? null : statusBanner}

      {isDesktop ? (
        /* Bureau : rail de navigation, puis une vue plein écran. */
        <div className="grid min-h-0 flex-1 grid-cols-[176px_minmax(0,1fr)] xl:grid-cols-[248px_minmax(0,1fr)]">
          <AppNavRail
            view={rightPane}
            onNavigate={setRightPane}
            unreadCount={totals.unread}
            feedCount={feeds.length}
            hasRisingTopics={displayedTrendReport.terms.some((term) => {
              const tone = trendTone(term)
              return tone === 'hot' || tone === 'new'
            })}
            isRefreshing={isRefreshing}
            isOnline={isOnline}
            lastRefreshAt={lastRefreshAt}
            isDarkTheme={isDarkTheme}
            onRefresh={() => void handleRefreshAll()}
            onOpenCatalog={() => setShowCatalog(true)}
            onOpenSourceHealth={() => setShowSourceHealth(true)}
            onOpenAlerts={() => setShowKeywordInbox(true)}
            unseenAlerts={unseenAlerts}
            onAddFeedUrl={() => {
              setAddFeedError(null)
              setShowAddFeedModal(true)
            }}
            onImportOpml={() => void handleImportOpml()}
            onExportOpml={() => void handleExportOpml()}
            onToggleTheme={() => updateAiSettings({ theme: isDarkTheme ? 'light' : 'dark' })}
            onOpenSettings={() => {
              setSettingsTarget(undefined)
              setShowSettingsModal(true)
            }}
          >
            {isWideDesktop ? (
              <>{sourceGroupButton}{feedRailElement}</>
            ) : (
              <Button variant="ghost" className="w-full justify-start" data-mobile-sources="" onClick={() => setIsSourcesOpen(true)}>
                <Rss className="h-4 w-4" aria-hidden="true" /> Sources
              </Button>
            )}
          </AppNavRail>
          <main className="flex min-h-0 flex-col border-l border-[var(--border)]">
            {statusBanner}
            <div className="min-h-0 flex-1 overflow-hidden">
              {rightPane === 'trends' ? (
                constellationElement
              ) : rightPane === 'briefing' ? (
                briefingPanelElement
              ) : (
                <div className="grid h-full grid-cols-[minmax(360px,0.85fr)_minmax(0,1.15fr)] divide-x divide-[var(--border)]">
                  {articleListSection}
                  {readingPaneElement}
                </div>
              )}
            </div>
          </main>
        </div>
      ) : (
        <>
          {/* Mobile : un seul volet à la fois ; la barre d'onglets pilote l'affichage. */}
          <div className="min-h-0 flex-1 overflow-hidden">
            {rightPane === 'article' && !openItem
              ? articleListSection
              : rightPane === 'trends'
                ? constellationElement
                : rightPane === 'briefing'
                  ? briefingPanelElement
                  : readingPaneElement}
          </div>

          <MobileTabBar
            value={rightPane}
            onChange={handleMobileTab}
            unreadCount={totals.unread}
            hasRisingTopics={displayedTrendReport.terms.some((term) => {
              const tone = trendTone(term)
              return tone === 'hot' || tone === 'new'
            })}
          />
        </>
      )}

      {!isWideDesktop ? (
          <Dialog.Root open={isSourcesOpen} onOpenChange={setIsSourcesOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="animate-fade-in fixed inset-0 z-40 bg-black/45" />
              <Dialog.Content
                onCloseAutoFocus={(event) => {
                  event.preventDefault()
                  document.querySelector<HTMLButtonElement>('[data-mobile-sources]')?.focus()
                }}
                className="animate-drawer-in fixed inset-y-0 left-0 z-40 flex w-[320px] max-w-[90vw] flex-col border-r border-[var(--border)] bg-[var(--bg-primary)] shadow-2xl focus:outline-none">
                <div className="flex flex-shrink-0 items-center justify-between border-b border-[var(--border)] pt-[calc(env(safe-area-inset-top)+0.75rem)] pr-2 pb-3 pl-4">
                  <Dialog.Title className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                    Sources <span className="font-mono text-xs font-normal text-[var(--text-muted)]">{feeds.length}</span>
                  </Dialog.Title>
                  <Dialog.Description className="sr-only">Choisissez une source ou gérez vos abonnements RSS.</Dialog.Description>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-11 w-11 shrink-0 p-0"
                    title="Fermer"
                    aria-label="Fermer le tiroir des sources"
                    onClick={() => setIsSourcesOpen(false)}
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-auto p-2">{sourceGroupButton}{feedRailElement}</div>
                {railActionBar}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
      ) : null}

      {showKeywordInbox ? (
        <KeywordInbox alerts={keywordAlerts} feeds={feeds} keywords={settings.watchedKeywords} online={isOnline} refreshing={isRefreshing}
          onClose={() => setShowKeywordInbox(false)} onRefresh={() => void handleRefreshAll()} onMarkSeen={markKeywordAlertsSeen}
          onOpen={(alert) => {
            markKeywordAlertsSeen(alert.id)
            const item = itemById.get(alert.itemId)
            if (item) {
              setShowKeywordInbox(false)
              handleOpenItem(item)
            } else if (alert.url) void openExternalUrl(alert.url)
          }} />
      ) : null}

      {showSourceHealth ? (
        <SourceHealthModal feeds={feeds} health={feedHealth} refreshing={refreshingSet} online={isOnline}
          onClose={() => setShowSourceHealth(false)} onRetry={refreshFeed}
          onEdit={(feed) => { setShowSourceHealth(false); startEditFeed(feed) }} />
      ) : null}

      {librarySection ? (
        <ReadingLibrary
          key={librarySection}
          section={librarySection}
          onClose={() => {
            setLibrarySection(null)
            if (scope?.kind === 'group' && !useRssStore.getState().settings.sourceGroups?.some(({ id }) => id === scope.value)) setScope(null)
            if (activePackId && !useRssStore.getState().settings.readingPacks?.some(({ id }) => id === activePackId)) setActivePackId(null)
          }}
          currentSearch={{ source: scope, query, view: smartView, term: activeTerm }}
          categories={railGroups.map(({ category }) => category)}
          onSearch={(search) => openLibraryView(search.source, search)}
          onCategory={(category) => openLibraryView({ kind: 'category', value: category })}
          onGroup={(id) => openLibraryView({ kind: 'group', value: id })}
          onPack={(id) => openLibraryView(null, undefined, id)}
        />
      ) : null}

      {hasOpenedCatalog ? (
        <Suspense fallback={null}>
          <FeedCatalogModal
            open={showCatalog}
            onOpenChange={setShowCatalog}
            subscribedUrls={subscribedUrls}
            onAddFeeds={handleAddCatalogFeeds}
            onAddUrl={startAddUrl}
          />
        </Suspense>
      ) : null}

      <Modal
        open={showAddFeedModal}
        onOpenChange={(open) => {
          if (open) setShowAddFeedModal(true)
          else closeAddFeedModal()
        }}
        title="Ajouter un flux RSS"
        description="Collez le lien du flux RSS ou Atom à suivre."
        size="sm"
        footer={
          <div className="flex gap-2">
            <Button variant="ghost" onClick={closeAddFeedModal}>
              Annuler
            </Button>
            <Button onClick={() => void handleAddFeed()} isLoading={isAddingFeed}>
              Ajouter
            </Button>
          </div>
        }
      >
        <Input
          autoFocus
          type="url"
          label="URL du flux"
          aria-label="URL du flux"
          value={feedUrl}
          onChange={(event) => {
            setFeedUrl(event.target.value)
            if (addFeedError) setAddFeedError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void handleAddFeed()
          }}
          placeholder="https://exemple.org/feed.xml"
          error={addFeedError ?? undefined}
        />
      </Modal>

      <Modal
        open={Boolean(editingFeed)}
        onOpenChange={(open) => {
          if (!open) setEditingFeed(null)
        }}
        title="Modifier la source"
        description={
          editingFeed ? formatRefreshInterval(editingFeed.refreshIntervalMinutes) : undefined
        }
        size="md"
        footer={
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setEditingFeed(null)}>
              Annuler
            </Button>
            <Button onClick={saveFeedEdit}>Enregistrer</Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Input
            label="Titre"
            value={editTitle}
            onChange={(event) => setEditTitle(event.target.value)}
            placeholder="Titre de la source"
          />
          <Input
            label="URL du flux"
            value={editUrl}
            onChange={(event) => setEditUrl(event.target.value)}
            placeholder="https://exemple.org/feed.xml"
          />
          <Input
            label="Catégorie"
            value={editCategory}
            onChange={(event) => setEditCategory(event.target.value)}
            placeholder="Turquie, International…"
          />
          <Select
            label="Actualisation"
            value={editRefreshInterval !== null ? String(editRefreshInterval) : REFRESH_OFF}
            onValueChange={(value) =>
              setEditRefreshInterval(value === REFRESH_OFF ? null : Number(value))
            }
            options={REFRESH_INTERVAL_OPTIONS}
          />
        </div>
      </Modal>

      {hasOpenedSettings ? (
        <Suspense fallback={null}>
          <SettingsModal open={showSettingsModal} onOpenChange={setShowSettingsModal} target={settingsTarget} />
        </Suspense>
      ) : null}

    </div>
  )
}

function EmptyState({ hasFeeds, hasFilters, hasItems, view, onOpenCatalog, onAddUrl, onReset }: {
  hasFeeds: boolean
  hasFilters: boolean
  hasItems: boolean
  view: SmartView
  onOpenCatalog: () => void
  onAddUrl: () => void
  onReset: () => void
}) {
  const title = !hasFeeds ? 'Ajoutez vos premières sources' : hasFilters ? 'Aucun article ne correspond'
    : view === 'saved' ? 'Aucun article sauvegardé' : view === 'unread' && hasItems ? 'Vous êtes à jour' : 'Aucun article disponible'
  const detail = !hasFeeds ? 'Choisissez des médias dans le catalogue ou ajoutez un flux RSS ou Atom.'
    : hasFilters ? 'Élargissez votre recherche ou effacez les filtres.'
      : view === 'saved' ? 'Utilisez le signet sur un article pour le retrouver ici.'
        : view === 'unread' && hasItems ? 'Les nouveaux articles apparaîtront ici au prochain rafraîchissement.'
          : 'Rafraîchissez vos sources pour charger leurs derniers articles.'
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--hover)]">
        <Inbox className="h-6 w-6 text-[var(--text-muted)]" aria-hidden="true" />
      </div>
      <p className="text-sm font-medium text-[var(--text-primary)]">
        {title}
      </p>
      <p className="mt-1 max-w-sm text-xs leading-5 text-[var(--text-secondary)]">
        {detail}
      </p>
      {!hasFeeds ? (
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button size="sm" variant="primary" onClick={onOpenCatalog}>Choisir des sources</Button>
          <Button size="sm" variant="secondary" onClick={onAddUrl}>Coller une URL</Button>
        </div>
      ) : hasFilters ? <Button className="mt-4" variant="secondary" onClick={onReset}>Effacer les filtres</Button> : null}
    </div>
  )
}

/** Onglets de la barre de navigation mobile, mêmes pictogrammes que le rail du bureau. */
const MOBILE_TABS = [
  { value: 'article', label: 'Articles', icon: ArticlesIcon },
  { value: 'trends', label: 'Tendances', icon: ConstellationIcon },
  { value: 'briefing', label: 'Briefing', icon: ScrollText },
  { value: 'sources', label: 'Sources', icon: Rss },
  { value: 'settings', label: 'Réglages', icon: Settings },
] as const

type MobileTab = (typeof MOBILE_TABS)[number]['value']

/**
 * Barre d'onglets basse, à hauteur de pouce ; re-taper « Articles » pendant
 * la lecture ramène à la liste.
 */
function MobileTabBar({
  value,
  onChange,
  unreadCount = 0,
  hasRisingTopics = false,
}: {
  value: RightPane
  onChange: (value: MobileTab) => void
  unreadCount?: number
  hasRisingTopics?: boolean
}) {
  return (
    <nav
      aria-label="Navigation principale"
      className="relative z-20 flex min-h-[var(--mobile-tabbar-height)] flex-shrink-0 items-stretch gap-0.5 border-t border-[var(--border)] bg-[color-mix(in_srgb,var(--bg-primary)_86%,transparent)] px-2 pt-1.5 pb-[calc(env(safe-area-inset-bottom)+0.375rem)] backdrop-blur-xl"
    >
      {MOBILE_TABS.map((tab) => {
        const active = (tab.value as string) === value
        const Icon = tab.icon
        return (
          <button
            key={tab.value}
            type="button"
            onClick={() => onChange(tab.value)}
            aria-current={active ? 'page' : undefined}
            data-mobile-sources={tab.value === 'sources' ? '' : undefined}
            aria-label={tab.value === 'article' && unreadCount > 0 ? `${tab.label}, ${unreadCount} non lus` : tab.label}
            className={cn(
              'relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-2xl px-0.5 py-1.5 font-medium transition-colors duration-200',
              active ? 'bg-[var(--accent-muted)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            )}
          >
            <span className="relative">
              <Icon className={cn('h-[22px] w-[22px] shrink-0', active && 'text-[var(--link)]')} />
              {tab.value === 'article' && unreadCount > 0 ? (
                <span aria-hidden="true" className="absolute -top-1.5 left-3.5 min-w-[18px] rounded-full bg-[var(--accent)] px-1 text-center font-mono text-[9px] leading-[16px] text-[var(--accent-foreground)] tabular-nums">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              ) : null}
              {tab.value === 'trends' && hasRisingTopics ? (
                <span className="absolute -top-0.5 -right-1 h-2 w-2 rounded-full bg-[var(--trend-hot)]" aria-hidden="true" />
              ) : null}
            </span>
            <span className="max-w-full truncate text-[10px]">{tab.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
