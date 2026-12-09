import { matchesKeyword } from './textAnalysis'
import type { RssFeed, RssItem, RssKeywordAlert, RssWatchedKeyword } from '@/types/rss'

export const KEYWORD_ALERT_LIMIT = 200

export function matchedKeywords(item: RssItem, keywords: RssWatchedKeyword[]): string[] {
  const text = [item.title, item.summary || item.contentSnippet, ...item.categories].join(' ')
  return keywords.filter(({ term, createdAt }) => item.fetchedAt >= createdAt && matchesKeyword(text, term))
    .map(({ term }) => term)
}

export function collectKeywordAlerts(
  existing: RssKeywordAlert[], fresh: RssItem[], feed: RssFeed, keywords: RssWatchedKeyword[]
): RssKeywordAlert[] {
  if (!keywords.length || !fresh.length) return existing
  const known = new Set(existing.map(({ id }) => id))
  const added = fresh.flatMap((item) => {
    const id = JSON.stringify([feed.id, item.guid])
    if (known.has(id)) return []
    const terms = matchedKeywords(item, keywords)
    if (!terms.length) return []
    known.add(id)
    return [{
      id, itemId: item.id, title: item.title, source: feed.title, url: item.link,
      terms, detectedAt: item.fetchedAt, seenAt: null,
    }]
  })
  return added.length ? [...added, ...existing].slice(0, KEYWORD_ALERT_LIMIT) : existing
}
