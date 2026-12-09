import { removeVisualEditorCode } from '../services/VisualEditorCode'

export class NavigationObserver {
  private currentRoute: string
  private readonly originalPushState: History['pushState']
  private readonly originalReplaceState: History['replaceState']
  private readonly pushState: History['pushState']
  private readonly replaceState: History['replaceState']

  constructor (private readonly onNavigate: () => void) {
    this.originalPushState = window.history.pushState
    this.originalReplaceState = window.history.replaceState
    this.currentRoute = this.getCurrentRoute()

    this.pushState = (...args) => {
      this.originalPushState.apply(window.history, args)
      this.notifyIfRouteChanged()
    }
    this.replaceState = (...args) => {
      this.originalReplaceState.apply(window.history, args)
      this.notifyIfRouteChanged()
    }

    window.history.pushState = this.pushState
    window.history.replaceState = this.replaceState
    window.addEventListener('popstate', this.notifyIfRouteChanged)
    window.addEventListener('hashchange', this.notifyIfRouteChanged)
  }

  public dispose () {
    if (window.history.pushState === this.pushState) {
      window.history.pushState = this.originalPushState
    }
    if (window.history.replaceState === this.replaceState) {
      window.history.replaceState = this.originalReplaceState
    }

    window.removeEventListener('popstate', this.notifyIfRouteChanged)
    window.removeEventListener('hashchange', this.notifyIfRouteChanged)
  }

  public updateUrl (url: string, mode: 'push' | 'replace') {
    const nextUrl = new URL(url, window.location.href)
    removeVisualEditorCode(nextUrl)
    const nextRoute = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`
    if (nextRoute === this.currentRoute) {
      return
    }

    if (mode === 'replace') {
      this.originalReplaceState.call(window.history, {}, '', nextUrl.href)
    }
    else {
      this.originalPushState.call(window.history, {}, '', nextUrl.href)
    }
    this.currentRoute = this.getCurrentRoute()
  }

  private readonly notifyIfRouteChanged = () => {
    const nextRoute = this.getCurrentRoute()
    if (nextRoute === this.currentRoute) {
      return
    }

    this.currentRoute = nextRoute
    this.onNavigate()
  }

  private getCurrentRoute () {
    const url = new URL(window.location.href)
    if (removeVisualEditorCode(url) !== null) {
      this.originalReplaceState.call(window.history, window.history.state, '', url.href)
    }
    return `${url.pathname}${url.search}${url.hash}`
  }
}
