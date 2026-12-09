import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'
import { sendNotification } from 'web-push'
import { foldForMatching } from '../src/lib/rss/foldForMatching.mjs'

const MAX_FEEDS = 5
const MAX_TERMS = 10
const MAX_SUBSCRIPTIONS = 60
const BATCH_SIZE = 3
const MAX_BODY_BYTES = 16_384
const LOOKBACK_MS = 48 * 3_600_000
const PUSH_HOSTS = new Set([
  'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com',
])
const parser = new XMLParser({
  ignoreAttributes: false, removeNSPrefix: true, processEntities: false,
  parseTagValue: false, trimValues: true,
})

const hash = (value) => createHash('sha256').update(value).digest('hex')
const array = (value) => value === undefined ? [] : Array.isArray(value) ? value : [value]
const text = (value) => typeof value === 'string' ? value : typeof value?.['#text'] === 'string' ? value['#text'] : ''
const plain = (value) => text(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

function publicUrl(value, base) {
  if (typeof value !== 'string' || value.length > 2000 || !value.trim()) return null
  try {
    const url = new URL(value, base)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
    url.hash = ''
    return url
  } catch {
    return null
  }
}

function validKey(value, bytes) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(value) &&
    Buffer.from(value, 'base64url').length === bytes
}

function normalizeSubscription(body) {
  const { subscription, feeds, terms } = body ?? {}
  const endpoint = publicUrl(subscription?.endpoint)
  const validHost = endpoint && (PUSH_HOSTS.has(endpoint.hostname) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(endpoint.hostname))
  if (!validHost || endpoint.protocol !== 'https:' || endpoint.port ||
      !validKey(subscription.keys?.p256dh, 65) || !validKey(subscription.keys?.auth, 16)) return null
  if (!Array.isArray(feeds) || !feeds.length || feeds.length > MAX_FEEDS ||
      !Array.isArray(terms) || !terms.length || terms.length > MAX_TERMS) return null
  const normalizedFeeds = feeds.map((feed) => publicUrl(feed)?.href)
  const normalizedTerms = terms.map((term) => typeof term === 'string' && term.length <= 100 ? term.trim() : null)
  if (normalizedFeeds.some((feed) => !feed) || normalizedTerms.some((term) => !term)) return null
  return {
    subscription: { endpoint: endpoint.href, keys: {
      p256dh: subscription.keys.p256dh, auth: subscription.keys.auth,
    } },
    feeds: [...new Set(normalizedFeeds)],
    terms: [...new Set(normalizedTerms)],
  }
}

export function readPushArticles(body, feedUrl) {
  let items
  if (body.trimStart().startsWith('{')) {
    const feed = JSON.parse(body)
    if (!/^https:\/\/jsonfeed\.org\/version\/1(?:\.1)?\/?$/.test(feed?.version ?? '')) return []
    items = array(feed.items).map((item) => ({
      guid: item?.id, url: item?.url || item?.external_url, title: item?.title,
      date: item?.date_published || item?.date_modified,
      content: item?.summary || item?.content_text || item?.content_html,
      categories: array(item?.tags),
    }))
  } else {
    const document = parser.parse(body)
    const feed = document?.feed
    const entries = feed ? array(feed.entry) : array(document?.rss?.channel?.item ?? document?.RDF?.item)
    items = entries.map((item) => ({
      guid: text(item?.guid) || text(item?.id),
      url: feed ? array(item?.link).find((link) => !link?.['@_rel'] || link['@_rel'] === 'alternate')?.['@_href'] : text(item?.link),
      title: item?.title,
      date: text(item?.pubDate) || text(item?.date) || text(item?.published) || text(item?.updated),
      content: item?.description || item?.summary || item?.encoded || item?.content,
      categories: array(item?.category).map((category) => category?.['@_term'] || category),
    }))
  }
  return items.slice(0, 300).flatMap((item) => {
    const title = plain(item.title)
    const publishedAt = Date.parse(text(item.date))
    const url = publicUrl(item.url, feedUrl)?.href
    if (!title || !Number.isFinite(publishedAt)) return []
    const key = hash(url || JSON.stringify([feedUrl, item.guid || title, publishedAt]))
    return [{ key, title: title.slice(0, 160), publishedAt,
      text: foldForMatching([title, plain(item.content).slice(0, 3000), ...item.categories.map(plain)].join(' ')) }]
  })
}

function readConfig(env) {
  const { VEILLE_PUSH_REDIS_URL: redisUrl, VEILLE_PUSH_REDIS_TOKEN: redisToken,
    VEILLE_PUSH_PUBLIC_KEY: publicKey, VEILLE_PUSH_PRIVATE_KEY: privateKey,
    VEILLE_PUSH_SUBJECT: subject, CRON_SECRET: cronSecret } = env
  if (!redisUrl?.startsWith('https://') || !redisToken || !validKey(publicKey, 65) ||
      !validKey(privateKey, 32) || !/^(mailto:|https:\/\/).+/.test(subject ?? '') ||
      !cronSecret || cronSecret.length < 24) return null
  return { redisUrl, redisToken, publicKey, privateKey, subject, cronSecret }
}

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
}

async function redis(config, ...command) {
  const response = await fetch(config.redisUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.redisToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  })
  if (!response.ok) throw new Error('Redis indisponible.')
  const body = await response.json()
  if (body.error) throw new Error('Écriture Redis impossible.')
  return body.result
}

