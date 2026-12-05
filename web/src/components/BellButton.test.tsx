import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BellButton, ringBell } from './WatchAlerts'

afterEach(cleanup)

describe('BellButton', () => {
  it('unlocks the sound, reports a refusal and rings on enable and unmute', async () => {
    let allowed = false
    let rings = 0
    class FakeAudio {
      currentTime = 0
      private stop: (() => void) | null = null
      play() {
        if (!allowed) {
          return Promise.reject(new DOMException('blocked', 'NotAllowedError'))
        }
        return new Promise<void>((resolve, reject) => {
          this.stop = () => {
            reject(new DOMException('paused', 'AbortError'))
          }
          queueMicrotask(() => {
            this.stop = null
            rings++
            resolve()
          })
        })
      }
      pause() {
        this.stop?.()
      }
    }
    vi.stubGlobal('Audio', FakeAudio)
    const settle = (action: () => void) =>
      act(() => {
        action()
        return new Promise<void>((done) => setTimeout(done))
      })
    const onChange = vi.fn()
    const { rerender } = render(<BellButton on onChange={onChange} />)
    const button = (name: string) => screen.getByRole('button', { name })

    await settle(() => fireEvent.keyDown(window, { key: 'a' }))
    expect(button('Enable the alert sound')).toBeTruthy()

    allowed = true
    rings = 0
    await settle(() => fireEvent.click(button('Enable the alert sound')))
    expect(onChange).not.toHaveBeenCalled()
    expect(button('Mute the alert bell')).toBeTruthy()
    expect(rings).toBeGreaterThan(0)

    allowed = false
    await settle(ringBell)
    expect(button('Enable the alert sound')).toBeTruthy()

    allowed = true
    rerender(<BellButton on={false} onChange={onChange} />)
    rings = 0
    await settle(() => fireEvent.click(button('Unmute the alert bell')))
    expect(onChange).toHaveBeenCalledWith(true)
    expect(rings).toBeGreaterThan(0)
    vi.unstubAllGlobals()
  })
})
