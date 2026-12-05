import { Bell, BellOff, Star, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useSyncExternalStore, type Dispatch } from 'react'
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
const SAMPLE_RATE = 22_050

/** A decaying sine: start and length in seconds, frequency in Hz, peak gain (0-1) and decay time constant (s). */
interface Tone {
  at: number
  length: number
  hz: number
  gain: number
  attack: number
  decay: number
}

const BELL: readonly Tone[] = PARTIALS.map(([ratio, gain, decay]) => ({
  at: 0,
  length: Math.min(decay * 6, 4),
  hz: STRIKE_HZ * ratio,
  gain,
  attack: 0.005,
  decay,
}))

/** Three quick, higher strikes. */
const ALARM: readonly Tone[] = [0, 1, 2].flatMap((i) =>
  PARTIALS.slice(0, 2).map(([ratio, gain, decay]) => ({
    at: i * 0.18,
    length: decay,
    hz: ALARM_HZ * ratio,
    gain,
    attack: 0.004,
    decay: decay / 6,
  })),
)

/** wavUrl mixes tones into a 16-bit mono WAV and returns it as a data URL. */
function wavUrl(tones: readonly Tone[]): string {
  const samples = new Float32Array(Math.ceil(Math.max(...tones.map((t) => t.at + t.length)) * SAMPLE_RATE))
  for (const t of tones) {
    const first = Math.round(t.at * SAMPLE_RATE)
    for (let i = 0; i < t.length * SAMPLE_RATE && first + i < samples.length; i++) {
      const x = i / SAMPLE_RATE
      const env = x < t.attack ? x / t.attack : Math.exp(-(x - t.attack) / t.decay)
      samples[first + i] = (samples[first + i] ?? 0) + t.gain * env * Math.sin(2 * Math.PI * t.hz * x)
    }
  }
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(at + i, s.charCodeAt(i))
    }
  }
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((v, i) => {
    view.setInt16(44 + i * 2, Math.round(Math.min(Math.max(v, -1), 1) * 32_767), true)
  })
  let binary = ''
  for (const byte of new Uint8Array(view.buffer)) {
    binary += String.fromCharCode(byte)
  }
  return `data:audio/wav;base64,${btoa(binary)}`
}

interface Players {
  bell: HTMLAudioElement
  alarm: HTMLAudioElement
}

let players: Players | null = null
let unlocked = false
const audioListeners = new Set<() => void>()

function setUnlocked(value: boolean) {
  if (unlocked !== value) {
    unlocked = value
    audioListeners.forEach((notify) => {
      notify()
    })
  }
}

const errorName = (e: unknown) => (e instanceof Error || e instanceof DOMException ? e.name : '')

/** start plays el. Old browsers and jsdom return no promise from play(), which counts as started. */
const start = (el: HTMLAudioElement): Promise<unknown> => Promise.resolve(el.play() as Promise<void> | undefined)

/**
 * unlock starts both players and stops them at once, before anything is heard: browsers then let them play later
 * without a user gesture. Does nothing once unlocked.
 */
function unlock({ bell, alarm }: Players) {
  if (unlocked) {
    return
  }
  for (const el of [bell, alarm]) {
    start(el).then(
      () => {
        setUnlocked(true)
      },
      (e: unknown) => {
        // the pause below aborts an allowed play
        if (errorName(e) === 'AbortError') {
          setUnlocked(true)
        }
      },
    )
    el.pause()
  }
}

/**
 * audioPlayers returns the page's two audio elements, null where audio is missing. They play WAV data rather than
 * Web Audio, which stays silent in some Safari setups. Every user gesture unlocks them until one succeeds.
 */
function audioPlayers(): Players | null {
  if (players !== null || typeof window === 'undefined' || typeof window.Audio !== 'function') {
    return players
  }
  const created = { bell: new window.Audio(wavUrl(BELL)), alarm: new window.Audio(wavUrl(ALARM)) }
  players = created
  for (const type of ['pointerdown', 'keydown', 'touchend', 'click']) {
    window.addEventListener(
      type,
      () => {
        unlock(created)
      },
      true,
    )
  }
  return players
}

/** useAudioBlocked reports whether the browser may still be keeping alert sounds silent. */
function useAudioBlocked(): boolean {
  return useSyncExternalStore(
    (notify) => {
      audioListeners.add(notify)
      return () => {
        audioListeners.delete(notify)
      }
    },
    () => audioPlayers() !== null && !unlocked,
  )
}

/** play restarts el from the beginning; a refusal by the browser marks the sound as blocked again. */
function play(el: HTMLAudioElement | undefined) {
  if (el === undefined) {
    return
  }
  el.currentTime = 0
  start(el).then(
    () => {
      setUnlocked(true)
    },
    (e: unknown) => {
      if (errorName(e) === 'NotAllowedError') {
        setUnlocked(false)
      }
    },
  )
}

/** ringBell plays a short synthesized bell; silent until the page had a user gesture. */
export function ringBell(): void {
  play(audioPlayers()?.bell)
}

/** ringAlarm plays three quick, higher strikes: an emergency, distinct from the watch bell. */
export function ringAlarm(): void {
  play(audioPlayers()?.alarm)
}

/** useBell returns whether alerts (watched aircraft, emergencies) ring, remembered per browser (on by default). */
export function useBell(): [boolean, (on: boolean) => void] {
  const [on, set] = useStored<boolean>('df17.watchBell', (raw) => raw !== 'false')
  return [on, set]
}

/**
 * BellButton switches the alert sounds (watch bell and emergency alarm) on and off, ringing once when they come on.
 * While the browser blocks sound it says so, and a click enables sound instead of muting.
 */
export function BellButton({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const blocked = useAudioBlocked() && on
  // The press itself resumes audio, so remember whether it was blocked when the press began.
  const pressedBlocked = useRef<boolean | null>(null)
  const press = () => {
    pressedBlocked.current = blocked
  }
  const label = blocked ? 'Enable the alert sound' : on ? 'Mute the alert bell' : 'Unmute the alert bell'
  return (
    <button
      type="button"
      className={blocked ? 'header-bell blocked' : 'header-bell'}
      aria-pressed={on}
      aria-label={label}
      title={
        blocked
          ? 'The browser is blocking sound (click to enable)'
          : on
            ? 'Watched aircraft and new emergencies ring a bell when they appear (click to mute)'
            : 'The alert bell is muted'
      }
      onPointerDown={press}
      onKeyDown={press}
      onClick={() => {
        const enable = pressedBlocked.current ?? blocked
        pressedBlocked.current = null
        if (!enable) {
          onChange(!on)
        }
        if (enable || !on) {
          ringBell()
        }
      }}
    >
      {on ? <Bell /> : <BellOff />}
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
    audioPlayers()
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
          {a.emergency === undefined ? <Star className="watch-star" /> : <TriangleAlert className="emergency-mark" />}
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
            <X />
          </button>
        </div>
      ))}
    </div>
  )
}