const replaceIfCurrent = `
if redis.call("HGET", KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
if ARGV[3] == "" then return redis.call("HDEL", KEYS[1], ARGV[1]) end
return redis.call("HSET", KEYS[1], ARGV[1], ARGV[3])
`
const register = `
local existing = redis.call("HGET", KEYS[1], ARGV[1])
if not existing then
  if redis.call("HLEN", KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
else
  local before = cjson.decode(existing)
  local next = cjson.decode(ARGV[2])
  if cjson.encode(before.feeds) == cjson.encode(next.feeds) and cjson.encode(before.terms) == cjson.encode(next.terms) then
    next.since = before.since
  end
  next.seen = before.seen
  ARGV[2] = cjson.encode(next)
end
redis.call("HSET", KEYS[1], ARGV[1], ARGV[2])
return 1
`

async function readSmallJson(request) {
  const reader = request.body?.getReader()
  if (!reader) throw new Error('Corps absent.')
  const parts = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      throw new Error('Corps trop volumineux.')
    }
    parts.push(value)
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}

async function dispatch(config, key, readFeed, send, now) {
  const lease = randomUUID()
  if (await redis(config, 'SET', `${key}:lease`, lease, 'NX', 'EX', 90) !== 'OK') return { busy: true }
  try {
    const entries = await redis(config, 'HGETALL', key)
    const ids = (entries ?? []).filter((_, index) => index % 2 === 0).sort()
    if (!ids.length) return { checked: 0, delivered: 0 }
    const cursor = await redis(config, 'GET', `${key}:cursor`)
    const after = ids.findIndex((id) => !cursor || id > cursor)
    const start = after < 0 ? 0 : after
    const selected = [...ids.slice(start), ...ids.slice(0, start)].slice(0, BATCH_SIZE)
    const articles = new Map()
    const getArticles = (url) => {
      if (!articles.has(url)) {
        articles.set(url, readFeed(url).then(({ body, url: effective }) => readPushArticles(body, effective))
          .catch(() => []))
      }
      return articles.get(url)
    }
    const bucket = new Map((entries ?? []).filter((_, index) => index % 2 === 0)
      .map((id, index) => [id, entries[index * 2 + 1]]))
    let delivered = 0
    await Promise.all(selected.map(async (id) => {
      const saved = bucket.get(id)
      const profile = JSON.parse(saved)
      const previousMatches = Array.isArray(profile.seen) ? profile.seen : []
      const seen = new Set(previousMatches)
      const terms = profile.terms.map(foldForMatching)
      const matches = new Map()
      const floor = Math.max(profile.since, now - LOOKBACK_MS)
      for (const article of (await Promise.all(profile.feeds.map(getArticles))).flat()) {
        if (seen.has(article.key) || article.publishedAt < floor || article.publishedAt > now + 300_000) continue
        if (terms.some((term) => term && article.text.includes(term))) matches.set(article.key, article)
      }
      if (!matches.size || await redis(config, 'HGET', key, id) !== saved) return
      const newest = [...matches.values()].sort((a, b) => b.publishedAt - a.publishedAt)
      try {
        await send(profile.subscription, JSON.stringify({
          type: 'keyword-alert', count: matches.size, title: newest[0].title,
        }), { TTL: 86_400, timeout: 5000,
          vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey } })
      } catch (error) {
        if ([404, 410].includes(error?.statusCode)) await redis(config, 'EVAL', replaceIfCurrent, 1, key, id, saved, '')
        return
      }
      const next = JSON.stringify({ ...profile, seen: [...matches.keys(), ...previousMatches].slice(0, 500) })
      await redis(config, 'EVAL', replaceIfCurrent, 1, key, id, saved, next)
      delivered++
    }))
    await redis(config, 'SET', `${key}:cursor`, selected.at(-1))
    return { checked: selected.length, delivered }
  } finally {
    await redis(config, 'EVAL',
      'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0',
      1, `${key}:lease`, lease)
  }
}

export function createKeywordPushHandler({ readFeed, env = process.env, send = sendNotification, now = Date.now }) {
  return async (request) => {
    const url = new URL(request.url)
    const config = readConfig(env)
    const isDispatch = url.searchParams.get('dispatch') === '1'
    if (request.method === 'GET' && !isDispatch) {
      return json(config ? { available: true, publicKey: config.publicKey, maxFeeds: MAX_FEEDS, maxTerms: MAX_TERMS } : { available: false })
    }
    if (!config) return json({ message: 'Notifications distantes indisponibles.' }, 503)
    const key = `veille:push:v1:${hash(url.origin).slice(0, 24)}`
    try {
      if (request.method === 'GET' && isDispatch) {
        const actual = Buffer.from(request.headers.get('Authorization') ?? '')
        const expected = Buffer.from(`Bearer ${config.cronSecret}`)
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return json({}, 401)
        return json(await dispatch(config, key, readFeed, send, now()))
      }
      if (!['POST', 'DELETE'].includes(request.method)) return json({}, 405)
      if (request.headers.get('Origin') !== url.origin) return json({}, 403)
      const token = request.headers.get('X-Veille-Device')
      if (!validKey(token, 32)) return json({}, 401)
      const id = hash(token)
      if (request.method === 'DELETE') {
        await redis(config, 'HDEL', key, id)
        return json({ active: false })
      }
      if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return json({}, 415)
      let registration
      try { registration = normalizeSubscription(await readSmallJson(request)) } catch { /* Requête invalide. */ }
      if (!registration) return json({ message: 'Abonnement, sources ou mots-clés invalides.' }, 400)
      const profile = JSON.stringify({ ...registration, since: now(), seen: [] })
      if (!await redis(config, 'EVAL', register, 1, key, id, profile, MAX_SUBSCRIPTIONS)) {
        return json({ message: 'Limite d’abonnements atteinte sur ce serveur.' }, 503)
      }
      return json({ active: true })
    } catch {
      return json({ message: 'Le service de notifications est momentanément indisponible.' }, 503)
    }
  }
}
