import { useEffect, useState } from 'react'
import { Button } from '@/components/ui'
import { getServiceWorkerRegistration } from '@/lib/pwa/pwaService'
import type { RssFeed, RssWatchedKeyword } from '@/types/rss'

const ENDPOINT = '/api/keyword-push'
const LOCAL_KEY = 'veille-keyword-push-v1'

interface Configuration {
  publicKey: string
  maxFeeds: number
  maxTerms: number
}

interface SavedEnrollment {
  token: string
  feeds: string[]
  terms: string[]
}

function storedEnrollment(): SavedEnrollment | null {
  try {
    const value = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? 'null')
    return typeof value?.token === 'string' && Array.isArray(value.feeds) && Array.isArray(value.terms) ? value : null
  } catch {
    return null
  }
}

function deviceToken(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function applicationKey(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0))
}

async function updateEnrollment(method: 'POST' | 'DELETE', token: string, body?: string) {
  const response = await fetch(ENDPOINT, {
    method, headers: { 'X-Veille-Device': token, 'Content-Type': 'application/json' }, body,
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(payload?.message || 'Le service de notifications est indisponible.')
  }
}

export function KeywordPushControls({ feeds, keywords }: { feeds: RssFeed[]; keywords: RssWatchedKeyword[] }) {
  const [stored, setStored] = useState(storedEnrollment)
  const [feedUrls, setFeedUrls] = useState<string[]>(() => stored?.feeds ?? [])
  const [terms, setTerms] = useState<string[]>(() => stored?.terms ?? [])
  const [configuration, setConfiguration] = useState<Configuration | null>()
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>()
  const [subscription, setSubscription] = useState<PushSubscription | null>(null)
  const [showOptions, setShowOptions] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!showOptions) return
    const controller = new AbortController()
    let active = true
    void fetch(ENDPOINT, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]) })
      .then(async (response) => response.ok ? response.json() : null)
      .then((data) => {
        if (active) setConfiguration(data?.available ? data : null)
      })
      .catch(() => { if (active) setConfiguration(null) })
    void getServiceWorkerRegistration()
      .then(async (current) => {
        const candidate = current?.pushManager ? (current.active ? current : await navigator.serviceWorker.ready) : null
        if (!active) return
        setSubscription(await candidate?.pushManager.getSubscription() ?? null)
        if (active) setRegistration(candidate)
      })
      .catch(() => { if (active) setRegistration(null) })
    return () => { active = false; controller.abort() }
  }, [showOptions])

  const feedOptions = [...new Map(feeds.filter(({ enabled, url }) => enabled || feedUrls.includes(url))
    .map(({ url, title }) => [url, title])).entries()]
  for (const url of feedUrls) if (!feedOptions.some(([entry]) => entry === url)) feedOptions.push([url, url])
  const termOptions = [...new Set([...keywords.map(({ term }) => term), ...terms])]

  async function enable() {
    if (!registration || !configuration || busy) return
    setBusy(true)
    setMessage('')
    let created: PushSubscription | undefined
    try {
      const token = stored?.token ?? deviceToken()
      // L'enregistrement local permet de supprimer le profil si la réponse du serveur se perd.
      const draft = { token, feeds: feedUrls, terms }
      if (!stored) localStorage.setItem(LOCAL_KEY, JSON.stringify({ token, feeds: [], terms: [] }))
      const current = subscription ?? (created = await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: applicationKey(configuration.publicKey),
      }))
      await updateEnrollment('POST', token, JSON.stringify({ ...draft, token: undefined, subscription: current.toJSON() }))
      localStorage.setItem(LOCAL_KEY, JSON.stringify(draft))
      setSubscription(current)
      setStored(draft)
      setMessage('Notifications à distance activées sur cet appareil.')
    } catch (error) {
      await created?.unsubscribe().catch(() => undefined)
      setStored(storedEnrollment())
      setMessage(error instanceof Error && error.name !== 'NotAllowedError' ? error.message
        : 'Autorisez les notifications dans les réglages du navigateur.')
    } finally {
      setBusy(false)
    }
  }

  async function disable() {
    if (!stored || busy) return
    setBusy(true)
    setMessage('')
    try {
      await updateEnrollment('DELETE', stored.token)
      await subscription?.unsubscribe().catch(() => undefined)
      setSubscription(null)
      localStorage.removeItem(LOCAL_KEY)
      setStored(null)
      setMessage('Les notifications à distance sont désactivées.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Impossible de désactiver les notifications.')
    } finally {
      setBusy(false)
    }
  }

  const canEnable = registration && configuration && feedUrls.length > 0 && terms.length > 0
  return (
    <details className="rounded-xl border border-[var(--border)] p-3" onToggle={(event) => {
      setShowOptions(event.currentTarget.open)
    }}>
      <summary className="cursor-pointer text-sm font-medium">Notifications quand l’application est fermée</summary>
      {showOptions ? (
        <div className="mt-3 space-y-3">
          {configuration && registration ? (
            <>
              <p className="text-xs text-[var(--text-secondary)]">
                Autorisez cet appareil à recevoir des alertes. Le serveur reçoit uniquement votre abonnement et la sélection ci-dessous.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <fieldset className="max-h-44 min-w-0 space-y-2 overflow-auto">
                  <legend className="mb-1 text-xs font-medium">Sources · {feedUrls.length}/{configuration.maxFeeds}</legend>
                  {feedOptions.length === 0 ? <p className="text-xs">Ajoutez une source.</p> : null}
                  {feedOptions.map(([url, title]) => (
                    <label className="flex items-start gap-2 text-xs" key={url}>
                      <input type="checkbox" checked={feedUrls.includes(url)}
                        disabled={busy || (!feedUrls.includes(url) && feedUrls.length >= configuration.maxFeeds)}
                        onChange={(event) => setFeedUrls(event.target.checked ? [...feedUrls, url] : feedUrls.filter((entry) => entry !== url))} />
                      <span className="break-all">{title}</span>
                    </label>
                  ))}
                </fieldset>
                <fieldset className="max-h-44 min-w-0 space-y-2 overflow-auto">
                  <legend className="mb-1 text-xs font-medium">Mots-clés · {terms.length}/{configuration.maxTerms}</legend>
                  {termOptions.length === 0 ? <p className="text-xs">Suivez un mot-clé dans Tendances.</p> : null}
                  {termOptions.map((term) => (
                    <label className="flex items-start gap-2 text-xs" key={term}>
                      <input type="checkbox" checked={terms.includes(term)}
                        disabled={busy || (!terms.includes(term) && terms.length >= configuration.maxTerms)}
                        onChange={(event) => setTerms(event.target.checked ? [...terms, term] : terms.filter((entry) => entry !== term))} />
                      <span className="break-words">{term}</span>
                    </label>
                  ))}
                </fieldset>
              </div>
            </>
          ) : (
            <p className="text-xs text-[var(--text-secondary)]">
              {configuration === undefined || (configuration && registration === undefined) ? 'Vérification des notifications…'
                : !configuration ? 'Notifications à distance indisponibles sur ce déploiement.'
                  : 'Ce navigateur ne gère pas les notifications à distance ici. Sur iPhone, installez la PWA.'}
            </p>
          )}
          {canEnable || stored ? (
            <div className="flex flex-wrap gap-2">
              {canEnable ? <Button size="sm" disabled={busy} onClick={() => void enable()}>
                {stored?.feeds.length ? 'Enregistrer la sélection' : 'Activer les notifications'}
              </Button> : null}
              {stored ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void disable()}>Désactiver</Button> : null}
            </div>
          ) : null}
          {message ? <p role="status" className="text-xs text-[var(--text-secondary)]">{message}</p> : null}
        </div>
      ) : null}
    </details>
  )
}
