const CONCURRENCY = 4
const PER_HOST = 2

interface Job {
  host: string
  run: () => Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

export function createFeedRefreshQueue() {
  const pending = new Map<string, Promise<void>>()
  const activeByHost = new Map<string, number>()
  const jobs: Job[] = []
  let active = 0

  function drain() {
    while (active < CONCURRENCY) {
      const index = jobs.findIndex(({ host }) => (activeByHost.get(host) ?? 0) < PER_HOST)
      if (index < 0) break
      const [job] = jobs.splice(index, 1)
      active++
      activeByHost.set(job.host, (activeByHost.get(job.host) ?? 0) + 1)
      void Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
        active--
        const remaining = (activeByHost.get(job.host) ?? 1) - 1
        if (remaining) activeByHost.set(job.host, remaining)
        else activeByHost.delete(job.host)
        drain()
      })
    }
  }

  return (key: string, host: string, run: () => Promise<void>) => {
    const existing = pending.get(key)
    if (existing) return existing
    const result = new Promise<void>((resolve, reject) => {
      jobs.push({ host, run, resolve, reject })
    }).finally(() => pending.delete(key))
    pending.set(key, result)
    drain()
    return result
  }
}

export function scheduledRefreshDelay(minutes: number, failures = 0) {
  return Math.max(minutes, Math.min(24 * 60, minutes * 2 ** Math.min(failures, 10))) * 60_000
}
