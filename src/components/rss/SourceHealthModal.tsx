import { useState } from 'react'
import { Button, Modal } from '@/components/ui'
import { HEALTH_STYLES } from './FeedRail'
import type { RssFeed } from '@/types/rss'
import type { RssFeedHealth } from '@/stores/rssStore'
import { cn } from '@/lib/utils/cn'

interface Props {
  feeds: RssFeed[]
  health: Map<string, RssFeedHealth>
  refreshing: Set<string>
  online: boolean
  onClose: () => void
  onRetry: (id: string) => Promise<void>
  onEdit: (feed: RssFeed) => void
}

const formatDate = new Intl.DateTimeFormat('fr', { dateStyle: 'medium', timeStyle: 'short' })

export function SourceHealthModal({ feeds, health, refreshing, online, onClose, onRetry, onEdit }: Props) {
  const [showAll, setShowAll] = useState(false)
  const attention = feeds.filter((feed) => !['ok', 'disabled'].includes(health.get(feed.id) ?? 'never'))
  const visible = showAll ? feeds : attention
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose() }} title="État des sources">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-[var(--text-secondary)]">
            {attention.length} à vérifier sur {feeds.length}
          </p>
          <Button size="sm" variant="ghost" aria-pressed={showAll} onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Afficher les sources à vérifier' : 'Afficher toutes les sources'}
          </Button>
        </div>
        {!visible.length ? <p className="text-sm">{feeds.length ? 'Aucune source à vérifier.' : 'Aucune source ajoutée.'}</p> : null}
        <ul className="divide-y divide-[var(--border)]">
          {visible.map((feed) => {
            const status = health.get(feed.id) ?? 'never'
            const style = HEALTH_STYLES[status]
            const busy = refreshing.has(feed.id)
            return (
              <li key={feed.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">{feed.title}</p>
                  <p className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                    <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', style.className)} />
                    {busy ? 'Actualisation en cours' : style.label}
                  </p>
                  {feed.lastError && !busy ? <p className="break-words text-xs text-[var(--text-secondary)]">{feed.lastError}</p> : null}
                  {feed.lastSuccessAt ? (
                    <p className="text-xs text-[var(--text-secondary)]">Dernier succès · {formatDate.format(feed.lastSuccessAt)}</p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" disabled={busy || !online || status === 'disabled'} onClick={() => void onRetry(feed.id).catch(() => undefined)}>
                    Réessayer
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onEdit(feed)}>Modifier</Button>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </Modal>
  )
}
