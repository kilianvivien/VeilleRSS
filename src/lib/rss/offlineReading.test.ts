import { describe, expect, it } from 'vitest'
import { parseRssFeed, type OfflineFeedSource } from './rssParser'
import { offlineText } from './offlineReading'

describe('content supplied by a feed for offline reading', () => {
  it('finds RSS content by its namespace and keeps paragraph boundaries and image metadata', () => {
    const sources: OfflineFeedSource[] = []
    const feed = parseRssFeed(`
      <rss version="2.0" xmlns:body="http://purl.org/rss/1.0/modules/content/">
        <channel>
          <title>Example</title>
          <item>
            <guid>one</guid>
            <description>Résumé</description>
            <body:encoded><![CDATA[<p>First paragraph.</p><p>Second paragraph.</p>
              <img src="https://example.com/image.jpg" alt="Photo">]]></body:encoded>
          </item>
        </channel>
      </rss>
    `, 'https://example.com/feed', (_guid, _link, source) => sources.push(source))

    expect(feed.items[0].summary).toBe('Résumé')
    expect(sources[0].fullText).toBe(true)
    expect(offlineText(sources[0].content)).toEqual({
      paragraphs: ['First paragraph.', 'Second paragraph.'],
      image: { src: 'https://example.com/image.jpg', alt: 'Photo' },
    })
  })

  it('keeps formatted excerpts when an RSS item has no full content', () => {
    let source: OfflineFeedSource | undefined
    parseRssFeed(`
      <rss><channel><title>Example</title><item>
        <description><![CDATA[<p>Excerpt</p><p>Details</p>]]></description>
      </item></channel></rss>
    `, 'https://example.com/feed', (_guid, _link, entry) => { source = entry })
    expect(source?.fullText).toBe(false)
    expect(offlineText(source?.content ?? '').paragraphs).toEqual(['Excerpt', 'Details'])
  })
})
