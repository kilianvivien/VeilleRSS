import type { RssItem } from '@/types/rss'
import { foldForMatching } from './textAnalysis'

const cache = new WeakMap<string[], { title: string; summary: string; snippet: string; author?: string; source?: string; text: string }>()

export function searchableArticleText(item: RssItem, source?: string): string {
  const cached = cache.get(item.categories)
  if (cached && cached.title === item.title && cached.summary === item.summary &&
    cached.snippet === item.contentSnippet && cached.author === item.author && cached.source === source) return cached.text

  const text = foldForMatching([item.title, item.summary, item.contentSnippet, item.author, source].filter(Boolean).join(' '))
  cache.set(item.categories, { title: item.title, summary: item.summary, snippet: item.contentSnippet, author: item.author, source, text })
  return text
}
