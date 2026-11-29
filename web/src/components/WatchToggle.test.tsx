import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WatchToggle } from './WatchToggle'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('WatchToggle', () => {
  it('adds and removes the aircraft and saves its note', async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response('{}')))
    vi.stubGlobal('fetch', fetch)
    const { rerender } = render(<WatchToggle icao="AB12CD" entry={undefined} />)
    const box = screen.getByRole('checkbox', { name: /Watch/ })
    fireEvent.click(box)
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith('/api/watchlist/AB12CD', expect.objectContaining({ method: 'PUT', body: '{"note":""}' }))
    })
    expect((box as HTMLInputElement).checked).toBe(true)

    rerender(<WatchToggle icao="AB12CD" entry={{ icao: 'AB12CD', added: '2026-11-20T09:00:00Z' }} />)
    const note = screen.getByRole('textbox', { name: 'Watch note' })
    fireEvent.change(note, { target: { value: ' my note ' } })
    fireEvent.blur(note)
    await waitFor(() => {
      expect(fetch).toHaveBeenLastCalledWith('/api/watchlist/AB12CD', expect.objectContaining({ body: '{"note":"my note"}' }))
    })

    rerender(<WatchToggle icao="AB12CD" entry={{ icao: 'AB12CD', note: 'my note', added: '2026-11-20T09:00:00Z' }} />)
    fireEvent.click(screen.getByRole('checkbox', { name: /Watch/ }))
    await waitFor(() => {
      expect(fetch).toHaveBeenLastCalledWith('/api/watchlist/AB12CD', { method: 'DELETE' })
    })
  })
})
