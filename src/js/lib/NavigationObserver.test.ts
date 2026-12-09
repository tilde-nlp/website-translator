import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NavigationObserver } from './NavigationObserver'

describe('NavigationObserver', () => {
  let observer: NavigationObserver
  let onNavigate: ReturnType<typeof jest.fn>
  let replaceState: History['replaceState']

  beforeEach(() => {
    window.history.replaceState(null, '', '/page')
    replaceState = window.history.replaceState
    onNavigate = jest.fn()
    observer = new NavigationObserver(onNavigate)
  })

  afterEach(() => {
    observer.dispose()
  })

  it('detects pushState and ignores the same effective route', () => {
    window.history.pushState(null, '', '/next?tab=details#heading')
    window.history.pushState({ updated: true }, '', '/next?tab=details#heading')

    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('detects replaceState route changes', () => {
    window.history.replaceState(null, '', '/replacement')

    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it.each(['pushState', 'replaceState'] as const)('cleans a restored editor code from %s without reporting navigation', method => {
    const state = { host: true }
    window.history[method](state, '', '/page#wt-editor-code=one-time')

    expect(window.location.hash).toBe('')
    expect(window.history.state).toEqual(state)
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it.each(['popstate', 'hashchange'])('cleans a restored editor code on %s without reporting navigation', eventName => {
    replaceState.call(window.history, null, '', '/page#wt-editor-code=one-time')
    window.dispatchEvent(new Event(eventName))

    expect(window.location.hash).toBe('')
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('preserves hash routing and still detects real navigation with an editor code', () => {
    window.history.replaceState(null, '', '/page#/route?tab=details')
    onNavigate.mockClear()
    window.history.replaceState(null, '', '/page#/route?tab=details&wt-editor-code=one%2Btime&view=full')

    expect(window.location.hash).toBe('#/route?tab=details&view=full')
    expect(onNavigate).toHaveBeenCalledTimes(1)
    onNavigate.mockClear()
    window.history.replaceState(null, '', '/page#/route?tab=details&wt-editor-code=one%2Btime&view=full')
    expect(onNavigate).not.toHaveBeenCalled()

    window.history.pushState(null, '', '/next?tab=details#wt-editor-code=one-time')
    expect(window.location.pathname).toBe('/next')
    expect(window.location.search).toBe('?tab=details')
    expect(window.location.hash).toBe('')
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('cleans an initial fragment and widget-owned URL updates without adding cleanup history', () => {
    observer.dispose()
    replaceState.call(window.history, { host: true }, '', '/page#wt-editor-code=one-time&section=details')
    const historyLength = window.history.length
    observer = new NavigationObserver(onNavigate)

    expect(window.location.hash).toBe('#section=details')
    expect(window.history.state).toEqual({ host: true })
    expect(window.history.length).toBe(historyLength)
    observer.updateUrl('/page?lang=lv#wt-editor-code=one-time&section=details', 'replace')
    expect(window.location.search).toBe('?lang=lv')
    expect(window.location.hash).toBe('#section=details')
    expect(window.history.length).toBe(historyLength)
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it.each(['popstate', 'hashchange'])('detects %s and deduplicates overlapping events', eventName => {
    replaceState.call(window.history, null, '', '/browser-navigation#section')

    window.dispatchEvent(new Event(eventName))
    window.dispatchEvent(new Event(eventName === 'popstate' ? 'hashchange' : 'popstate'))

    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('replaces a widget-owned URL without notifying navigation or adding history', () => {
    const historyLength = window.history.length

    observer.updateUrl('/page?hostState=preserved&lang=lv#section', 'replace')

    expect(window.location.pathname).toBe('/page')
    expect(window.location.search).toBe('?hostState=preserved&lang=lv')
    expect(window.location.hash).toBe('#section')
    expect(window.history.length).toBe(historyLength)
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('preserves legacy push history without notifying host navigation', () => {
    const historyLength = window.history.length

    observer.updateUrl('/page?lang=lv', 'push')

    expect(window.history.length).toBe(historyLength + 1)
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('does not add history for an unchanged widget-owned URL', () => {
    const historyLength = window.history.length

    observer.updateUrl('/page', 'push')

    expect(window.history.length).toBe(historyLength)
    expect(onNavigate).not.toHaveBeenCalled()
  })
})
