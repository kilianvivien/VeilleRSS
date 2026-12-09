import { describe, expect, it, vi } from 'vitest'
import type { Settings } from '@/types/settings'
import type { RssFeed, RssItem } from '@/types/rss'
import type { TrendReport, TrendTerm } from './trendAnalysis'

const providerMocks = vi.hoisted(() => ({ generateWithProvider: vi.fn() }))
vi.mock('@/lib/ai/pdfGeneration/providerRouter', () => providerMocks)

import { generateTrendBriefing } from './trendBriefingService'

const NOW = 1_760_000_000_000

const trend: TrendTerm = {
  key: 'ankara', label: 'Ankara', count: 4, previousCount: 1, delta: 3, changeRatio: 3,
  isNew: false, sourceCount: 1, feedIds: ['feed-1'], itemIds: ['item-1'], unreadCount: 1,
  buckets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3], isPhrase: false,
}

const report: TrendReport = {
  generatedAt: NOW, windowHours: 24, bucketCount: 12, bucketHours: 2, itemCount: 1,
  previousItemCount: 0, sourceCount: 1, volumeBuckets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  terms: [trend], watched: [],
}

const feed = {
  id: 'feed-1', title: 'Source', url: 'https://example.com/rss', enabled: true,
  refreshIntervalMinutes: 30, lastFetchedAt: NOW, lastSuccessAt: NOW, lastError: null,
  consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW,
} satisfies RssFeed

const item = {
  id: 'item-1', feedId: feed.id, guid: 'item-1', title: 'Ankara gündemi',
  link: 'https://example.com/article', publishedAt: NOW - 3_600_000,
  summary: 'Başsavcılık tarafından yürütülen soruşturmada şüpheliler tutuklanarak cezaevine gönderildi.',
  contentSnippet: '', categories: ['Ankara'], readAt: null, savedAt: null,
  importedReviewIds: [], importedAt: null, fetchedAt: NOW,
} satisfies RssItem
const opening = 'Le sujet remonte par rapport à la période précédente.'
const withCitations = (text: string, references = ['A1']) => JSON.stringify({
  lines: [{ text: opening, references: [] }, { text, references }],
})

describe('generateTrendBriefing language fallback', () => {
  it('automatically translates a Turkish model response into French', async () => {
    providerMocks.generateWithProvider
      .mockReset()
      .mockResolvedValueOnce(withCitations(item.summary))
      .mockResolvedValueOnce(JSON.stringify({ lines: [
        opening,
        'Le parquet a placé les suspects en détention dans le cadre de son enquête.',
      ] }))

    const result = await generateTrendBriefing({
      report, items: [item], feeds: [feed], provider: 'gemini', settings: {} as Settings, now: NOW,
    })

    expect(providerMocks.generateWithProvider).toHaveBeenCalledTimes(2)
    expect(result.lines[1]).toMatch(/^Le parquet/)
    expect(result.citations).toEqual({ byLine: [[], ['A1']], sources: {
      A1: { title: item.title, source: feed.title, url: item.link },
    } })
    const firstPrompt = providerMocks.generateWithProvider.mock.calls[0][1] as string
    const firstPayload = JSON.parse(providerMocks.generateWithProvider.mock.calls[0][2] as string)
    expect(firstPrompt).toContain("l'évolution des principaux sujets")
    expect(firstPrompt).toContain('FRANÇAIS DE FRANCE UNIQUEMENT')
    expect(firstPayload.evolutionSujets[0]).toMatchObject({
      sujet: 'Ankara', mentionsActuelles: 4, mentionsPrecedentes: 1, variationAbsolue: 3,
    })
    expect(firstPayload).not.toHaveProperty('volumePrecedent')
    expect(firstPayload.articlesSelectionnes[0]).toMatchObject({ reference: 'A1' })
    expect(firstPayload.articlesSelectionnes[0]).not.toHaveProperty('url')
  })

  it('does not reject a French translation that preserves Turkish proper names', async () => {
    providerMocks.generateWithProvider
      .mockReset()
      .mockResolvedValueOnce(withCitations(item.summary))
      .mockResolvedValueOnce(JSON.stringify({ lines: [
        opening,
        'Le parquet d’Ankara a placé Alparslan Kuytul en détention après une enquête à laquelle Özgür Özel a réagi. Fenerbahçe suit également l’affaire en Türkiye.',
      ] }))

    const result = await generateTrendBriefing({
      report, items: [item], feeds: [feed], provider: 'gemini', settings: {} as Settings, now: NOW,
    })

    expect(providerMocks.generateWithProvider).toHaveBeenCalledTimes(2)
    expect(result.lines[1]).toContain('Le parquet d’Ankara')
  })

  it('returns the best valid briefing instead of failing after two unsuccessful rewrites', async () => {
    providerMocks.generateWithProvider.mockReset().mockResolvedValueOnce(withCitations(item.summary))
      .mockResolvedValue(JSON.stringify({ lines: [item.summary] }))

    const result = await generateTrendBriefing({
      report, items: [item], feeds: [feed], provider: 'gemini', settings: {} as Settings, now: NOW,
    })

    expect(providerMocks.generateWithProvider).toHaveBeenCalledTimes(3)
    expect(result.lines).toEqual([opening, item.summary])
  })

  it('rejects a briefing whose claimed evidence was never supplied to the model', async () => {
    providerMocks.generateWithProvider.mockReset().mockResolvedValueOnce(withCitations('Un fait non établi.', ['A999']))
    await expect(generateTrendBriefing({
      report, items: [item], feeds: [feed], provider: 'gemini', settings: {} as Settings, now: NOW,
    })).rejects.toThrow('références valides')
  })
})
