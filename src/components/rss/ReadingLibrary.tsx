import { useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { Alert, Button, Input, Modal } from '@/components/ui'
import { useRssStore } from '@/stores/rssStore'
import { generateId } from '@/lib/utils/id'
import { MAX_PACK_ARTICLES } from '@/types/rss'
import type { RssSavedSearch, RssSourceGroup } from '@/types/rss'

export type LibrarySection = 'searches' | 'groups' | 'packs'

interface ReadingLibraryProps {
  section: LibrarySection
  onClose: () => void
  currentSearch: Omit<RssSavedSearch, 'id' | 'name'>
  categories: string[]
  onSearch: (search: RssSavedSearch) => void
  onCategory: (category: string) => void
  onGroup: (id: string) => void
  onPack: (id: string) => void
}

const TITLES: Record<LibrarySection, string> = {
  searches: 'Recherches enregistrées',
  groups: 'Groupes de sources',
  packs: 'Packs hors connexion',
}

export function ReadingLibrary({ section, onClose, currentSearch, categories, onSearch, onCategory, onGroup, onPack }: ReadingLibraryProps) {
  const feeds = useRssStore((state) => state.feeds)
  const settings = useRssStore((state) => state.settings)
  const searches = settings.savedSearches ?? []
  const groups = settings.sourceGroups ?? []
  const packs = settings.readingPacks ?? []
  const [name, setName] = useState(section === 'searches' ? currentSearch.query.trim().slice(0, 80) : '')
  const [group, setGroup] = useState<RssSourceGroup | null>(null)
  const [sourceKind, setSourceKind] = useState<'saved' | 'selection'>(() =>
    useRssStore.getState().selectedItemIds.length > 0 ? 'selection' : 'saved'
  )
  const [images, setImages] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)

  function saveSearch() {
    const search = { ...currentSearch, id: generateId('search'), name: name.trim() }
    if (!search.name) return
    const state = useRssStore.getState()
    state.updateSettings({ savedSearches: [search, ...(state.settings.savedSearches ?? [])] })
    setName('')
  }

  function saveGroup() {
    if (!group || !group.name.trim() || !group.feedIds.length) return
    const state = useRssStore.getState()
    const next = { ...group, name: group.name.trim() }
    const existing = state.settings.sourceGroups ?? []
    state.updateSettings({
      sourceGroups: existing.some(({ id }) => id === group.id)
        ? existing.map((entry) => entry.id === group.id ? next : entry)
        : [next, ...existing],
    })
    setGroup(null)
  }

  async function createPack() {
    if (!name.trim() || busy) return
    const state = useRssStore.getState()
    const checked = new Set(state.selectedItemIds)
    const items = state.items.filter((item) => sourceKind === 'saved' ? item.savedAt : checked.has(item.id))
    if (!items.length || items.length > MAX_PACK_ARTICLES) {
      setMessage({ error: true, text: items.length
        ? `Sélectionnez au maximum ${MAX_PACK_ARTICLES} articles pour ce pack.`
        : 'Sauvegardez ou sélectionnez au moins un article.' })
      return
    }

    setBusy(true)
    setMessage(null)
    try {
      const { collectOfflineArticles } = await import('@/lib/rss/offlineReading')
      const articles = await collectOfflineArticles(items, state.feeds, images)
      const count = await useRssStore.getState().addReadingPack({ id: generateId('pack'), name: name.trim(), itemIds: [] }, articles)
      const full = [...articles.values()].filter((article) => article.fullText).length
      setMessage({ error: false, text: `${count} article(s) disponible(s), dont ${Math.min(full, count)} en texte fourni par le flux.` })
      setName('')
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : 'Le téléchargement a échoué.' })
    } finally {
      setBusy(false)
    }
  }

  const entries = section === 'searches' ? searches : section === 'groups' ? groups : packs
  const rowAction = 'grid min-h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-[var(--hover)]'

  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose() }} title={TITLES[section]} disableDismiss={busy}>
      <div className="space-y-4">
        {entries.length ? (
          <ul className="divide-y divide-[var(--border)]">
            {entries.map((entry) => (
              <li key={entry.id} className="flex items-center gap-1">
                <button type="button" disabled={busy} className="min-h-11 min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline" onClick={() => {
                  if (section === 'searches') onSearch(entry as RssSavedSearch)
                  else if (section === 'groups') onGroup(entry.id)
                  else onPack(entry.id)
                }}>
                  {entry.name}
                  {'itemIds' in entry ? <span className="ml-2 text-xs text-[var(--text-muted)]">{entry.itemIds.length} articles</span> : null}
                </button>
                {'feedIds' in entry ? (
                  <button type="button" className={rowAction} aria-label={`Modifier ${entry.name}`} onClick={() => setGroup(entry)}>
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                  </button>
                ) : null}
                <button type="button" className={rowAction} aria-label={`Supprimer ${entry.name}`} disabled={busy} onClick={() => {
                  const state = useRssStore.getState()
                  if (section === 'searches') state.updateSettings({ savedSearches: searches.filter(({ id }) => id !== entry.id) })
                  else if (section === 'groups') {
                    if (group?.id === entry.id) setGroup(null)
                    state.updateSettings({
                      sourceGroups: groups.filter(({ id }) => id !== entry.id),
                      savedSearches: searches.filter((search) => search.source?.kind !== 'group' || search.source.value !== entry.id),
                    })
                  } else state.removeReadingPack(entry.id)
                }}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-[var(--text-muted)]">Aucun élément enregistré.</p>}

        {section === 'searches' ? (
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); saveSearch() }}>
            <Input label="Nom de la recherche actuelle" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
            <Button type="submit" disabled={!name.trim()}>Enregistrer les filtres actuels</Button>
          </form>
        ) : section === 'groups' ? (
          <>
            {categories.length > 0 ? (
              <div className="flex flex-wrap gap-2" aria-label="Catégories de sources">
                {categories.map((category) => <Button key={category} variant="secondary" onClick={() => onCategory(category)}>{category}</Button>)}
              </div>
            ) : null}
            {group ? (
              <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); saveGroup() }}>
                <Input label="Nom du groupe" value={group.name} onChange={(event) => setGroup({ ...group, name: event.target.value })} maxLength={80} />
                <fieldset className="max-h-56 overflow-y-auto rounded-xl border border-[var(--border)] px-3">
                  <legend className="px-1 text-xs">Sources du groupe</legend>
                  {feeds.map((feed) => (
                    <label key={feed.id} className="flex min-h-11 items-center gap-2 text-sm">
                      <input type="checkbox" checked={group.feedIds.includes(feed.id)} onChange={(event) => setGroup({
                        ...group,
                        feedIds: event.target.checked ? [...group.feedIds, feed.id] : group.feedIds.filter((id) => id !== feed.id),
                      })} />
                      {feed.title}
                    </label>
                  ))}
                </fieldset>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={!group.name.trim() || !group.feedIds.length}>Enregistrer le groupe</Button>
                  <Button variant="ghost" onClick={() => setGroup(null)}>Annuler</Button>
                </div>
              </form>
            ) : <Button disabled={!feeds.length} onClick={() => setGroup({ id: generateId('group'), name: '', feedIds: [] })}>Nouveau groupe</Button>}
          </>
        ) : (
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void createPack() }}>
            <Input label="Nom du pack" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} disabled={busy} />
            <fieldset className="text-sm" disabled={busy}>
              <legend className="font-medium">Articles à inclure</legend>
              <label className="flex min-h-11 items-center gap-2"><input type="radio" name="pack-source" checked={sourceKind === 'saved'} onChange={() => setSourceKind('saved')} /> Articles sauvegardés</label>
              <label className="flex min-h-11 items-center gap-2"><input type="radio" name="pack-source" checked={sourceKind === 'selection'} onChange={() => setSourceKind('selection')} /> Sélection actuelle</label>
              <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={images} onChange={(event) => setImages(event.target.checked)} /> Télécharger les images disponibles</label>
            </fieldset>
            <p className="text-xs text-[var(--text-muted)]">Jusqu’à {MAX_PACK_ARTICLES} articles. Si le texte complet est absent du flux, le pack garde l’extrait disponible.</p>
            <Button type="submit" disabled={!name.trim()} isLoading={busy}>Télécharger le pack</Button>
          </form>
        )}
        {message ? <Alert type={message.error ? 'error' : 'success'}>{message.text}</Alert> : null}
      </div>
    </Modal>
  )
}
