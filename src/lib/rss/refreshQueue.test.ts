import { describe, expect, it, vi } from 'vitest'
import { createFeedRefreshQueue, scheduledRefreshDelay } from './refreshQueue'

describe('feed refresh queue', () => {
  it('deduplicates work and enforces both concurrency limits without blocking other hosts', async () => {
    const enqueue = createFeedRefreshQueue()
    const release = new Map<string, () => void>()
    const start = vi.fn((id: string) => new Promise<void>((resolve) => release.set(id, resolve)))
    const ids = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1']
    const pending = ids.map((id) => enqueue(id, id[0], () => start(id)))
    expect(enqueue('a1', 'a', () => start('duplicate'))).toBe(pending[0])

    await vi.waitFor(() => expect([...release.keys()]).toEqual(['a1', 'a2', 'b1', 'b2']))
    release.get('b1')?.()
    await vi.waitFor(() => expect(release.has('c1')).toBe(true))
    expect(release.has('a3')).toBe(false)
    release.get('a1')?.()
    await vi.waitFor(() => expect(release.has('a3')).toBe(true))
    for (const resolve of release.values()) resolve()
    await Promise.all(pending)
    expect(start).toHaveBeenCalledTimes(ids.length)
  })

  it('releases the slot and allows a retry after failure', async () => {
    const enqueue = createFeedRefreshQueue()
    await expect(enqueue('a', 'host', async () => { throw new Error('Failure') })).rejects.toThrow('Failure')
    await expect(enqueue('a', 'host', async () => {})).resolves.toBeUndefined()
    expect(scheduledRefreshDelay(15, 2)).toBe(60 * 60_000)
    expect(scheduledRefreshDelay(15, 50)).toBe(24 * 60 * 60_000)
  })
})
