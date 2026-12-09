import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import axios from 'axios'
import { pluginOptions } from '../models/PluginOptions'
import { TranslationTextRange } from '../models/TranslationTextRange'
import { DOMTranslation } from './DOMTranslation'
import { VisualEditor } from './VisualEditor'
import { TranslationMode } from '../enums/TranslationMode'
import { VisualEditorService } from '../services/VisualEditorService'
import { NavigationObserver } from './NavigationObserver'

jest.mock('axios')

const post = axios.post as jest.Mock
const get = axios.get as jest.Mock
const realAxios = jest.requireActual('axios') as typeof axios
const rect = {
  left: 10,
  top: 20,
  width: 100,
  height: 25
}
const details = (id:number) => ({
  id,
  sourceLanguage: 'en',
  targetLanguage: 'lv',
  source: { text: `Original ${id}` },
  acceptedTranslation: {
    id: id + 100,
    text: `Accepted ${id}`
  },
  draftTranslation: null,
  status: 4
})

const savedDraft = (text:string, id = 71002) => ({
  id,
  text,
  language: 'LV',
  status: 0,
  origin: 1,
  validationIssues: []
})

const draftDetails = (id:number, text:string, draftId = 71002) => ({
  ...details(id),
  status: 0,
  draftTranslation: {
    ...savedDraft(text, draftId),
    wordCount: 1,
    characterCount: text.length
  }
})

const confirmedDetails = (id:number, text:string) => ({
  ...details(id),
  status: 1,
  acceptedTranslation: {
    id: id + 100,
    text,
    validationIssues: []
  }
})

async function settle () {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function harness () {
  const options = {
    ...pluginOptions,
    currentLanguage: 'lv',
    api: {
      ...pluginOptions.api,
      clientId: 'website-1',
      url: 'https://api.example'
    },
    translation: {
      ...pluginOptions.translation,
      mode: TranslationMode.SINGLE_BATCH,
      targetLanguages: ['lv']
    }
  }
  let selection:Promise<void> | undefined
  const translator = new DOMTranslation(
    options,
    event => editor.hover(event.currentTarget as HTMLElement),
    () => editor.leave(),
    null,
    event => {
      selection = editor.select(event as MouseEvent)
    }
  )
  const refreshTranslations = jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined)
  const onConfirmed = jest.fn()
  const editor = new VisualEditor(options, translator, refreshTranslations, onConfirmed)
  const ranges:TranslationTextRange[] = []
  const translate = (translationFor?:(range:TranslationTextRange) => string) => {
    translator.prepareDOM('lv', items => ranges.push(...items))
    expect(ranges.some(range => range.startMarker)).toBe(true)
    ranges.filter(range => range.startMarker).forEach((range, index) => {
      translator.applyTranslationToElement(range, range.html, translationFor ? translationFor(range) : 'Identical translation', index + 1)
    })
  }
  return {
    editor,
    refreshTranslations,
    onConfirmed,
    translator,
    translate,
    get selection () {
      return selection
    }
  }
}

