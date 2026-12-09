import { FeedReadError } from './feedError'
import type { ParsedRssFeed } from '@/types/rss'
import { sanitizeRichHtml } from '@/lib/utils/sanitizeHtml'

export interface OfflineFeedSource {
  content: string
  fullText: boolean
  imageUrl?: string
}

type CaptureOfflineSource = (guid: string, link: string, source: OfflineFeedSource) => void
const CONTENT_NAMESPACE = 'http://purl.org/rss/1.0/modules/content/'
const MEDIA_NAMESPACE = 'http://search.yahoo.com/mrss/'

function textContent(element: Element | Document, selector: string): string {
  return element.querySelector(selector)?.textContent?.trim() ?? ''
}

function firstText(element: Element, selectors: string[]): string {
  for (const selector of selectors) {
    const value = textContent(element, selector)
    if (value) return value
  }
  return ''
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function htmlToText(value: string): string {
  if (!value) return ''
  const sanitized = sanitizeRichHtml(value)
  const doc = new DOMParser().parseFromString(`<div>${sanitized}</div>`, 'text/html')
  return collapseWhitespace(doc.body.textContent ?? '')
}

function parseDate(value: string): number | null {
  if (!value) return null
  const timestamp = Date.parse(value)
  return Number.isNaN(timestamp) ? null : timestamp
}

function stableHash(value: string): string {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)
  }
  return (hash >>> 0).toString(16)
}

function resolveHttpUrl(value: string | undefined, base: string): string {
  if (!value?.trim()) return ''
  try {
    const url = new URL(value.trim(), base)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}

function resolveXmlUrl(value: string | undefined, element: Element, feedUrl: string): string {
  const bases: string[] = []
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    const base = ancestor.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'base')
    if (base) bases.unshift(base)
  }
  const base = bases.reduce((current, next) => resolveHttpUrl(next, current) || current, feedUrl)
  return resolveHttpUrl(value, base)
}

function getAtomLink(entry: Element, feedUrl: string): string {
  const alternate = Array.from(entry.children).find((link) => {
    const rel = link.getAttribute('rel')
    return link.localName === 'link' && (!rel || rel === 'alternate')
  })
  return alternate ? resolveXmlUrl(alternate.getAttribute('href') ?? alternate.textContent ?? '', alternate, feedUrl) : ''
}

function getRssLink(item: Element, feedUrl: string): string {
  const children = Array.from(item.children)
  const link = children.find((child) => child.localName === 'link')
  if (link?.textContent?.trim()) return resolveXmlUrl(link.textContent, link, feedUrl)
  const guid = children.find((child) => child.localName === 'guid')
  return guid && guid.getAttribute('isPermaLink') !== 'false' && /^https?:\/\//i.test(guid.textContent?.trim() ?? '')
    ? resolveXmlUrl(guid.textContent ?? '', guid, feedUrl) : ''
}

function fallbackGuid(feedUrl: string, link: string, title: string, publishedAt: number | null): string {
  return `fallback-${stableHash([feedUrl, link, title, publishedAt ?? ''].join('|'))}`
}

/**
 * Un article sans date de publication lisible n'est pas affichable : il serait
 * daté de sa collecte, donc présenté comme paraissant à l'instant, et pèserait
 * d'autant sur les tendances. Le cache ne retient que les articles datés.
 */
export function isDatedRssItem<T extends { publishedAt: number | null }>(item: T): boolean {
  return typeof item.publishedAt === 'number' && Number.isFinite(item.publishedAt)
}

function parseRssChannel(doc: Document, feedUrl: string, capture?: CaptureOfflineSource): ParsedRssFeed {
  const channel = doc.querySelector('channel')
  if (!channel) {
    throw new FeedReadError('unsupported', 'Flux RSS invalide : canal manquant.')
  }

  // RSS 1.0/RDF places <item> elements next to <channel>, whereas RSS 2.0
  // nests them inside it. Query the document so both layouts are ingested.
  const items = Array.from(doc.querySelectorAll('item')).map((item) => {
    const title = firstText(item, ['title']) || 'Sans titre'
    const link = getRssLink(item, feedUrl)
    // Un article sans date lisible est écarté à l'entrée du cache : mieux vaut
    // lire tous les champs de date en usage avant de le condamner.
    const publishedAt = parseDate(
      firstText(item, [
        'pubDate',
        'dc\\:date',
        'dcterms\\:created',
        'date',
        'published',
        'updated',
        'a10\\:updated',
      ])
    )
    const body = item.getElementsByTagNameNS(CONTENT_NAMESPACE, 'encoded')[0]?.textContent?.trim() ?? ''
    const rawSummary = firstText(item, ['description', 'summary']) || body
    const summary = htmlToText(rawSummary)
    const guid = firstText(item, ['guid']) || fallbackGuid(feedUrl, link, title, publishedAt)
    if (capture) {
      const image = [
        ...item.querySelectorAll('enclosure'),
        ...item.getElementsByTagNameNS(MEDIA_NAMESPACE, 'content'),
        ...item.getElementsByTagNameNS(MEDIA_NAMESPACE, 'thumbnail'),
      ]
        .find((element) => element.localName === 'thumbnail' || element.getAttribute('medium') === 'image' ||
          element.getAttribute('type')?.startsWith('image/'))
      capture(guid, link, {
        content: body || rawSummary,
        fullText: Boolean(body),
        imageUrl: image ? resolveXmlUrl(image.getAttribute('url') ?? '', image, feedUrl) || undefined : undefined,
      })
    }

    return {
      guid,
      title: htmlToText(title) || title,
      link,
      author: firstText(item, ['author', 'dc\\:creator']) || undefined,
      publishedAt,
      summary,
      contentSnippet: summary.slice(0, 500),
      categories: Array.from(item.querySelectorAll('category, dc\\:subject'))
        .map((category) => collapseWhitespace(category.textContent ?? ''))
        .filter(Boolean),
    }
  })

  return {
    title: textContent(channel, 'title') || new URL(feedUrl).hostname,
    siteUrl: getRssLink(channel, feedUrl) || undefined,
    description: htmlToText(textContent(channel, 'description')) || undefined,
    items,
  }
}

