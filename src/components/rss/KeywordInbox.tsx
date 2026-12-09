import { lazy, Suspense } from 'react'
import { Button, Modal } from '@/components/ui'
import type { RssFeed, RssKeywordAlert, RssWatchedKeyword } from '@/types/rss'
import { cn } from '@/lib/utils/cn'

const KeywordPushControls = lazy(() => import('./KeywordPushControls').then(({ KeywordPushControls }) => ({ default: KeywordPushControls })))
const formatDate = new Intl.DateTimeFormat('fr', { dateStyle: 'medium', timeStyle: 'short' })

interface Props {
  alerts: RssKeywordAlert[]
  feeds: RssFeed[]
  keywords: RssWatchedKeyword[]
  refreshing: boolean
  online: boolean
  onClose: () => void
  onOpen: (alert: RssKeywordAlert) => void
  onMarkSeen: (id?: string) => void
  onRefresh: () => void
}

export function KeywordInbox({ alerts, feeds, keywords, refreshing, online, onClose, onOpen, onMarkSeen, onRefresh }: Props) {
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose() }} title="Alertes de veille">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!online || refreshing || !feeds.some(({ enabled }) => enabled)}
            onClick={onRefresh}>{refreshing ? 'Actualisation…' : 'Actualiser les sources'}</Button>
          <Button size="sm" variant="ghost" disabled={!alerts.some(({ seenAt }) => !seenAt)}
            onClick={() => onMarkSeen()}>Tout marquer comme vu</Button>
        </div>
        {alerts.length ? (
          <ul className="divide-y divide-[var(--border)]">
            {alerts.map((alert) => (
              <li key={alert.id} className="flex items-start gap-1">
                <button type="button" onClick={() => onOpen(alert)}
                  className={cn('min-w-0 flex-1 rounded-lg px-2 py-2.5 text-left hover:bg-[var(--hover)]',
                    !alert.seenAt && 'font-medium')}>
                  <span className="block break-words text-sm">{alert.title}</span>
                  <span className="block text-xs text-[var(--text-secondary)]">
                    {alert.source} · {alert.terms.join(', ')} · {formatDate.format(alert.detectedAt)}
                  </span>
                </button>
                {!alert.seenAt ? <Button size="sm" variant="ghost" onClick={() => onMarkSeen(alert.id)}>Marquer comme vu</Button> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">
            {keywords.length ? 'Aucun nouvel article ne correspond encore aux mots-clés suivis.' : 'Suivez un mot-clé dans Tendances pour recevoir les nouvelles correspondances ici.'}
          </p>
        )}
        {online ? <Suspense fallback={null}><KeywordPushControls feeds={feeds} keywords={keywords} /></Suspense> : null}
      </div>
    </Modal>
  )
}
