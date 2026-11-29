import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import historyFixture from '../api/history.fixture.json'
import { aircraftHistoryUrl, HistoryOnlyPanel, historyRows } from './HistoryPanel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('HistoryOnlyPanel', () => {
  it('shows the history of an aircraft that is not received', async () => {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url.startsWith('/api/history/aircraft/')
          ? new Response(JSON.stringify(historyFixture.aircraft))
          : new Response('{"error":"none"}', { status: 404 }),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const dispatch = vi.fn()
    render(<HistoryOnlyPanel icao="AB12CD" dispatch={dispatch} />)
    expect(await screen.findByText(/Not received now · last seen/)).toBeDefined()
    expect(screen.getByRole('heading').textContent).toBe('FAKE777')
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain(aircraftHistoryUrl('AB12CD'))
    expect(screen.queryByText('Altitude (baro)')).toBeNull()
    fireEvent.click(screen.getByLabelText('Close details'))
    expect(dispatch).toHaveBeenCalledWith({ type: 'clearSelection' })
  })

  it('says when the moment is in playback', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    render(<HistoryOnlyPanel icao="AB12CD" dispatch={vi.fn()} moment={{ t: '2026-11-20T12:00:00Z', speed: 1 }} />)
    expect(screen.getByText('Not on the map at this moment')).toBeDefined()
  })

  it('keeps one Watch toggle next to a History section keyed by the same ICAO', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const panel = (list: Map<string, { icao: string; added: string }>) => (
      <HistoryOnlyPanel icao="AB12CD" dispatch={vi.fn()} watchlist={list}>
        <section key="AB12CD">History</section>
      </HistoryOnlyPanel>
    )
    const { rerender } = render(panel(new Map()))
    for (let i = 0; i < 3; i++) {
      rerender(panel(new Map()))
    }
    expect(screen.getAllByRole('checkbox', { name: /Watch/ })).toHaveLength(1)
  })

  it('edits the reference data of an aircraft that is not received', async () => {
    const calls: [string, RequestInit | undefined][] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        calls.push([url, init])
        if (init?.method === 'PUT') {
          return Promise.resolve(new Response(JSON.stringify({ icao: 'AB12CD', ...JSON.parse(init.body as string), updated: '' })))
        }
        if (url.startsWith('/api/history/aircraft/')) {
          return Promise.resolve(new Response(JSON.stringify(historyFixture.aircraft)))
        }
        return Promise.resolve(new Response('{"error":"none"}', { status: 404 }))
      }),
    )
    const dispatch = vi.fn()
    const { rerender } = render(<HistoryOnlyPanel icao="AB12CD" dispatch={dispatch} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'editing', icao: 'AB12CD' })
    rerender(<HistoryOnlyPanel icao="AB12CD" dispatch={dispatch} editing />)
    expect(await screen.findByRole('group', { name: 'Route FAKE777' })).toBeDefined()
    fireEvent.change(screen.getByLabelText('Registration'), { target: { value: 'N-FAKE' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(dispatch).toHaveBeenLastCalledWith({ type: 'editing', icao: null })
    })
    const put = calls.find(([u, i]) => i?.method === 'PUT' && u === '/api/reference/aircraft/AB12CD')
    expect(JSON.parse(put?.[1]?.body as string)).toMatchObject({ registration: 'N-FAKE' })
    expect(screen.getByText('N-FAKE')).toBeDefined()
  })

  it('lists the summary', () => {
    const rows = Object.fromEntries(historyRows(historyFixture.aircraft))
    expect([rows.ICAO, rows.Callsign, rows.Transponder]).toEqual(['AB12CD', 'FAKE777', 'ADS-B'])
  })
})
