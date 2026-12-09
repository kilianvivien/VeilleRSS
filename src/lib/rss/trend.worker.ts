import { computeTrends, type ComputeTrendsOptions } from './trendAnalysis'

self.addEventListener('message', (event: MessageEvent<ComputeTrendsOptions>) => {
  self.postMessage(computeTrends(event.data))
})
