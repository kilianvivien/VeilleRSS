import type { RssItem } from '@/types/rss'

export const RSS_ITEMS_PER_FEED_LIMIT = 200

function itemKey(item: Pick<RssItem, 'feedId' | 'guid' | 'link'>): string {
  return `${item.feedId}|${item.guid || item.link}`
}

export function mergeRssItems(
  existingItems: RssItem[],
  incomingItems: RssItem[],
  itemsPerFeedLimit = RSS_ITEMS_PER_FEED_LIMIT
): RssItem[] {
  if (!incomingItems.length) return capRssItemsPerFeed(existingItems, itemsPerFeedLimit)
  const merged = [...existingItems]
  const byGuid = new Map<string, number>()
  const byLink = new Map<string, number>()
  function indexItem(item: RssItem, index: number) {
    const guid = JSON.stringify([item.feedId, item.guid])
    const link = JSON.stringify([item.feedId, item.link])
    byGuid.set(guid, Math.min(index, byGuid.get(guid) ?? Infinity))
    if (item.link) byLink.set(link, Math.min(index, byLink.get(link) ?? Infinity))
  }
  merged.forEach(indexItem)

  for (const incoming of incomingItems) {
    const guid = JSON.stringify([incoming.feedId, incoming.guid])
    const link = JSON.stringify([incoming.feedId, incoming.link])
    const index = Math.min(byGuid.get(guid) ?? Infinity, incoming.link ? byLink.get(link) ?? Infinity : Infinity)
    if (Number.isFinite(index)) {
      const previous = merged[index]
      const sameText = previous.title === incoming.title && previous.summary === incoming.summary &&
        previous.contentSnippet === incoming.contentSnippet
      if (sameText && previous.guid === incoming.guid && previous.link === incoming.link &&
          previous.author === incoming.author && previous.publishedAt === incoming.publishedAt &&
          previous.categories.length === incoming.categories.length &&
          previous.categories.every((category, position) => category === incoming.categories[position])) continue

      merged[index] = {
        ...previous,
        guid: incoming.guid,
        link: incoming.link,
        title: incoming.title,
        author: incoming.author,
        publishedAt: incoming.publishedAt,
        summary: incoming.summary,
        contentSnippet: incoming.contentSnippet,
        categories: incoming.categories,
        translation: sameText ? previous.translation : null,
      }
      if (previous.guid !== incoming.guid || previous.link !== incoming.link) {
        byGuid.clear()
        byLink.clear()
        merged.forEach(indexItem)
      }
    } else {
      indexItem(incoming, merged.length)
      merged.push(incoming)
    }
  }

  return capRssItemsPerFeed(merged, itemsPerFeedLimit)
}

export function capRssItemsPerFeed(items: RssItem[], itemsPerFeedLimit = RSS_ITEMS_PER_FEED_LIMIT): RssItem[] {
  const byFeed = new Map<string, RssItem[]>()
  for (const item of items) {
    const bucket = byFeed.get(item.feedId)
    if (bucket) bucket.push(item)
    else byFeed.set(item.feedId, [item])
  }

  return Array.from(byFeed.values()).flatMap((feedItems) => {
    const retained = feedItems.filter((item) => item.savedAt || item.importedAt || item.importedReviewIds.length > 0 || item.offlineArticle)
    const retainedKeys = new Set(retained.map(itemKey))
    const capped = feedItems
      .filter((item) => !retainedKeys.has(itemKey(item)))
      .sort((a, b) => (b.publishedAt ?? b.fetchedAt) - (a.publishedAt ?? a.fetchedAt))
      .slice(0, itemsPerFeedLimit)

    return [...retained, ...capped]
  })
}
