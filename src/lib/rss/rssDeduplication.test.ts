import { describe, expect, it } from 'vitest'
import type { RssItem } from '@/types/rss'
import { mergeRssItems } from './rssDeduplication'

const stored: RssItem = {
  id: 'existing', feedId: 'feed', guid: 'guid', link: 'https://example.com/article',
  title: 'Title', summary: 'Summary', contentSnippet: 'Summary', categories: ['News'],
  publishedAt: 123, fetchedAt: 125, readAt: 126, savedAt: null, importedAt: null, importedReviewIds: [],
  translation: { title: 'Titre', summary: 'Résumé', targetLanguage: 'fr', translatedAt: 126 },
  offlineArticle: { paragraphs: ['Body'], fullText: true },
}

describe('merging refreshed RSS articles', () => {
  it('keeps the existing record and translation when the feed has the same article', () => {
    const incoming = { ...stored, id: 'incoming', categories: ['News'], fetchedAt: 130, translation: undefined }
    expect(mergeRssItems([stored], [incoming])[0]).toBe(stored)
  })

  it('invalidates an outdated translation and retains the offline snapshot', () => {
    const incoming = { ...stored, id: 'incoming', guid: 'new-guid', title: 'Updated title' }
    const result = mergeRssItems([stored], [incoming])
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ id: stored.id, guid: 'new-guid', translation: null, readAt: stored.readAt })
    expect(result[0].offlineArticle).toBe(stored.offlineArticle)
  })
})
