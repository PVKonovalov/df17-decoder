import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WatchAlerts } from './WatchAlerts'

afterEach(cleanup)

describe('WatchAlerts', () => {
  it('shows a toast that selects the aircraft and closes itself', () => {
    vi.useFakeTimers()
    const dispatch = vi.fn()
    const alerts = [{ id: 1, icao: 'AB12CD', callsign: 'FAKE101', note: 'fictional' }]
    render(<WatchAlerts alerts={alerts} alertSeq={1} bell={false} dispatch={dispatch} />)
    expect(screen.getByRole('status').textContent).toContain('Watched AB12CD (FAKE101) is in range')
    fireEvent.click(screen.getByText(/is in range/))
    expect(dispatch).toHaveBeenCalledWith({ type: 'showHistory', icao: 'AB12CD' })
    expect(dispatch).toHaveBeenCalledWith({ type: 'dismissAlert', id: 1 })
    dispatch.mockClear()
    vi.advanceTimersByTime(20_000)
    expect(dispatch).toHaveBeenCalledWith({ type: 'dismissAlert', id: 1 })
    vi.useRealTimers()
  })

  it('shows an emergency toast and sounds the alarm, not the bell', () => {
    let oscillators = 0
    class FakeAudio {
      state = 'running'
      currentTime = 0
      destination = {}
      resume = () => Promise.resolve()
      createOscillator = () => {
        oscillators++
        return { frequency: { value: 0 }, connect: (n: unknown) => n, start: vi.fn(), stop: vi.fn() }
      }
      createGain = () => ({
        gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn() },
        connect: (n: unknown) => n,
      })
    }
    vi.stubGlobal('AudioContext', FakeAudio)
    const dispatch = vi.fn()
    const { rerender } = render(<WatchAlerts alerts={[]} alertSeq={0} bell dispatch={dispatch} />)
    const alerts = [{ id: 1, icao: '380564', callsign: 'ELY7700', emergency: '7700 (general)' }]
    rerender(<WatchAlerts alerts={alerts} alertSeq={1} bell dispatch={dispatch} />)
    expect(screen.getByRole('status').textContent).toContain('Emergency 7700 (general) · ELY7700 380564')
    expect(oscillators).toBe(6) // three strikes of two partials; the bell has four
    vi.unstubAllGlobals()
  })

  it('renders nothing without alerts', () => {
    const { container } = render(<WatchAlerts alerts={[]} alertSeq={0} bell dispatch={vi.fn()} />)
    expect(container.innerHTML).toBe('')
  })
})
