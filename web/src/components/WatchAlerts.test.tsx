import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { WatchAlerts } from './WatchAlerts'

afterEach(cleanup)

/** jsdom can't play media, and the component keeps its audio elements, so the fake covers the whole file. */
const played: string[] = []
class FakeAudio {
  currentTime = 0
  src: string
  constructor(src: string) {
    this.src = src
  }
  play() {
    played.push(this.src)
    return Promise.resolve()
  }
  pause = vi.fn()
}
beforeAll(() => {
  vi.stubGlobal('Audio', FakeAudio)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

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
    played.length = 0
    const dispatch = vi.fn()
    const { rerender } = render(<WatchAlerts alerts={[]} alertSeq={0} bell dispatch={dispatch} />)
    const alerts = [{ id: 1, icao: '380564', callsign: 'ELY7700', emergency: '7700 (general)' }]
    rerender(<WatchAlerts alerts={alerts} alertSeq={1} bell dispatch={dispatch} />)
    expect(screen.getByRole('status').textContent).toContain('Emergency 7700 (general) · ELY7700 380564')
    expect(played).toHaveLength(1)
    expect(played[0]).toMatch(/^data:audio\/wav;base64,UklGR/)
    // the alarm (about 1.6 s) is shorter than the bell (4 s)
    expect(played[0]?.length).toBeLessThan(100_000)
  })

  it('renders nothing without alerts', () => {
    const { container } = render(<WatchAlerts alerts={[]} alertSeq={0} bell dispatch={vi.fn()} />)
    expect(container.innerHTML).toBe('')
  })
})
