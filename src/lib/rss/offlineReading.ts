import DOMPurify from 'dompurify'
import type { RssFeed, RssItem, RssOfflineArticle } from '@/types/rss'
import { fetchRssFeedDocument } from './rssFetchService'
import { parseRssFeed, type OfflineFeedSource } from './rssParser'
import { createFeedRefreshQueue } from './refreshQueue'
import { validateRssFeedUrl } from './rssUrlValidation'
import { generateId } from '@/lib/utils/id'
import { isOnline } from '@/lib/hooks/useOnlineStatus'

const MAX_TEXT_LENGTH = 60_000
const MAX_IMAGE_BYTES = 192 * 1024
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
const queueDownload = createFeedRefreshQueue()

export function offlineText(content: string): { paragraphs: string[]; image?: { src: string; alt: string } } {
  const fragment = DOMPurify.sanitize(content.slice(0, MAX_TEXT_LENGTH), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p', 'div', 'br', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'img'],
    ALLOWED_ATTR: ['src', 'alt'],
  })
  if (!fragment) return { paragraphs: [] }
  const image = fragment.querySelector('img[src]')
  for (const element of fragment.querySelectorAll('p, div, br, li, h1, h2, h3, h4, blockquote')) {
    element.after('\n\n')
  }
  const paragraphs = (fragment.textContent ?? '').split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim()).filter(Boolean)
  return {
    paragraphs,
    image: image ? { src: image.getAttribute('src') ?? '', alt: image.getAttribute('alt') ?? '' } : undefined,
  }
}

async function downloadImage(src: string, base: string, alt: string): Promise<RssOfflineArticle['image']> {
  try {
    const url = new URL(src, base)
    if (url.protocol !== 'https:' || !validateRssFeedUrl(url.href).ok) return undefined
    const response = await fetch(url, {
      signal: AbortSignal.timeout(8000), credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    })
    const type = response.headers.get('content-type')?.split(';')[0] ?? ''
    const reader = response.body?.getReader()
    if (!reader) return undefined
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let bytes = 0
    try {
      if (!response.ok || !IMAGE_TYPES.has(type)) return undefined
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > MAX_IMAGE_BYTES) return undefined
        chunks.push(new Uint8Array(value))
      }
    } finally {
      void reader.cancel().catch(() => undefined)
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const file = new FileReader()
      file.onload = () => resolve(String(file.result))
      file.onerror = () => reject(file.error)
      file.readAsDataURL(new Blob(chunks, { type }))
    })
    return { dataUrl, alt: alt.slice(0, 250) }
  } catch {
    return undefined
  }
}

export async function collectOfflineArticles(items: RssItem[], feeds: RssFeed[], includeImages: boolean) {
  const byFeed = new Map<string, RssItem[]>()
  for (const item of items) {
    const bucket = byFeed.get(item.feedId) ?? []
    bucket.push(item)
    byFeed.set(item.feedId, bucket)
  }
  const articles = new Map<string, RssOfflineArticle>()
  const feedsById = new Map(feeds.map((feed) => [feed.id, feed]))

  await Promise.all([...byFeed].map(([feedId, entries]) => {
    const feed = feedsById.get(feedId)
    return queueDownload(generateId('offline'), feed ? new URL(feed.url).hostname : '', async () => {
      const byGuid = new Map<string, OfflineFeedSource>()
      const byLink = new Map<string, OfflineFeedSource>()
      if (feed && isOnline() && entries.some((item) => !item.offlineArticle?.fullText || (includeImages && !item.offlineArticle.image))) {
        try {
          const document = await fetchRssFeedDocument(feed.url)
          parseRssFeed(document.body, document.url, (guid, link, content) => {
            byGuid.set(guid, content)
            if (link) byLink.set(link, content)
          })
        } catch {
          // Si l'article est sorti du flux ou si le flux échoue, l'extrait local reste disponible.
        }
      }
      for (const item of entries) {
        const source = byGuid.get(item.guid) ?? byLink.get(item.link)
        const content = source?.content ? offlineText(source.content) : null
        const existing = item.offlineArticle
        const fullText = Boolean(existing?.fullText || (source?.fullText && content?.paragraphs.length))
        const paragraphs = existing?.fullText ? existing.paragraphs : content?.paragraphs.length
          ? content.paragraphs : [item.summary || item.contentSnippet].filter(Boolean)
        const src = content?.image?.src || source?.imageUrl
        const image = existing?.image ?? (includeImages && src && feed
          ? await downloadImage(src, item.link || feed.url, content?.image?.alt ?? '')
          : undefined)
        articles.set(item.id, { paragraphs, fullText, image })
      }
    })
  }))
  return articles
}