function parseAtomFeed(doc: Document, feedUrl: string, capture?: CaptureOfflineSource): ParsedRssFeed {
  const feed = doc.querySelector('feed')
  if (!feed) {
    throw new FeedReadError('unsupported', 'Flux Atom invalide : racine manquante.')
  }

  const items = Array.from(feed.querySelectorAll('entry')).map((entry) => {
    const title = firstText(entry, ['title']) || 'Sans titre'
    const link = getAtomLink(entry, feedUrl)
    const publishedAt = parseDate(firstText(entry, ['published', 'updated']))
    const rawSummary = firstText(entry, ['summary', 'content'])
    const summary = htmlToText(rawSummary)
    const guid = firstText(entry, ['id']) || fallbackGuid(feedUrl, link, title, publishedAt)
    if (capture) {
      const content = entry.querySelector('content')
      const body = content?.getAttribute('type') === 'xhtml' ? content.innerHTML : content?.textContent?.trim() ?? ''
      const image = Array.from(entry.querySelectorAll('link[rel="enclosure"]'))
        .find((element) => element.getAttribute('type')?.startsWith('image/'))
      capture(guid, link, {
        content: body || rawSummary,
        fullText: Boolean(body),
        imageUrl: image ? resolveXmlUrl(image.getAttribute('href') ?? '', image, feedUrl) || undefined : undefined,
      })
    }

    return {
      guid,
      title: htmlToText(title) || title,
      link,
      author: firstText(entry, ['author name', 'author']) || undefined,
      publishedAt,
      summary,
      contentSnippet: summary.slice(0, 500),
      categories: Array.from(entry.querySelectorAll('category'))
        .map((category) => category.getAttribute('term') || collapseWhitespace(category.textContent ?? ''))
        .filter(Boolean),
    }
  })

  return {
    title: textContent(feed, 'title') || new URL(feedUrl).hostname,
    siteUrl: getAtomLink(feed, feedUrl) || undefined,
    description: htmlToText(textContent(feed, 'subtitle')) || undefined,
    items,
  }
}

function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function jsonText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseJsonFeed(body: string, feedUrl: string, capture?: CaptureOfflineSource): ParsedRssFeed {
  let feed: Record<string, unknown>
  try {
    feed = jsonObject(JSON.parse(body))
  } catch {
    throw new FeedReadError('unsupported', 'Flux JSON illisible.')
  }
  if (!/^https:\/\/jsonfeed\.org\/version\/1(?:\.1)?\/?$/.test(jsonText(feed.version)) || !Array.isArray(feed.items)) {
    throw new FeedReadError('unsupported', 'Format JSON Feed non reconnu.')
  }
  const items = feed.items.flatMap((input) => {
    const item = jsonObject(input)
    const guid = jsonText(item.id)
    if (!guid) return []
    const link = resolveHttpUrl(jsonText(item.url) || jsonText(item.external_url), feedUrl)
    const contentHtml = jsonText(item.content_html)
    const contentText = jsonText(item.content_text)
    const excerpt = jsonText(item.summary)
    const summary = excerpt || contentText || htmlToText(contentHtml)
    const author = Array.isArray(item.authors) ? jsonObject(item.authors[0]) : jsonObject(item.author)
    capture?.(guid, link, {
      content: contentHtml || (contentText || excerpt).replace(/[&<>]/g, (char) => (
        char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'
      )),
      fullText: Boolean(contentHtml || contentText),
      imageUrl: resolveHttpUrl(jsonText(item.image) || jsonText(item.banner_image), feedUrl) || undefined,
    })
    return [{
      guid, link, summary,
      title: jsonText(item.title) || 'Sans titre',
      author: jsonText(author.name) || undefined,
      publishedAt: parseDate(jsonText(item.date_published) || jsonText(item.date_modified)),
      contentSnippet: summary.slice(0, 500),
      categories: Array.isArray(item.tags) ? item.tags.map(jsonText).filter(Boolean) : [],
    }]
  })
  return {
    title: jsonText(feed.title) || new URL(feedUrl).hostname,
    siteUrl: resolveHttpUrl(jsonText(feed.home_page_url), feedUrl) || undefined,
    description: jsonText(feed.description) || undefined,
    items,
  }
}

export function parseRssFeed(xml: string, feedUrl: string, capture?: CaptureOfflineSource): ParsedRssFeed {
  if (/^[{\[]/.test(xml.trimStart())) return parseJsonFeed(xml, feedUrl, capture)
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const parserError = doc.querySelector('parsererror')
  if (parserError) {
    throw new FeedReadError('unsupported', 'Flux XML invalide ou illisible.')
  }

  const rootName = doc.documentElement.nodeName.toLowerCase()
  if (rootName === 'rss' || doc.querySelector('channel')) {
    return parseRssChannel(doc, feedUrl, capture)
  }
  if (rootName === 'feed') {
    return parseAtomFeed(doc, feedUrl, capture)
  }

  throw new FeedReadError('unsupported', 'Format de flux non pris en charge. Utilisez RSS, Atom ou JSON Feed.')
}
