import { createKeywordPushHandler } from '../server/keywordPush.mjs'
import { GET as proxyFeed } from './rss-proxy.ts'

const handle = createKeywordPushHandler({
  async readFeed(url: string) {
    const request = new Request(`https://veille.invalid/api/rss-proxy?url=${encodeURIComponent(url)}`)
    const response = await proxyFeed(request)
    if (!response.ok) throw new Error(`Flux indisponible (${response.status}).`)
    return { body: await response.text(), url: response.headers.get('X-Veille-Feed-Url') || url }
  },
})

export const GET = handle
export const POST = handle
export const DELETE = handle