describe('Visual editor hover and selection', () => {
  let current:ReturnType<typeof harness>

  beforeEach(() => {
    jest.useFakeTimers()
    jest.clearAllMocks()
    ;(axios.CancelToken.source as jest.Mock).mockImplementation(() => {
      const source = realAxios.CancelToken.source()
      return {
        token: source.token,
        cancel: jest.fn(source.cancel)
      }
    })
    window.history.replaceState({}, '', '/page')
    document.head.innerHTML = ''
    document.body.innerHTML = '<p id="one">First source</p><p id="two">Second source</p><a id="link" href="/next">Link source</a>'
    post.mockResolvedValue({
      data: {
        accessToken: 'editor-token',
        expiresIn: 1800,
        websiteId: 'website-1',
        targetLanguage: 'lv',
        sessionId: 'session-1',
        pageUrl: 'https://widget.example/page'
      }
    })
    get.mockImplementation((url:string) => Promise.resolve({
      data: url.endsWith('/segment-exclusions')
        ? {
            pageUrl: 'https://widget.example/page',
            targetLanguage: 'lv',
            texts: []
          }
        : /\/segments\/\d+$/.test(url)
          ? details(Number(url.split('/').pop()))
          : {
              segments: [],
              hasMore: false,
              nextFrom: null
            }
    }))
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [rect]
    })
    current = harness()
    jest.spyOn(VisualEditorService.prototype, 'getExclusions').mockResolvedValue({
      pageUrl: 'https://widget.example/page',
      targetLanguage: 'lv',
      texts: []
    })
  })

  afterEach(() => {
    current.editor.end('Closed')
    current.translator.restoreDOM()
    jest.restoreAllMocks()
    jest.useRealTimers()
    document.body.innerHTML = ''
  })

  function wrapper (id:string) {
    return document.querySelector<HTMLElement>(`#${id} tmt-wtw-raw-txt`)
  }

  it('keeps an activated editor open when the host restores only its consumed code', async () => {
    await current.editor.activate('one-time')
    const observer = new NavigationObserver(() =>
      current.editor.end('The page changed. Open a new editor session for this page.')
    )
    try {
      window.history.replaceState({ host: true }, '', '/page#wt-editor-code=one-time')
      expect(current.editor.enabled).toBe(true)
      expect(window.location.hash).toBe('')
      expect(post).toHaveBeenCalledTimes(1)

      window.history.pushState(null, '', '/next')
      expect(current.editor.enabled).toBe(false)
      expect(document.body.textContent).toContain('The page changed.')
    }
    finally {
      observer.dispose()
    }
  })

  function input (text:string) {
    const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]')
    field.value = text
    field.dispatchEvent(new Event('input', { bubbles: true }))
    return field
  }

  function action (name:string) {
    return document.querySelector<HTMLButtonElement>(`[data-wt-editor-action="${name}"]`)
  }

  function panelGeometry (size = {
    width: 340,
    height: 240
  }) {
    const panel = document.querySelector<HTMLElement>('.website-translator-visual-editor')
    jest.spyOn(panel, 'getBoundingClientRect').mockImplementation(() => {
      const left = panel.style.left ? parseFloat(panel.style.left) : 600
      const top = panel.style.top ? parseFloat(panel.style.top) : 16
      const width = size.width
      const height = panel.querySelector<HTMLElement>('.website-translator-visual-editor-content').hidden ? 40 : size.height
      return {
        x: left,
        y: top,
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        toJSON: () => ({})
      }
    })
    return panel
  }

  function pointer (type:string, x:number, y:number, pointerId = 1) {
    const event = new MouseEvent(type, {
      clientX: x,
      clientY: y,
      bubbles: true,
      cancelable: true
    })
    Object.defineProperties(event, {
      pointerId: { value: pointerId },
      isPrimary: { value: true }
    })
    return event
  }

  function moveHandle (panel:HTMLElement) {
    const handle = panel.querySelector<HTMLButtonElement>('.website-translator-visual-editor-move')
    handle.setPointerCapture = jest.fn()
    handle.hasPointerCapture = jest.fn(() => true)
    handle.releasePointerCapture = jest.fn()
    return handle
  }

  it('loads a persistent excluded-text list independently of selected segments', async () => {
    jest.spyOn(VisualEditorService.prototype, 'getExclusions').mockResolvedValue({
      pageUrl: 'https://widget.example/page',
      targetLanguage: 'lv',
      texts: [{
        text: '<g id="1">Original source</g>',
        textId: 'opaque-identity'
      }]
    })
    await current.editor.activate('code')
    const list = document.querySelector('[aria-label="Excluded texts"]')
    expect(list.textContent).toContain('<g id="1">Original source</g>')
    expect(list.querySelector('g')).toBeNull()
    expect(list.querySelector('button[aria-label^="Include text again"]')).not.toBeNull()
    expect(current.refreshTranslations).not.toHaveBeenCalled()
  })

  it('excludes the selected original source, refreshes both states, and clears old selection', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const updated = {
      pageUrl: 'https://widget.example/page',
      targetLanguage: 'lv',
      texts: [{
        text: 'Original 1',
        textId: 'server-identity'
      }]
    }
    jest.spyOn(VisualEditorService.prototype, 'getExclusions').mockResolvedValueOnce(updated)
    post.mockResolvedValueOnce({ status: 204 })
    expect(action('exclude').textContent).toBe('Exclude source text')
    await expect(current.editor.excludeSelected()).resolves.toBe(true)
    expect(post).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/visual-editor\/segment-exclusions$/),
      { texts: ['Original 1'] },
      expect.objectContaining({ headers: { Authorization: 'Bearer editor-token' } })
    )
    expect(current.refreshTranslations).toHaveBeenCalledWith('lv')
    expect(document.querySelector('[aria-label="Excluded texts"]').textContent).toContain('Original 1')
    expect(document.querySelector('textarea[aria-label="Edit translation"]')).toBeNull()
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).toBeNull()
  })

  it('waits for the server before displaying exclusion changes and serializes writes', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    let acknowledge:() => void
    post.mockImplementationOnce(() => new Promise(resolve => {
      acknowledge = () => resolve({ status: 204 })
    }))
    const excluding = current.editor.excludeSelected()
    expect(current.refreshTranslations).not.toHaveBeenCalled()
    expect(document.querySelector('[aria-label="Excluded texts"]').textContent).not.toContain('Original 1')
    expect(action('exclude').disabled).toBe(true)
    await expect(current.editor.excludeSelected()).resolves.toBe(false)
    await expect(current.editor.includeText('Other')).resolves.toBe(false)
    expect(post).toHaveBeenCalledTimes(2)
    acknowledge()
    await excluding
    expect(current.refreshTranslations).toHaveBeenCalledTimes(1)
  })

  it('preserves the selected content and reports a failed exclusion instead of showing success', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    post.mockRejectedValueOnce(new Error('Unavailable'))
    await expect(current.editor.excludeSelected()).resolves.toBe(false)
    expect(wrapper('one').textContent).toBe('Identical translation')
    expect(document.querySelector('textarea').value).toBe('Accepted 1')
    expect(document.querySelector('[aria-label="Excluded texts"]').textContent).toContain('Cannot change')
    expect(current.refreshTranslations).not.toHaveBeenCalled()
  })

  it('retries only reads and page refresh when an acknowledged exclusion cannot be refreshed', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    post.mockResolvedValueOnce({ status: 204 })
    const read = jest.spyOn(VisualEditorService.prototype, 'getExclusions')
    read.mockRejectedValueOnce(new Error('Refresh unavailable'))
    await expect(current.editor.excludeSelected()).resolves.toBe(false)
    expect(document.querySelector('[aria-label="Excluded texts"]').textContent).toContain('change was saved')
    expect(current.refreshTranslations).toHaveBeenCalledTimes(1)
    read.mockResolvedValueOnce({
      pageUrl: 'https://widget.example/page',
      targetLanguage: 'lv',
      texts: [{
        text: 'Original 1',
        textId: 'server-id'
      }]
    })
    await expect(current.editor.refreshExclusions()).resolves.toBe(true)
    expect(post).toHaveBeenCalledTimes(2)
    expect(current.refreshTranslations).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[aria-label="Excluded texts"]').textContent).toContain('Original 1')
  })

  it('includes saved source text again and refreshes normal translation without hashes or overrides', async () => {
    await current.editor.activate('code')
    const remove = axios.delete as jest.Mock
    remove.mockResolvedValueOnce({ status: 204 })
    await expect(current.editor.includeText(' Original\n source ')).resolves.toBe(true)
    expect(remove).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/visual-editor\/segment-exclusions$/),
      expect.objectContaining({ data: { texts: [' Original\n source '] } })
    )
    expect(current.refreshTranslations).toHaveBeenCalledWith('lv')
  })

  it('allows cancelling an exclusion without discarding unsaved draft text or issuing a write', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Unsaved draft')
    const excluding = current.editor.excludeSelected()
    document.querySelector<HTMLButtonElement>('[role="alertdialog"] button:last-child').click()
    await expect(excluding).resolves.toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
    expect(document.querySelector('textarea').value).toBe('Unsaved draft')
    expect(wrapper('one').textContent).toBe('Unsaved draft')
  })

  it('does not apply a late acknowledged exclusion after editor exit', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    let acknowledge:() => void
    post.mockImplementationOnce(() => new Promise(resolve => {
      acknowledge = () => resolve({ status: 204 })
    }))
    const excluding = current.editor.excludeSelected()
    current.editor.end('Session ended')
    acknowledge()
    await expect(excluding).resolves.toBe(false)
    expect(current.refreshTranslations).not.toHaveBeenCalled()
    expect(document.querySelector('[role="status"]').textContent).toBe('Session ended')
  })

  it('does not display a late exclusion refresh after navigation ends the session', async () => {
    await current.editor.activate('code')
    let resolveList:(value:unknown) => void
    jest.spyOn(VisualEditorService.prototype, 'getExclusions').mockImplementationOnce(() =>
      new Promise(resolve => {
        resolveList = resolve
      })
    )
    const refreshing = current.editor.refreshExclusions()
    current.editor.end('Page changed')
    resolveList({
      pageUrl: 'https://widget.example/page',
      targetLanguage: 'lv',
      texts: [{
        text: 'Stale source',
        textId: 'server-id'
      }]
    })
    await expect(refreshing).resolves.toBe(false)
    expect(document.querySelector('[aria-label="Excluded texts"]').textContent).not.toContain('Stale source')
    expect(document.querySelector('[role="status"]').textContent).toBe('Page changed')
  })

  it('keeps zero-ID backend decisions unselectable in editor mode', async () => {
    await current.editor.activate('code')
    const ranges:TranslationTextRange[] = []
    current.translator.prepareDOM('lv', items => ranges.push(...items))
    ranges.filter(range => range.startMarker).forEach(range => {
      current.translator.applyTranslationToElement(range, range.html, range.html, 0)
    })
    wrapper('one').click()
    await current.selection
    expect(document.querySelector('textarea[aria-label="Edit translation"]')).toBeNull()
    expect(get).not.toHaveBeenCalled()
    expect(document.querySelector('[data-wt-editor-highlight]')).toBeNull()
  })

  it('restores all occurrences and retains HTML exclusions during the server-driven page restart', async () => {
    document.body.innerHTML = '<p id="one">Same source</p><p id="two">Same source</p><p class="notranslate">Same source</p>'
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    current.refreshTranslations.mockImplementation(async () => {
      current.translator.restoreDOM()
      current.translator.prepareDOM('lv', () => {})
    })
    post.mockResolvedValueOnce({ status: 204 })
    await expect(current.editor.excludeSelected()).resolves.toBe(true)
    expect(document.getElementById('one').textContent).toBe('Same source')
    expect(document.getElementById('two').textContent).toBe('Same source')
    expect(document.querySelector('.notranslate').textContent).toBe('Same source')
    expect(document.querySelector('.notranslate tmt-wtw-txt-s')).toBeNull()
  })

  it('keeps activation failures visible and prevents movement without an active session', async () => {
    post.mockRejectedValueOnce(new Error('Network unavailable'))
    expect(await current.editor.activate('code')).toBeNull()
    const panel = panelGeometry()
    const handle = moveHandle(panel)
    expect(panel.textContent).toContain('Cannot open the visual editor')
    expect(current.editor.enabled).toBe(false)
    handle.dispatchEvent(pointer('pointerdown', 620, 26))
    handle.dispatchEvent(pointer('pointermove', 120, 100))
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    expect(handle.setPointerCapture).not.toHaveBeenCalled()
    expect(panel.style.left).toBe('')
    panel.querySelector<HTMLButtonElement>('[aria-label="Close visual editor"]').click()
    expect(panel.isConnected).toBe(false)
  })

  it('renders source and draft markup as text and handles missing accepted translations', async () => {
    get.mockResolvedValueOnce({
      data: {
        ...details(1),
        source: { text: '<img src="source" />' },
        acceptedTranslation: null,
        draftTranslation: {
          ...details(1).acceptedTranslation,
          text: '<g id="draft">Draft text</g>'
        }
      }
    })
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const panel = document.querySelector('.website-translator-visual-editor')
    expect(panel.textContent).toContain('<img src="source" />')
    expect(panel.textContent).toContain('Accepted translation(none)')
    expect(panel.textContent).toContain('<g id="draft">Draft text</g>')
    expect(panel.textContent).toContain('Machine translation')
    expect(panel.querySelector('img, g')).toBeNull()
  })

  it('releases drag capture and removes resize handling when the inspector is closed', async () => {
    const removeListener = jest.spyOn(window, 'removeEventListener')
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const panel = panelGeometry()
    const handle = moveHandle(panel)
    handle.dispatchEvent(pointer('pointerdown', 620, 26))
    panel.querySelector<HTMLButtonElement>('[aria-label="Close visual editor"]').click()
    expect(panel.isConnected).toBe(false)
    expect(current.editor.enabled).toBe(false)
    expect(handle.releasePointerCapture).toHaveBeenCalledWith(1)
    expect(removeListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(wrapper('one').hasAttribute('tabindex')).toBe(false)
    expect(document.querySelector('[data-wt-editor-highlight]')).toBeNull()
    handle.dispatchEvent(pointer('pointerdown', 620, 26))
    expect(handle.setPointerCapture).toHaveBeenCalledTimes(1)
  })

  it('stops dragging and clears selection on Escape without ending the session', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const panel = panelGeometry()
    const handle = moveHandle(panel)
    handle.dispatchEvent(pointer('pointerdown', 620, 26))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(handle.releasePointerCapture).toHaveBeenCalledWith(1)
    expect(current.editor.enabled).toBe(true)
    expect(panel.textContent).not.toContain('Accepted 1')
    handle.dispatchEvent(pointer('pointermove', 120, 100))
    expect(panel.style.left).toBe('')
  })

  it('collapses and expands without ending the session or losing the selected segment', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const panel = document.querySelector('.website-translator-visual-editor')
    const collapse = panel.querySelector<HTMLButtonElement>('[aria-controls]')
    const content = document.getElementById(collapse.getAttribute('aria-controls'))
    collapse.click()
    expect(content.hidden).toBe(true)
    expect(collapse.getAttribute('aria-expanded')).toBe('false')
    expect(collapse.textContent).toBe('Expand')
    expect(current.editor.enabled).toBe(true)
    wrapper('two').click()
    await current.selection
    expect(content.hidden).toBe(true)
    collapse.click()
    expect(content.hidden).toBe(false)
    expect(collapse.getAttribute('aria-expanded')).toBe('true')
    expect(panel.textContent).toContain('Accepted 2')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('drags using the captured pointer while preserving selection and stops on pointer release', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const panel = panelGeometry()
    const handle = moveHandle(panel)
    handle.dispatchEvent(pointer('pointerdown', 620, 26))
    handle.dispatchEvent(pointer('pointermove', 120, 100, 2))
    expect(panel.style.left).toBe('')
    handle.dispatchEvent(pointer('pointermove', 120, 100))
    expect(panel.style.left).toBe('100px')
    expect(panel.style.top).toBe('90px')
    handle.dispatchEvent(pointer('pointerup', 120, 100))
    expect(handle.releasePointerCapture).toHaveBeenCalledWith(1)
    handle.dispatchEvent(pointer('pointermove', 500, 500))
    expect(panel.style.left).toBe('100px')
    expect(panel.textContent).toContain('Accepted 1')
  })

  it('clamps dragging to viewport edges and releases capture when editing ends', async () => {
    await current.editor.activate('code')
    const panel = panelGeometry()
    const handle = moveHandle(panel)
    handle.dispatchEvent(pointer('pointerdown', 620, 26))
    handle.dispatchEvent(pointer('pointermove', -100, -100))
    expect(panel.style.left).toBe('0px')
    expect(panel.style.top).toBe('0px')
    handle.dispatchEvent(pointer('pointermove', 10000, 10000))
    expect(parseFloat(panel.style.left)).toBe(window.innerWidth - 340)
    expect(parseFloat(panel.style.top)).toBe(window.innerHeight - 240)
    current.editor.end('Closed')
    expect(handle.releasePointerCapture).toHaveBeenCalledWith(1)
    handle.dispatchEvent(pointer('pointermove', 100, 100))
    expect(parseFloat(panel.style.left)).toBe(window.innerWidth - 340)
  })

  it('supports keyboard movement and repositions after viewport resize', async () => {
    await current.editor.activate('code')
    const size = {
      width: 340,
      height: 240
    }
    const panel = panelGeometry(size)
    const handle = moveHandle(panel)
    const left = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      shiftKey: true,
      cancelable: true
    })
    handle.dispatchEvent(left)
    expect(left.defaultPrevented).toBe(true)
    expect(panel.style.left).toBe('599px')
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    expect(panel.style.top).toBe('26px')
    panel.style.left = `${window.innerWidth - 340}px`
    panel.style.top = `${window.innerHeight - 240}px`
    const width = window.innerWidth
    const height = window.innerHeight
    try {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: width - 100
      })
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: height - 100
      })
      window.dispatchEvent(new Event('resize'))
      expect(parseFloat(panel.style.left)).toBe(window.innerWidth - 340)
      expect(parseFloat(panel.style.top)).toBe(window.innerHeight - 240)
    }
    finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: width
      })
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: height
      })
    }
  })

  it('keeps expansion within the viewport and reveals session-end messages when collapsed', async () => {
    await current.editor.activate('code')
    const panel = panelGeometry()
    const collapse = panel.querySelector<HTMLButtonElement>('[aria-controls]')
    const content = document.getElementById(collapse.getAttribute('aria-controls'))
    collapse.click()
    panel.style.left = '100px'
    panel.style.top = `${window.innerHeight - 40}px`
    collapse.click()
    expect(parseFloat(panel.style.top)).toBe(window.innerHeight - 240)
    collapse.click()
    current.editor.end('Your editor session has expired.')
    expect(content.hidden).toBe(false)
    expect(panel.textContent).toContain('expired')
  })

  it('previews edited text immediately without saving, injecting HTML, or changing the accepted translation map', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Edited & <img src="unsafe" />')
    expect(document.getElementById('one').textContent).toBe('Edited & <img src="unsafe" />')
    expect(document.getElementById('one').querySelector('img')).toBeNull()
    expect(current.translator.selectSegmentInformation(wrapper('one'))).toMatchObject({
      segmentId: 1,
      translatedHTML: 'Identical translation'
    })
    expect(post).toHaveBeenCalledTimes(1)
    jest.advanceTimersByTime(20)
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).not.toBeNull()
    expect(action('save').disabled).toBe(false)
  })

  it('validates blank and oversized edits while preserving the input and allowing corrections', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const field = input('')
    expect(field.maxLength).toBe(5000)
    expect(action('save').disabled).toBe(true)
    expect(await current.editor.saveConfirmed()).toBe(false)
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('non-blank')
    input('x'.repeat(5000))
    expect(action('save').disabled).toBe(false)
    input('x'.repeat(5001))
    expect(field.value.length).toBe(5001)
    expect(action('save').disabled).toBe(true)
    expect(await current.editor.saveConfirmed()).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
    input('Corrected text')
    expect(action('save').disabled).toBe(false)
  })

  it('confirms through the button with 204, refreshes accepted details, and retains source IDs across saves', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Edited translation')
    expect(action('save').textContent).toBe('Save and confirm')
    post.mockResolvedValueOnce({ status: 204 })
    const refreshed = confirmedDetails(1, 'Edited translation')
    refreshed.acceptedTranslation.validationIssues = [{
      ruleCode: 'quality',
      severity: 'Warning',
      message: '<Review this text>',
      sourceText: 'Original',
      targetText: 'Edited translation'
    }]
    get.mockResolvedValueOnce({ data: refreshed })
    action('save').click()
    expect(await current.editor.saveConfirmed()).toBe(true)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][0]).toContain('/segments/1/confirmed')
    expect(post.mock.calls[1][1]).toEqual({ text: 'Edited translation' })
    expect(get.mock.calls[1][0]).toContain('/segments/1')
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Translation saved and confirmed.')
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('<Review this text>')
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').value).toBe('Edited translation')
    expect(current.translator.selectSegmentInformation(wrapper('one')).segmentId).toBe(1)
    input('Second edit')
    post.mockResolvedValueOnce({ status: 204 })
    get.mockResolvedValueOnce({ data: confirmedDetails(1, 'Second edit') })
    expect(await current.editor.saveConfirmed()).toBe(true)
    expect(post.mock.calls[2][0]).toContain('/segments/1/confirmed')
    expect(get.mock.calls[2][0]).toContain('/segments/1')
    expect(document.getElementById('one').textContent).toBe('Second edit')
    current.editor.end('Closed')
    expect(document.getElementById('one').textContent).toBe('Second edit')
    expect(current.onConfirmed).toHaveBeenCalledTimes(2)
  })

  it.each([400, 404, 409, 429])('keeps unsaved edits and their preview after save failure HTTP %s', async status => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const field = input('Unsaved text')
    jest.spyOn(axios, 'isAxiosError').mockReturnValueOnce(true)
    post.mockRejectedValueOnce({
      response: {
        status,
        data: null
      }
    })
    expect(await current.editor.saveConfirmed()).toBe(false)
    expect(field.value).toBe('Unsaved text')
    expect(field.disabled).toBe(false)
    expect(document.getElementById('one').textContent).toBe('Unsaved text')
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain(`HTTP ${status}`)
    expect(current.editor.enabled).toBe(true)
    expect(action('save').disabled).toBe(false)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it.each([401, 403])('ends editing on save failure HTTP %s but keeps unsaved text available to copy', async status => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Keep this text')
    jest.spyOn(axios, 'isAxiosError').mockReturnValueOnce(true)
    post.mockRejectedValueOnce({ response: { status } })
    expect(await current.editor.saveConfirmed()).toBe(false)
    expect(current.editor.enabled).toBe(false)
    const preserved = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Unsaved translation"]')
    expect(preserved.value).toBe('Keep this text')
    expect(preserved.readOnly).toBe(true)
    expect(document.getElementById('one').textContent).toBe('Identical translation')
    expect(action('save')).toBeNull()
    expect(wrapper('one').hasAttribute('tabindex')).toBe(false)
  })

  it('restores accepted page content and keeps unsaved text when the session expires', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Unsaved before expiration')
    jest.advanceTimersByTime(1800000)
    expect(current.editor.enabled).toBe(false)
    expect(document.getElementById('one').textContent).toBe('Identical translation')
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Unsaved translation"]').value).toBe('Unsaved before expiration')
    expect(await current.editor.saveConfirmed()).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('discards edits without saving and restores the accepted page content', async () => {
    await current.editor.activate('code')
    current.translate()
    get.mockResolvedValueOnce({ data: confirmedDetails(1, 'Accepted 1') })
    wrapper('one').click()
    await current.selection
    input('Discard this')
    action('discard').click()
    expect(document.getElementById('one').textContent).toBe('Identical translation')
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').value).toBe('Accepted 1')
    expect(action('save').disabled).toBe(true)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('confirms an existing unedited draft and retains the confirmation after discarding later edits', async () => {
    await current.editor.activate('code')
    current.translate()
    get.mockResolvedValueOnce({ data: draftDetails(1, 'Existing draft') })
    wrapper('one').click()
    await current.selection
    expect(action('save').disabled).toBe(false)
    post.mockResolvedValueOnce({ status: 204 })
    get.mockResolvedValueOnce({ data: confirmedDetails(1, 'Confirmed server text') })

    expect(await current.editor.saveConfirmed()).toBe(true)
    expect(post.mock.calls[1][1]).toEqual({ text: 'Existing draft' })
    expect(current.translator.selectSegmentInformation(wrapper('one')).translatedHTML).toBe('Confirmed server text')
    expect(action('save').disabled).toBe(true)
    expect(await current.editor.saveConfirmed()).toBe(true)
    expect(post).toHaveBeenCalledTimes(2)
    input('Discard later edit')
    action('discard').click()
    expect(document.getElementById('one').textContent).toBe('Confirmed server text')
    current.editor.clearSelection()
    expect(document.getElementById('one').textContent).toBe('Confirmed server text')
  })

  it('previews an existing draft only while selected and returns to it when new edits are discarded', async () => {
    get.mockResolvedValueOnce({ data: draftDetails(1, 'Existing draft') })
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    expect(document.getElementById('one').textContent).toBe('Existing draft')
    input('Unsaved revision')
    action('discard').click()
    expect(document.getElementById('one').textContent).toBe('Existing draft')
    wrapper('two').click()
    await current.selection
    expect(document.getElementById('one').textContent).toBe('Identical translation')
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').value).toBe('Accepted 2')
  })

  it('allows cancelling a segment change without losing unsaved text or fetching the new segment', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Unsaved revision')
    wrapper('two').click()
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
    action('confirm-cancel').click()
    await current.selection
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').value).toBe('Unsaved revision')
    expect(document.getElementById('one').textContent).toBe('Unsaved revision')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('discards unsaved text before selecting another segment when requested', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Discard before selection')
    wrapper('two').click()
    action('confirm-discard').click()
    await current.selection
    expect(document.getElementById('one').textContent).toBe('Identical translation')
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').value).toBe('Accepted 2')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('saves and refreshes the original segment before continuing to the next selection', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Save before selection')
    post.mockResolvedValueOnce({ status: 204 })
    get.mockResolvedValueOnce({ data: confirmedDetails(1, 'Save before selection') })
    wrapper('two').click()
    action('confirm-save').click()
    await current.selection
    expect(get.mock.calls.map(call => call[0])).toEqual([
      expect.stringContaining('/segments/1'), expect.stringContaining('/segments/1'), expect.stringContaining('/segments/2')
    ])
    expect(document.getElementById('one').textContent).toBe('Save before selection')
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').value).toBe('Accepted 2')
  })

  it('keeps the original selection when saving from the unsaved-changes prompt fails', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Keep after failed transition')
    post.mockRejectedValueOnce(new Error('Save unavailable'))
    wrapper('two').click()
    action('confirm-save').click()
    await current.selection
    expect(get).toHaveBeenCalledTimes(1)
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').value).toBe('Keep after failed transition')
    expect(document.getElementById('one').textContent).toBe('Keep after failed transition')
  })

  it('prompts before clearing unsaved selection after an outside click', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Before outside click')
    const cleared = new Promise<void>(resolve => {
      document.addEventListener('wt-editor-segment-selected', () => resolve(), { once: true })
    })
    document.body.click()
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
    action('confirm-discard').click()
    await cleared
    expect(document.querySelector('textarea[aria-label="Edit translation"]')).toBeNull()
    expect(document.getElementById('one').textContent).toBe('Identical translation')
  })

  it('allows cancelling close, then discarding and closing without leaving a draft preview', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Before closing')
    const panel = document.querySelector('.website-translator-visual-editor')
    const close = panel.querySelector<HTMLButtonElement>('[aria-label="Close visual editor"]')
    close.click()
    action('confirm-cancel').click()
    await settle()
    expect(panel.isConnected).toBe(true)
    expect(current.editor.enabled).toBe(true)
    const removed = new Promise<void>(resolve => {
      const observer = new MutationObserver(() => {
        if (!panel.isConnected) {
          observer.disconnect()
          resolve()
        }
      })
      observer.observe(document.body, { childList: true })
    })
    close.click()
    action('confirm-discard').click()
    await removed
    expect(current.editor.enabled).toBe(false)
    expect(document.getElementById('one').textContent).toBe('Identical translation')
  })

  it('retries only detail refresh after a successful write whose refresh failed', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Saved despite refresh failure')
    post.mockResolvedValueOnce({ status: 204 })
    get.mockRejectedValueOnce(new Error('Refresh unavailable'))
    expect(await current.editor.saveConfirmed()).toBe(false)
    expect(action('save').textContent).toBe('Refresh details')
    expect(action('save').disabled).toBe(false)
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').value).toBe('Saved despite refresh failure')
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Translation confirmed, but details could not be refreshed')
    expect(current.onConfirmed).toHaveBeenCalledTimes(1)
    get.mockResolvedValueOnce({ data: confirmedDetails(1, 'Saved despite refresh failure') })
    action('save').click()
    expect(await current.editor.saveConfirmed()).toBe(true)
    expect(post).toHaveBeenCalledTimes(2)
    expect(get.mock.calls[2][0]).toContain('/segments/1')
  })

  it('retries only reads when refreshed details do not yet contain a confirmed translation', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Confirmed text')
    post.mockResolvedValueOnce({ status: 204 })
    get.mockResolvedValueOnce({ data: draftDetails(1, 'Stale draft') })
    expect(await current.editor.saveConfirmed()).toBe(false)
    expect(action('save').textContent).toBe('Refresh details')
    expect(document.getElementById('one').textContent).toBe('Confirmed text')
    get.mockResolvedValueOnce({ data: confirmedDetails(1, 'Confirmed text') })
    expect(await current.editor.saveConfirmed()).toBe(true)
    expect(post).toHaveBeenCalledTimes(2)
    current.editor.end('Closed')
    expect(document.getElementById('one').textContent).toBe('Confirmed text')
  })

  it('serializes saves and ignores a late save response after the session ends', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Pending save')
    let resolveSave:(value:unknown) => void
    post.mockImplementationOnce(() => new Promise(resolve => {
      resolveSave = resolve
    }))
    const pending = current.editor.saveConfirmed()
    expect(current.editor.saveConfirmed()).toBe(pending)
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit translation"]').disabled).toBe(true)
    current.editor.end('Session ended')
    resolveSave({ status: 204 })
    expect(await pending).toBe(false)
    expect(document.getElementById('one').textContent).toBe('Identical translation')
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Unsaved translation"]').value).toBe('Pending save')
    expect(get).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('warns before unloading with unsaved changes and removes that warning on exit', async () => {
    const remove = jest.spyOn(window, 'removeEventListener')
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    input('Before navigation')
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    current.editor.end('Navigated')
    expect(remove).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    const afterExit = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(afterExit)
    expect(afterExit.defaultPrevented).toBe(false)
  })

  it('preserves inline elements and handlers, and rejects broken inline marker edits before previewing or saving', async () => {
    document.body.innerHTML = '<p id="one">Hello <strong style="display:inline">world</strong>!</p>'
    const strong = document.querySelector('strong')
    const click = jest.fn()
    strong.addEventListener('click', click)
    jest.spyOn(strong, 'getBoundingClientRect').mockReturnValue({
      ...rect,
      x: rect.left,
      y: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => ({})
    })
    await current.editor.activate('code')
    current.translate(range => range.html)
    wrapper('one').click()
    await current.selection
    const id = strong.getAttribute('TMT-WTW-ID')
    expect(current.translator.selectSegmentInformation(wrapper('one')).originalHTML).toContain(`<g id="${id}">`)
    input(`Greetings <g id="${id}">friend</g>!`)
    expect(document.querySelector('.website-translator-visual-editor [role="alert"]').textContent).toBe('')
    expect(document.querySelector('strong')).toBe(strong)
    expect(strong.textContent).toBe('friend')
    expect(document.getElementById('one').textContent).toBe('Greetings friend!')
    strong.click()
    expect(click).toHaveBeenCalledTimes(1)
    for (const invalid of [
      '<g id="999">Invalid marker</g>',
      `<g id="${id}" onclick="unsafe()">Invalid attribute</g>`,
      `<g id="${id}"><![CDATA[Unsupported text node]]></g>`,
      `<!-- Invalid comment --><g id="${id}">Text</g>`
    ]) {
      input(invalid)
      expect(action('save').disabled).toBe(true)
      expect(await current.editor.saveConfirmed()).toBe(false)
      expect(document.getElementById('one').textContent).toBe('Greetings friend!')
    }
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('original <g> and <x> markers')
    current.editor.end('Closed')
    expect(document.getElementById('one').textContent).toBe('Hello world!')
    expect(document.querySelector('strong')).toBe(strong)
  })

  it('retains confirmed inline markup and handlers after discarding a subsequent edit and closing', async () => {
    document.body.innerHTML = '<p id="one">Hello <strong style="display:inline">world</strong>!</p>'
    const strong = document.querySelector('strong')
    const click = jest.fn()
    strong.addEventListener('click', click)
    jest.spyOn(strong, 'getBoundingClientRect').mockReturnValue({
      ...rect,
      x: rect.left,
      y: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => ({})
    })
    await current.editor.activate('code')
    current.translate(range => range.html)
    wrapper('one').click()
    await current.selection
    const id = strong.getAttribute('TMT-WTW-ID')
    const confirmed = `Greetings <g id="${id}">friend</g>!`
    input(confirmed)
    post.mockResolvedValueOnce({ status: 204 })
    get.mockResolvedValueOnce({ data: confirmedDetails(1, confirmed) })
    expect(await current.editor.saveConfirmed()).toBe(true)
    input(`Another <g id="${id}">edit</g>!`)
    action('discard').click()
    expect(document.getElementById('one').textContent).toBe('Greetings friend!')
    current.editor.end('Closed')
    expect(document.getElementById('one').textContent).toBe('Greetings friend!')
    expect(document.querySelector('strong')).toBe(strong)
    strong.click()
    expect(click).toHaveBeenCalledTimes(1)
  })

  it('does not overwrite host components or following content if the inline structure changes while editing', async () => {
    document.body.innerHTML = '<p id="one">Hello <strong style="display:inline">world</strong>!</p><p id="two">Following source</p>'
    const strong = document.querySelector('strong')
    jest.spyOn(strong, 'getBoundingClientRect').mockReturnValue({
      ...rect,
      x: rect.left,
      y: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => ({})
    })
    await current.editor.activate('code')
    current.translate(range => range.html)
    wrapper('one').click()
    await current.selection
    const id = strong.getAttribute('TMT-WTW-ID')
    input(`Edited <g id="${id}">text</g>!`)
    const replacement = document.createElement('button')
    replacement.textContent = 'Host component'
    strong.replaceWith(replacement)
    const changedContent = document.getElementById('one').textContent
    const followingContent = document.getElementById('two').textContent
    input(`Keep unsaved <g id="${id}">revision</g>!`)
    expect(action('save').disabled).toBe(true)
    expect(await current.editor.saveConfirmed()).toBe(false)
    expect(document.getElementById('one').textContent).toBe(changedContent)
    expect(document.getElementById('two').textContent).toBe(followingContent)
    current.editor.end('Session ended')
    expect(document.getElementById('one').querySelector('button')).toBe(replacement)
    expect(document.getElementById('two').textContent).toBe(followingContent)
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Reload the page')
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Unsaved translation"]').value).toBe(`Keep unsaved <g id="${id}">revision</g>!`)
    expect(current.editor.enabled).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each(['iframe', 'shadow root'])('previews and restores text in a same-origin %s', async container => {
    let root:HTMLElement | ShadowRoot
    if (container === 'iframe') {
      const frame = document.createElement('iframe')
      document.body.appendChild(frame)
      root = frame.contentDocument.body
    }
    else {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = host.attachShadow({ mode: 'open' })
    }
    root.innerHTML = '<p>Nested source</p>'
    await current.editor.activate('code')
    current.translate()
    root.querySelector<HTMLElement>('tmt-wtw-raw-txt').click()
    await current.selection
    input('Nested preview')
    expect(root.querySelector('p').textContent).toBe('Nested preview')
    current.editor.end('Closed')
    expect(root.querySelector('p').textContent).toBe('Identical translation')
  })

  it('leaves standalone inline content and its existing text wrappers untouched during preview and restore', async () => {
    document.body.innerHTML = '<p id="one">Hello <span translate="no" style="display:inline"><tmt-wtw-raw-txt>Frozen text</tmt-wtw-raw-txt></span>!</p>'
    const frozen = document.querySelector('span')
    const originalWrapper = frozen.firstElementChild
    const click = jest.fn()
    originalWrapper.addEventListener('click', click)
    await current.editor.activate('code')
    current.translate(range => range.html)
    wrapper('one').click()
    await current.selection
    const id = frozen.getAttribute('TMT-WTW-ID')
    const accepted = document.getElementById('one').textContent
    input(`Changed <x id="${id}"/>!`)
    expect(frozen.firstElementChild).toBe(originalWrapper)
    expect(document.getElementById('one').textContent).toBe('Changed Frozen text!')
    originalWrapper.dispatchEvent(new MouseEvent('click'))
    expect(click).toHaveBeenCalledTimes(1)
    input(`Again <x id="${id}"/>!`)
    expect(document.getElementById('one').textContent).toBe('Again Frozen text!')
    current.editor.end('Closed')
    expect(frozen.firstElementChild).toBe(originalWrapper)
    expect(document.getElementById('one').textContent).toBe(accepted)
  })

  it('does not intercept normal page interaction without an editor session', () => {
    current.translate()
    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true
    })
    wrapper('one').dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    expect(wrapper('one').hasAttribute('tabindex')).toBe(false)
    expect(document.querySelector('[data-wt-editor-highlight]')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  it('highlights on hover and keeps the selected range after pointer leave', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').dispatchEvent(new MouseEvent('mouseenter'))
    jest.advanceTimersByTime(20)
    expect(document.querySelector('[data-wt-editor-highlight="hover"]')).not.toBeNull()
    wrapper('one').click()
    wrapper('one').dispatchEvent(new MouseEvent('mouseleave'))
    jest.advanceTimersByTime(20)
    await current.selection
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).not.toBeNull()
    expect(document.querySelector('[data-wt-editor-highlight="hover"]')).toBeNull()
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Accepted 1')
  })

  it('maps identical rendered text by source segment ID and ignores stale details', async () => {
    let resolveFirst:(value:unknown) => void
    get.mockImplementation((url:string) => url.endsWith('/1')
      ? new Promise(resolve => {
          resolveFirst = resolve
        })
      : Promise.resolve({ data: details(2) }))
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    const firstRequest = current.selection
    wrapper('two').click()
    await current.selection
    resolveFirst({ data: details(1) })
    await firstRequest
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Accepted 2')
    expect(document.querySelector('.website-translator-visual-editor').textContent).not.toContain('Accepted 1')
    expect(get.mock.calls.map(call => call[0])).toEqual([
      expect.stringContaining('/segments/1'), expect.stringContaining('/segments/2')
    ])
  })

  it('clears selection and details when unrelated content is clicked, even if propagation stops', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    jest.advanceTimersByTime(20)
    const emit = jest.spyOn(document, 'dispatchEvent')
    const unrelated = document.createElement('button')
    unrelated.addEventListener('click', event => event.stopPropagation())
    document.body.appendChild(unrelated)
    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true
    })
    unrelated.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).toBeNull()
    expect(document.querySelector('.website-translator-visual-editor').textContent).not.toContain('Accepted 1')
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('click to select')
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'wt-editor-segment-selected',
      detail: null
    }))
  })

  it('keeps selection when clicking inside the inspector', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    jest.advanceTimersByTime(20)
    document.querySelector<HTMLElement>('.website-translator-visual-editor p').click()
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Accepted 1')
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).not.toBeNull()
  })

  it('does not restore stale details after clicking outside during a pending request', async () => {
    let resolveDetails:(value:unknown) => void
    get.mockImplementationOnce(() => new Promise(resolve => {
      resolveDetails = resolve
    }))
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    document.body.click()
    resolveDetails({ data: details(1) })
    await current.selection
    expect(document.querySelector('.website-translator-visual-editor').textContent).not.toContain('Accepted 1')
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('click to select')
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).toBeNull()
  })

  it('uses the composed click path to select text inside a shadow root', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<p>Shadow source</p>'
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    const clear = jest.spyOn(current.editor, 'clearSelection')
    const target = shadow.querySelector<HTMLElement>('tmt-wtw-raw-txt')
    target.dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      composed: true,
      cancelable: true
    }))
    await current.selection
    expect(clear).not.toHaveBeenCalled()
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Selected segment')
    shadow.querySelector('p').dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      composed: true
    }))
    expect(clear).toHaveBeenCalledTimes(1)
  })

  it('clears selection in an iframe added after translation has already finished', async () => {
    await current.editor.activate('code')
    current.translate()
    document.dispatchEvent(new Event('translation-finished'))
    await settle()
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    frame.contentDocument.body.innerHTML = '<button translate="no">Untranslated control</button>'
    await settle()
    wrapper('one').click()
    await current.selection
    frame.contentDocument.querySelector('button').click()
    expect(document.querySelector('.website-translator-visual-editor').textContent).not.toContain('Accepted 1')
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).toBeNull()
  })

  it.each(['shadow root', 'iframe'])('discovers a late iframe inside an existing %s', async (container) => {
    let parent:ShadowRoot | HTMLElement
    if (container === 'shadow root') {
      const host = document.createElement('div')
      document.body.appendChild(host)
      parent = host.attachShadow({ mode: 'open' })
    }
    else {
      const outerFrame = document.createElement('iframe')
      document.body.appendChild(outerFrame)
      parent = outerFrame.contentDocument.body
    }
    await current.editor.activate('code')
    current.translate()
    const frame = document.createElement('iframe')
    if (container === 'shadow root') {
      // jsdom does not create browsing contexts for iframes in shadow roots.
      jest.spyOn(frame, 'contentDocument', 'get').mockReturnValue(document.implementation.createHTMLDocument())
    }
    parent.appendChild(frame)
    frame.contentDocument.body.innerHTML = '<button translate="no">Nested control</button>'
    await settle()
    wrapper('one').click()
    await current.selection
    frame.contentDocument.querySelector('button').click()
    expect(document.querySelector('.website-translator-visual-editor').textContent).not.toContain('Accepted 1')
  })

  it('rebinds iframe listeners when loading a replacement document', async () => {
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const previousDocument = frame.contentDocument
    await current.editor.activate('code')
    current.translate()
    frame.src = 'about:blank'
    const replacementDocument = frame.contentDocument
    expect(replacementDocument).not.toBe(previousDocument)
    replacementDocument.body.innerHTML = '<button translate="no">Replacement control</button>'
    frame.dispatchEvent(new Event('load'))
    await settle()
    wrapper('one').click()
    await current.selection
    previousDocument.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Accepted 1')
    replacementDocument.querySelector('button').click()
    expect(document.querySelector('.website-translator-visual-editor').textContent).not.toContain('Accepted 1')
  })

  it('removes document and load listeners when an iframe is detached', async () => {
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const frameDocument = frame.contentDocument
    const removeLoad = jest.spyOn(frame, 'removeEventListener')
    await current.editor.activate('code')
    current.translate()
    frame.remove()
    await settle()
    wrapper('one').click()
    await current.selection
    frameDocument.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Accepted 1')
    expect(removeLoad).toHaveBeenCalledWith('load', expect.any(Function))
  })

  it('disconnects root observation and iframe listeners when editing ends', async () => {
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const removeLoad = jest.spyOn(frame, 'removeEventListener')
    const removeDocument = jest.spyOn(frame.contentDocument, 'removeEventListener')
    const disconnect = jest.spyOn(MutationObserver.prototype, 'disconnect')
    await current.editor.activate('code')
    const previousDisconnects = disconnect.mock.calls.length
    current.editor.end('Closed')
    expect(disconnect).toHaveBeenCalledTimes(previousDisconnects + 1)
    expect(removeLoad).toHaveBeenCalledWith('load', expect.any(Function))
    expect(removeDocument).toHaveBeenCalledWith('click', expect.any(Function), true)
    expect(removeDocument).toHaveBeenCalledWith('keydown', expect.any(Function))
  })

  it('clears old details when an invalid segment is selected with the keyboard', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    await current.selection
    document.querySelector('#two tmt-wtw-txt-e').remove()
    wrapper('two').dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true
    }))
    expect(document.querySelector('.website-translator-visual-editor').textContent).not.toContain('Accepted 1')
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('no source segment ID')
  })

  it('supports keyboard selection and Escape without following translated links', async () => {
    await current.editor.activate('code')
    current.translate()
    const target = wrapper('link')
    expect(target.tabIndex).toBe(0)
    target.focus()
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    target.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(true)
    jest.advanceTimersByTime(20)
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).not.toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).toBeNull()
    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true
    })
    target.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
  })

  it('loads an empty terminal page and still requests dynamic segment details', async () => {
    await current.editor.activate('code')
    current.translate()
    document.dispatchEvent(new Event('translation-finished'))
    await settle()
    expect(get.mock.calls[0][1].params).toEqual({
      from: 0,
      count: 100
    })
    wrapper('one').click()
    await current.selection
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Selected segment 1')
  })

  it('loads all pages without overlapping requests, reports the unique total, and keeps DOM segment IDs independent', async () => {
    get.mockResolvedValueOnce({
      data: {
        segments: [],
        hasMore: true,
        nextFrom: 100
      }
    })
      .mockResolvedValueOnce({
        data: {
          segments: [{ segmentId: 500 }, { segmentId: 600 }],
          hasMore: true,
          nextFrom: 300
        }
      })
      .mockResolvedValueOnce({
        data: {
          segments: [{ segmentId: 500 }, { segmentId: 700 }],
          hasMore: false,
          nextFrom: null
        }
      })
    const loading = jest.spyOn(VisualEditorService.prototype, 'getSegments')
    await current.editor.activate('code')
    current.translate()
    document.dispatchEvent(new Event('translation-finished'))
    document.dispatchEvent(new Event('translation-finished'))
    await loading.mock.results[0].value
    expect(loading).toHaveBeenCalledTimes(1)
    expect(get.mock.calls.map(call => call[1].params)).toEqual([
      {
        from: 0,
        count: 100
      }, {
        from: 100,
        count: 100
      }, {
        from: 300,
        count: 100
      }
    ])
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('3 editor records loaded')
    wrapper('one').click()
    await current.selection
    expect(get.mock.calls[3][0]).toContain('/visual-editor/segments/1')
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Accepted 1')
  })

  it.each(['close', 'language change'])('cancels pagination and ignores late responses after %s', async (action) => {
    let resolvePage:(value:unknown) => void
    get.mockResolvedValueOnce({
      data: {
        segments: [],
        hasMore: true,
        nextFrom: 100
      }
    })
      .mockImplementationOnce(() => new Promise(resolve => {
        resolvePage = resolve
      }))
    const loading = jest.spyOn(VisualEditorService.prototype, 'getSegments')
    await current.editor.activate('code')
    current.translate()
    document.dispatchEvent(new Event('translation-finished'))
    await settle()
    expect(get).toHaveBeenCalledTimes(2)
    const cancelled = expect(loading.mock.results[0].value).rejects.toHaveProperty('__CANCEL__', true)
    const panel = document.querySelector('.website-translator-visual-editor')
    if (action === 'close') panel.querySelector<HTMLButtonElement>('[aria-label="Close visual editor"]').click()
    else current.editor.languageChanged('en')
    const endMessage = panel.textContent
    expect(get.mock.calls[1][1].cancelToken.reason).toBeDefined()
    resolvePage({
      data: {
        segments: [{ segmentId: 500 }],
        hasMore: true,
        nextFrom: 200
      }
    })
    await cancelled
    await settle()
    expect(panel.textContent).toBe(endMessage)
    expect(current.editor.enabled).toBe(false)
    document.dispatchEvent(new Event('translation-finished'))
    expect(get).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('does not replace a session-end message with a late pagination failure', async () => {
    let rejectPage:(error:Error) => void
    get.mockImplementationOnce(() => new Promise((resolve, reject) => {
      rejectPage = reject
    }))
    const loading = jest.spyOn(VisualEditorService.prototype, 'getSegments')
    await current.editor.activate('code')
    document.dispatchEvent(new Event('translation-finished'))
    const failed = expect(loading.mock.results[0].value).rejects.toThrow('Old request failed')
    current.editor.languageChanged('en')
    rejectPage(new Error('Old request failed'))
    await failed
    await settle()
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('The language changed')
    expect(document.querySelector('.website-translator-visual-editor').textContent).not.toContain('Cannot load editor records')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('clears detached selections and stops intercepting content when the session expires', async () => {
    await current.editor.activate('code')
    current.translate()
    wrapper('one').click()
    jest.advanceTimersByTime(20)
    document.querySelector('#one').remove()
    jest.advanceTimersByTime(20)
    expect(document.querySelector('[data-wt-editor-highlight="selected"]')).toBeNull()
    jest.advanceTimersByTime(1800000)
    expect(current.editor.enabled).toBe(false)
    expect(wrapper('two').hasAttribute('tabindex')).toBe(false)
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('expired')
  })

  it('returns no segment for unrelated content or a removed end marker', () => {
    current.translate()
    const unrelated = document.createElement('span')
    document.querySelector('#one').appendChild(unrelated)
    expect(current.translator.selectSegmentInformation(unrelated)).toBeNull()
    document.querySelector('#two tmt-wtw-txt-e').remove()
    expect(current.translator.selectSegmentInformation(wrapper('two'))).toBeNull()
  })

  it('ends editing on authorization failure without retrying the code or exposing credentials', async () => {
    await current.editor.activate('code')
    current.translate()
    jest.spyOn(axios, 'isAxiosError').mockReturnValueOnce(true)
    get.mockRejectedValueOnce({ response: { status: 401 } })
    wrapper('one').click()
    await current.selection
    expect(current.editor.enabled).toBe(false)
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('new editor session')
    expect(document.body.textContent).not.toContain('editor-token')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('keeps failure visible and allows explicit segment-detail retry after a transient error', async () => {
    await current.editor.activate('code')
    current.translate()
    get.mockRejectedValueOnce(new Error('Network failed'))
    wrapper('one').click()
    await current.selection
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Select it again to retry')
    wrapper('one').click()
    await current.selection
    expect(document.querySelector('.website-translator-visual-editor').textContent).toContain('Accepted 1')
    expect(post).toHaveBeenCalledTimes(1)
  })
})
