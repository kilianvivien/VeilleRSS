import { useEffect, useMemo, useRef, useState } from 'react'
import { computeTrends, type ComputeTrendsOptions, type TrendReport } from '@/lib/rss/trendAnalysis'

function workerInput(request: ComputeTrendsOptions): ComputeTrendsOptions {
  const now = request.now ?? Date.now()
  const oldest = now - Math.max(1, request.windowHours) * 2 * 3_600_000
  const feeds = request.feedIds ? new Set(request.feedIds) : null
  const items = request.items.flatMap((item) => {
    const time = item.publishedAt ?? item.fetchedAt
    if (time < oldest || time > now || (feeds && !feeds.has(item.feedId))) return []
    const { id, feedId, title, categories, summary, contentSnippet, publishedAt, fetchedAt, readAt } = item
    return [{ id, feedId, title, categories, summary, contentSnippet, publishedAt, fetchedAt, readAt }]
  })
  return { ...request, now, items }
}

export function useTrendReport(request: ComputeTrendsOptions | null, emptyWindowHours: number) {
  const [unavailable, setUnavailable] = useState(typeof Worker === 'undefined')
  const [result, setResult] = useState<{ request: ComputeTrendsOptions; report: TrendReport }>()
  const queue = useRef<{ send: (next: ComputeTrendsOptions | null) => void }>(null)
  const enabled = request !== null && !unavailable

  useEffect(() => {
    if (!enabled) return
    let worker: Worker
    try {
      worker = new Worker(new URL('../rss/trend.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      setUnavailable(true)
      return
    }

    let active: ComputeTrendsOptions | null = null
    let pending: ComputeTrendsOptions | null = null
    const next = () => {
      if (active || !pending) return
      active = pending
      pending = null
      try {
        worker.postMessage(workerInput(active))
      } catch {
        setUnavailable(true)
      }
    }
    queue.current = {
      send(input) {
        pending = input
        next()
      },
    }
    worker.onmessage = ({ data }: MessageEvent<TrendReport>) => {
      if (active && !pending) setResult({ request: active, report: data })
      active = null
      next()
    }
    worker.onerror = () => setUnavailable(true)
    worker.onmessageerror = () => setUnavailable(true)
    return () => {
      worker.terminate()
      queue.current = null
    }
  }, [enabled])

  useEffect(() => queue.current?.send(request), [enabled, request])

  const fallback = useMemo(() => unavailable && request ? computeTrends(request)
    : computeTrends({ items: [], windowHours: emptyWindowHours }), [unavailable, request, emptyWindowHours])
  const matchingScope = result && request && result.request.windowHours === request.windowHours &&
    result.request.feedIds === request.feedIds && result.request.focus === request.focus
  return {
    report: enabled && matchingScope ? result.report : fallback,
    pending: enabled && result?.request !== request,
  }
}
