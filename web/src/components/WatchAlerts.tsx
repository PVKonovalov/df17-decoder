import { useEffect, useRef, type Dispatch } from 'react'
import { useStored } from '../map/prefs'
import type { Action, WatchAlert } from '../state/reducer'

/** How long a toast stays before it closes itself. */
export const ALERT_TTL_MS = 20_000

/** Bell partials: frequency ratio to the strike note, gain and decay time constant (s). */
const PARTIALS: readonly [number, number, number][] = [
  [1, 0.5, 1.2],
  [2, 0.25, 0.8],
  [2.76, 0.18, 0.5],
  [5.4, 0.08, 0.25],
]
const STRIKE_HZ = 880
const ALARM_HZ = 1320

let audio: AudioContext | null = null

/**
 * audioContext returns the page's AudioContext, null where Web Audio is missing. Browsers start it suspended until
 * the page gets a click or key press, so it resumes on the first one.
 */
function audioContext(): AudioContext | null {
  if (audio !== null || typeof window === 'undefined' || typeof window.AudioContext !== 'function') {
    return audio
  }
  const ctx = new window.AudioContext()
  audio = ctx
  const resume = () => {
    void ctx.resume().catch(() => undefined)
  }
  window.addEventListener('pointerdown', resume, { once: true })
  window.addEventListener('keydown', resume, { once: true })
  return ctx
}

/** ringBell plays a short synthesized bell; silent until the page had a user gesture. */
export function ringBell(): void {
  const ctx = audioContext()
  if (ctx === null || ctx.state !== 'running') {
    return
  }
  const t = ctx.currentTime
  for (const [ratio, gain, decay] of PARTIALS) {
    const osc = ctx.createOscillator()
    const env = ctx.createGain()
    osc.frequency.value = STRIKE_HZ * ratio
    env.gain.setValueAtTime(0, t)
    env.gain.linearRampToValueAtTime(gain, t + 0.005)
    env.gain.setTargetAtTime(0, t + 0.005, decay)
    osc.connect(env).connect(ctx.destination)
    osc.start(t)
    osc.stop(t + decay * 6)
  }
}

/** ringAlarm plays three quick, higher strikes: an emergency, distinct from the watch bell. */
export function ringAlarm(): void {
  const ctx = audioContext()
  if (ctx === null || ctx.state !== 'running') {
    return
  }
  for (let i = 0; i < 3; i++) {
    const t = ctx.currentTime + i * 0.18
    for (const [ratio, gain, decay] of PARTIALS.slice(0, 2)) {
      const osc = ctx.createOscillator()
      const env = ctx.createGain()
      osc.frequency.value = ALARM_HZ * ratio
      env.gain.setValueAtTime(0, t)
      env.gain.linearRampToValueAtTime(gain, t + 0.004)
      env.gain.setTargetAtTime(0, t + 0.004, decay / 6)
      osc.connect(env).connect(ctx.destination)
      osc.start(t)
      osc.stop(t + decay)
    }
  }
}

/** useBell returns whether alerts (watched aircraft, emergencies) ring, remembered per browser (on by default). */
export function useBell(): [boolean, (on: boolean) => void] {
  const [on, set] = useStored<boolean>('df17.watchBell', (raw) => raw !== 'false')
  return [on, set]
}

/** BellButton switches the alert sounds (watch bell and emergency alarm) on and off. */
export function BellButton({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      className="header-bell"
      aria-pressed={on}
      aria-label={on ? 'Mute the alert bell' : 'Unmute the alert bell'}
      title={
        on
          ? 'Watched aircraft and new emergencies ring a bell when they appear (click to mute)'
          : 'The alert bell is muted'
      }
      onClick={() => {
        audioContext()
        onChange(!on)
      }}
    >
      {on ? '🔔' : '🔕'}
    </button>
  )
}

/**
 * WatchAlerts shows a toast per watched aircraft that appeared live and per new emergency (clicking one selects the
 * aircraft), and, when bell is on, sounds once per batch of new alerts: the alarm when the batch has an emergency,
 * else the bell. Toasts close themselves after ALERT_TTL_MS.
 */
export function WatchAlerts({
  alerts,
  alertSeq,
  bell,
  dispatch,
}: {
  alerts: readonly WatchAlert[]
  alertSeq: number
  bell: boolean
  dispatch: Dispatch<Action>
}) {
  const rung = useRef(alertSeq)
  useEffect(() => {
    audioContext()
  }, [])
  useEffect(() => {
    if (alertSeq > rung.current && bell) {
      const since = rung.current
      if (alerts.some((a) => a.id > since && a.emergency !== undefined)) {
        ringAlarm()
      } else {
        ringBell()
      }
    }
    rung.current = alertSeq
  }, [alertSeq, bell, alerts])
  useEffect(() => {
    const timers = alerts.map((a) =>
      setTimeout(() => {
        dispatch({ type: 'dismissAlert', id: a.id })
      }, ALERT_TTL_MS),
    )
    return () => {
      timers.forEach(clearTimeout)
    }
  }, [alerts, dispatch])
  if (alerts.length === 0) {
    return null
  }
  return (
    <div className="watch-alerts" role="status" aria-live="polite">
      {alerts.map((a) => (
        <div key={a.id} className={a.emergency === undefined ? 'watch-alert' : 'watch-alert emergency-alert'}>
          {a.emergency === undefined ? <span className="watch-star">★</span> : <span className="emergency-mark">⚠</span>}
          <button
            type="button"
            className="watch-alert-main"
            onClick={() => {
              dispatch({ type: 'showHistory', icao: a.icao })
              dispatch({ type: 'dismissAlert', id: a.id })
            }}
          >
            {a.emergency === undefined ? (
              <>
                Watched <span className="mono">{a.icao}</span>
                {a.callsign !== undefined && ` (${a.callsign})`} is in range
                {a.note !== undefined && <span className="muted">{a.note}</span>}
              </>
            ) : (
              <>
                Emergency {a.emergency} · {a.callsign !== undefined && `${a.callsign} `}
                <span className="mono">{a.icao}</span>
              </>
            )}
          </button>
          <button
            type="button"
            className="watch-alert-close"
            aria-label="Dismiss"
            onClick={() => {
              dispatch({ type: 'dismissAlert', id: a.id })
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
