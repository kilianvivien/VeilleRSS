import { lazy, Suspense, useEffect, useState } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { RssFeeds } from '@/views/RssFeeds'
import { useSettingsStore } from '@/stores/settingsStore'
import { useRssRefreshScheduler } from '@/lib/hooks/useRssRefreshScheduler'
import { PwaPrompts } from '@/components/pwa/PwaPrompts'
import { synchronizeRssWindows } from '@/stores/rssStore'

/** Chargé à la demande : la plupart des lancements ne l'affichent jamais. */
const OnboardingTour = lazy(() =>
  import('@/components/onboarding/OnboardingTour').then((m) => ({ default: m.OnboardingTour }))
)

export default function App() {
  const theme = useSettingsStore((state) => state.theme)
  const accentColor = useSettingsStore((state) => state.accentColor) ?? 'violet'
  const trendPalette = useSettingsStore((state) => state.trendPalette) ?? 'classic'
  const onboardingCompleted = useSettingsStore((state) => state.onboardingCompleted)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const [startAction, setStartAction] = useState<'catalog' | 'url'>()
  useEffect(synchronizeRssWindows, [])
  useRssRefreshScheduler()

  // Le thème est appliqué via la classe `.dark` (cf. index.css et le script
  // anti-flash de index.html, qui lit la même clé au démarrage).
  useEffect(() => {
    const isDark = theme === 'dark'
    document.documentElement.classList.toggle('dark', isDark)
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light'
    try {
      window.localStorage.setItem('veille-web-theme', isDark ? 'dark' : 'light')
    } catch {
      /* localStorage indisponible — le thème reste appliqué pour la session. */
    }
  }, [theme])

  // Accent choisi dans les réglages : même clé lue par le script anti-flash.
  useEffect(() => {
    document.documentElement.dataset.accent = accentColor
    try {
      window.localStorage.setItem('veille-web-accent', accentColor)
    } catch {
      /* localStorage indisponible : l'accent reste appliqué pour la session. */
    }
  }, [accentColor])

  // Palette des tendances : même mécanique que l'accent, clé anti-flash dédiée.
  useEffect(() => {
    document.documentElement.dataset.trendPalette = trendPalette
    try {
      window.localStorage.setItem('veille-web-trend-palette', trendPalette)
    } catch {
      /* localStorage indisponible : la palette reste appliquée pour la session. */
    }
  }, [trendPalette])

  return (
    <div className="h-full min-h-0 bg-[var(--bg-primary)]">
      <RssFeeds startAction={startAction} />
      {/* Le tutoriel garde le premier lancement pour lui : deux sollicitations
          superposées, c'est une de trop. */}
      {onboardingCompleted ? (
        <PwaPrompts />
      ) : (
        <Suspense fallback={null}>
          <OnboardingTour
            onFinish={() => updateSettings({ onboardingCompleted: true })}
            onAddSources={(action) => {
              updateSettings({ onboardingCompleted: true })
              setStartAction(action)
            }}
          />
        </Suspense>
      )}
      {/* Mesure d'audience Vercel : propre au déploiement web. */}
      {!__DESKTOP__ && <Analytics />}
    </div>
  )
}
