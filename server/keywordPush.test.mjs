import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateVAPIDKeys } from 'web-push'
import { createKeywordPushHandler, readPushArticles } from './keywordPush.mjs'

const origin = 'https://reader.example'
const route = `${origin}/api/keyword-push`
const redisUrl = 'https://datastore.example'
const now = Date.parse('2026-12-09T12:00:00Z')
const vapid = generateVAPIDKeys()
const cron = 'test-secret-with-more-than-24-characters'
const token = Buffer.alloc(32, 1).toString('base64url')
const feed = 'https://publisher.example/rss'
const env = {
  VEILLE_PUSH_REDIS_URL: redisUrl, VEILLE_PUSH_REDIS_TOKEN: 'test',
  VEILLE_PUSH_PUBLIC_KEY: vapid.publicKey, VEILLE_PUSH_PRIVATE_KEY: vapid.privateKey,
  VEILLE_PUSH_SUBJECT: 'mailto:alerts@example.com', CRON_SECRET: cron,
}
const article = `<rss><channel><item><guid>new</guid><title>Négociations à Ankara</title>
  <pubDate>Wed, 09 Dec 2026 12:01:00 GMT</pubDate><link>/articles/ankara</link></item>
  <item><guid>old</guid><title>Ancien sommet à Ankara</title>
  <pubDate>Tue, 08 Dec 2026 12:01:00 GMT</pubDate></item></channel></rss>`
const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/subscriber',
  keys: { p256dh: vapid.publicKey, auth: Buffer.alloc(16, 2).toString('base64url') },
}

function redisDouble() {
  const hashes = new Map()
  const strings = new Map()
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    expect(url).toBe(redisUrl)
    const [command, arg1, arg2, ...rest] = JSON.parse(init.body)
    let result
    const hashStore = (key) => {
      if (!hashes.has(key)) hashes.set(key, new Map())
      return hashes.get(key)
    }
    if (command === 'HGETALL') result = [...hashStore(arg1)].flat()
    else if (command === 'HGET') result = hashStore(arg1).get(arg2) ?? null
    else if (command === 'HDEL') result = Number(hashStore(arg1).delete(arg2))
    else if (command === 'GET') result = strings.get(arg1) ?? null
    else if (command === 'SET') {
      result = rest[0] === 'NX' && strings.has(arg1) ? null : 'OK'
      if (result) strings.set(arg1, arg2)
    } else if (command === 'EVAL') {
      const [key, id, first, second] = rest
      if (arg1.includes('HLEN')) {
        hashStore(key).set(id, first)
        result = 1
      } else if (arg1.includes('HGET')) {
        const values = hashStore(key)
        if (values.get(id) !== first) result = 0
        else result = second ? Number(Boolean(values.set(id, second))) : Number(values.delete(id))
      } else result = strings.get(key) === id ? Number(strings.delete(key)) : 0
    } else throw new Error(`Unexpected command: ${command}`)
    return Response.json({ result })
  }))
}

function enroll(handler, value = subscription) {
  return handler(new Request(route, {
    method: 'POST', headers: { Origin: origin, 'X-Veille-Device': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription: value, feeds: [feed], terms: ['ankara'] }),
  }))
}

const dispatch = (handler, secret = cron) => handler(new Request(`${route}?dispatch=1`, {
  headers: { Authorization: `Bearer ${secret}` },
}))

afterEach(() => vi.unstubAllGlobals())

describe('optional keyword push', () => {
  it('is disabled without configuration and rejects an unrecognized push provider', async () => {
    const disabled = createKeywordPushHandler({ env: {}, readFeed: vi.fn() })
    expect(await (await disabled(new Request(route))).json()).toEqual({ available: false })
    const handler = createKeywordPushHandler({ env, readFeed: vi.fn() })
    expect((await enroll(handler, { ...subscription, endpoint: 'https://unrelated.example/push' })).status).toBe(400)
    expect((await dispatch(handler, 'wrong')).status).toBe(401)
  })

  it('sends only new matches, deduplicates later runs and deletes an opted-out device', async () => {
    redisDouble()
    const send = vi.fn(async () => undefined)
    const readFeed = vi.fn(async () => ({ body: article, url: feed }))
    let time = now
    const handler = createKeywordPushHandler({ env, readFeed, send, now: () => time })
    expect((await enroll(handler)).status).toBe(200)
    time += 5 * 60_000
    expect(await (await dispatch(handler)).json()).toEqual({ checked: 1, delivered: 1 })
    expect(JSON.parse(send.mock.calls[0][1])).toEqual({ type: 'keyword-alert', count: 1, title: 'Négociations à Ankara' })
    expect(await (await dispatch(handler)).json()).toEqual({ checked: 1, delivered: 0 })
    const response = await handler(new Request(route, {
      method: 'DELETE', headers: { Origin: origin, 'X-Veille-Device': token },
    }))
    expect(response.status).toBe(200)
    expect(await (await dispatch(handler)).json()).toEqual({ checked: 0, delivered: 0 })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('reads publication dates and summaries from JSON Feed', () => {
    expect(readPushArticles(JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', items: [{
      id: 'one', title: 'Ankara', date_published: '2026-12-09T12:00:00Z', content_text: 'Élections',
    }] }), feed)).toMatchObject([{ title: 'Ankara', publishedAt: now, text: 'ankara elections' }])
  })
})
