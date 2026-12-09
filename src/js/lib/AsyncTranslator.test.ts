import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { BehaviorSubject } from 'rxjs'
import { TranslatableItemType } from '../enums/TranslatableItemType'
import { TranslationMode } from '../enums/TranslationMode'
import { TranslationPriority } from '../enums/TranslationPriority'
import { IPluginOptions } from '../interfaces/IPluginOptions'
import { ILocalizedLanguage } from '../interfaces/ILocalizedLanguage'
import { TranslationTextRange } from '../models/TranslationTextRange'
import { pluginOptions } from '../models/PluginOptions'
import localization from '../../localization/localization'
import WebsiteService from '../services/WebsiteService'
import AsyncTranslator from './AsyncTranslator'
import { DOMTranslation } from './DOMTranslation'
import TranslationCache from './TranslationCache'

const CRAWLER_COMPLETE_EVENT = 'wt-crawler-discovery-complete'
const TRANSLATION_FINISHED_EVENT = 'translation-finished'

function deferred<T> () {
  let resolveDeferred: (value: T) => void
  let rejectDeferred: (reason?: any) => void
  const promise = new Promise<T>((resolve, reject) => {
    resolveDeferred = resolve
    rejectDeferred = reject
  })

  return {
    promise,
    reject: rejectDeferred,
    resolve: resolveDeferred
  }
}

function createRange (
  text: string,
  type = TranslatableItemType.ELEMENT,
  tagName = 'p'
) {
  const element = document.createElement(tagName)
  element.textContent = text
  document.body.appendChild(element)

  const range = new TranslationTextRange()
  range.element = element
  range.html = text
  range.type = type
  range.attributes = []

  return range
}

async function createHarness (mode: TranslationMode, excludedTexts:string[] = []) {
  const ready = deferred<void>()
  let onDiscovered: (items: TranslationTextRange[], priority: TranslationPriority) => void
  let onDiscoveryCompleted: () => void
  const options: IPluginOptions = {
    ...pluginOptions,
    translation: {
      ...pluginOptions.translation,
      mode
    }
  }
  const service: any = {
    getSegmentExclusions: jest.fn(async () => ({
      pageUrl: window.location.origin + window.location.pathname,
      targetLanguage: 'lv',
      texts: excludedTexts.map(text => ({
        text,
        textId: 'opaque-server-identity'
      }))
    })),
    reportWordCountPage: jest.fn(),
    translate: jest.fn()
  }
  const domTranslator = {
    applySeo: jest.fn(),
    applyTranslationToElement: jest.fn((range: TranslationTextRange, source: string, translated: string) => {
      range.element.textContent = translated
    }),
    applyUrlLocalization: jest.fn(),
    prepareDOM: jest.fn((
      language: string,
      discovered: (items: TranslationTextRange[], priority: TranslationPriority) => void,
      completed: () => void
    ) => {
      onDiscovered = discovered
      onDiscoveryCompleted = completed
      ready.resolve()
    }),
    restoreDOM: jest.fn(),
    setLanguage: jest.fn()
  }
  const processedTranslations = new Map()
  const cache = new TranslationCache()
  const onError = jest.fn()
  const translator = new AsyncTranslator(
    service as unknown as WebsiteService,
    options,
    domTranslator as unknown as DOMTranslation,
    jest.fn(),
    onError,
    cache,
    new BehaviorSubject<ILocalizedLanguage>(localization.en)
  )

  translator.translate('lv', processedTranslations, [])
  await ready.promise

  return {
    cancel: () => translator.cancel(),
    translator,
    cache,
    onError,
    completeDiscovery: () => onDiscoveryCompleted(),
    discover: (ranges: TranslationTextRange[]) => onDiscovered(ranges, TranslationPriority.Text),
    domTranslator,
    navigate: () => translator.onNavigation(),
    processedTranslations,
    resetRoute: () => translator.resetRoute(),
    translateRoute: () => translator.translateRoute('lv', processedTranslations, []),
    service
  }
}

async function waitFor (condition: () => boolean) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (condition()) {
      return
    }
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  throw new Error('Condition was not met')
}

describe('AsyncTranslator crawler discovery completion', () => {
  let onCrawlerComplete: ReturnType<typeof jest.fn>
  let onTranslationFinished: ReturnType<typeof jest.fn>

  beforeEach(() => {
    document.body.innerHTML = ''
    onCrawlerComplete = jest.fn()
    onTranslationFinished = jest.fn()
    document.addEventListener(CRAWLER_COMPLETE_EVENT, onCrawlerComplete)
    document.addEventListener(TRANSLATION_FINISHED_EVENT, onTranslationFinished)
  })

  afterEach(() => {
    document.removeEventListener(CRAWLER_COMPLETE_EVENT, onCrawlerComplete)
    document.removeEventListener(TRANSLATION_FINISHED_EVENT, onTranslationFinished)
    document.body.innerHTML = ''
  })

  it('loads the scoped list before preparing any translation ranges', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    expect(harness.service.getSegmentExclusions).toHaveBeenCalledWith(
      window.location.href, 'lv', expect.anything()
    )
    expect(harness.service.getSegmentExclusions.mock.invocationCallOrder[0])
      .toBeLessThan(harness.domTranslator.prepareDOM.mock.invocationCallOrder[0])
  })

  it('does not request exclusions in the pre-existing word-count flow', async () => {
    const harness = await createHarness(TranslationMode.WORD_COUNT)
    expect(harness.service.getSegmentExclusions).not.toHaveBeenCalled()
  })

  it('bypasses accepted cache entries while exclusions exist and delegates every variant to the backend', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH, ['welcome home'])
    const sources = [' Welcome HOME ', 'welcome home', 'WELCOME HOME']
    const ranges = sources.map(source => createRange(source))
    sources.forEach(source => harness.cache.set(`0||${source.trim()}`, 'lv', {
      translation: 'Cached translation',
      segmentId: 42
    }))
    harness.service.translate.mockImplementation(async items => items.map(item => ({
      translation: item.text,
      segmentId: 0
    })))
    harness.discover(ranges)
    harness.completeDiscovery()
    await waitFor(() => onCrawlerComplete.mock.calls.length === 1)
    expect(harness.service.translate.mock.calls[0][0].map(item => item.text)).toEqual(sources)
    expect(ranges.map(range => range.element.textContent)).toEqual(sources)
    expect(harness.domTranslator.applyTranslationToElement).not.toHaveBeenCalled()
    expect(harness.domTranslator.setLanguage).not.toHaveBeenCalled()
    expect(harness.processedTranslations.size).toBe(0)
    expect(harness.cache.get('0||welcome home', 'lv').translation).toBe('Cached translation')
  })

  it('never stores backend zero-ID decisions as translations or reuses an old zero-ID cache entry', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    harness.cache.set('0||Original', 'lv', {
      translation: 'Original',
      segmentId: 0
    })
    harness.service.translate.mockResolvedValueOnce([{
      translation: 'Original',
      segmentId: 0
    }])
    const range = createRange('Original')
    harness.discover([range])
    harness.completeDiscovery()
    await waitFor(() => onCrawlerComplete.mock.calls.length === 1)
    expect(harness.service.translate).toHaveBeenCalledTimes(1)
    expect(harness.domTranslator.applyTranslationToElement).not.toHaveBeenCalled()

    harness.service.translate.mockResolvedValueOnce([{
      translation: 'Translated again',
      segmentId: 5
    }])
    await harness.translateRoute()
    const included = createRange('Original')
    harness.discover([included])
    harness.completeDiscovery()
    await waitFor(() => included.element.textContent === 'Translated again')
    expect(harness.service.translate).toHaveBeenCalledTimes(2)
  })

  it('does not cache a newly excluded response, allowing inclusion on a later execution', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    harness.service.translate.mockResolvedValueOnce([{
      translation: 'Original',
      segmentId: 0
    }])
    harness.discover([createRange('Original')])
    harness.completeDiscovery()
    await waitFor(() => onCrawlerComplete.mock.calls.length === 1)
    expect(harness.cache.get('0||Original', 'lv')).toBeUndefined()
  })

  it('keeps excluded content original on a new page execution and resumes cached translation after inclusion', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    harness.service.translate.mockResolvedValueOnce([{
      translation: 'Accepted translation',
      segmentId: 42
    }])
    const initial = createRange('Original')
    harness.discover([initial])
    harness.completeDiscovery()
    await waitFor(() => initial.element.textContent === 'Accepted translation')
    initial.element.remove()

    harness.service.getSegmentExclusions.mockResolvedValueOnce({
      texts: [{
        text: 'Original',
        textId: 'server-identity'
      }]
    })
    harness.service.translate.mockResolvedValueOnce([{
      translation: 'Original',
      segmentId: 0
    }])
    await harness.translateRoute()
    const excluded = createRange('Original')
    harness.discover([excluded])
    harness.completeDiscovery()
    await waitFor(() => onCrawlerComplete.mock.calls.length === 2)
    expect(excluded.element.textContent).toBe('Original')
    expect(harness.service.translate).toHaveBeenCalledTimes(2)
    excluded.element.remove()

    harness.service.getSegmentExclusions.mockResolvedValueOnce({ texts: [] })
    await harness.translateRoute()
    const included = createRange('Original')
    harness.discover([included])
    harness.completeDiscovery()
    await waitFor(() => included.element.textContent === 'Accepted translation')
    expect(harness.service.translate).toHaveBeenCalledTimes(2)
    expect(harness.service.getSegmentExclusions).toHaveBeenCalledTimes(3)
  })

  it('suppresses a pending translation after an exclusion refresh restarts the execution', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    const pending = deferred<any[]>()
    harness.service.translate.mockReturnValueOnce(pending.promise)
    const oldRange = createRange('Original')
    harness.discover([oldRange])
    harness.completeDiscovery()
    await waitFor(() => harness.service.translate.mock.calls.length === 1)
    harness.service.getSegmentExclusions.mockResolvedValueOnce({
      texts: [{
        text: 'Original',
        textId: 'server-id'
      }]
    })
    const refresh = harness.translator.refreshExclusions('lv', harness.processedTranslations, [])
    await waitFor(() => harness.domTranslator.prepareDOM.mock.calls.length === 2)
    pending.resolve([{
      translation: 'Late translation',
      segmentId: 7
    }])
    await refresh
    expect(oldRange.element.textContent).toBe('Original')
    expect(harness.cache.get('0||Original', 'lv')).toBeUndefined()
    expect(harness.domTranslator.applyTranslationToElement).not.toHaveBeenCalled()
  })

  it('rejects exclusion-load failures without starting translation or assuming an empty list', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    harness.service.getSegmentExclusions.mockRejectedValueOnce(new Error('Unavailable'))
    await expect(harness.translator.refreshExclusions('lv', harness.processedTranslations, []))
      .rejects.toThrow('Unavailable')
    expect(harness.domTranslator.prepareDOM).toHaveBeenCalledTimes(1)
    expect(harness.onError).toHaveBeenCalledWith(expect.objectContaining({
      ErrorMessage: expect.stringContaining('Cannot load text exclusions')
    }))
    expect(harness.service.translate).not.toHaveBeenCalled()
  })

  it('ignores a late exclusion load after navigation', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    const pending = deferred<any>()
    harness.service.getSegmentExclusions.mockReturnValueOnce(pending.promise)
    const refresh = harness.translator.refreshExclusions('lv', harness.processedTranslations, [])
    harness.navigate()
    pending.resolve({
      texts: [{
        text: 'Original',
        textId: 'server-id'
      }]
    })
    await refresh
    expect(harness.domTranslator.prepareDOM).toHaveBeenCalledTimes(1)
    expect(harness.service.translate).not.toHaveBeenCalled()
  })

  it('ignores an old exclusion response after changing target language', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    const pending = deferred<any>()
    harness.service.getSegmentExclusions.mockReturnValueOnce(pending.promise)
    const old = harness.translator.refreshExclusions('lv', harness.processedTranslations, [])
    await harness.translator.refreshExclusions('et', harness.processedTranslations, [])
    harness.cache.set('0||Original', 'et', {
      translation: 'Cached Estonian',
      segmentId: 8
    })
    pending.resolve({
      texts: [{
        text: 'Original',
        textId: 'server-id'
      }]
    })
    await old
    const range = createRange('Original')
    harness.discover([range])
    harness.completeDiscovery()
    await waitFor(() => range.element.textContent === 'Cached Estonian')
    expect(harness.service.translate).not.toHaveBeenCalled()
    expect(harness.service.getSegmentExclusions.mock.calls.map(call => call[1])).toEqual(['lv', 'lv', 'et'])
  })

  it('respects zero-ID exclusions for small dynamically discovered batches', async () => {
    jest.useFakeTimers()
    const harness = await createHarness(TranslationMode.CHUNKED, ['Dynamic source'])
    harness.cache.set('0||Dynamic source', 'lv', {
      translation: 'Cached',
      segmentId: 9
    })
    harness.service.translate.mockResolvedValueOnce([{
      translation: 'Dynamic source',
      segmentId: 0
    }])
    const range = createRange('Dynamic source')
    harness.discover([range])
    jest.advanceTimersByTime(5000)
    jest.useRealTimers()
    await waitFor(() => harness.service.translate.mock.calls.length === 1)
    await Promise.resolve()
    expect(range.element.textContent).toBe('Dynamic source')
    expect(harness.domTranslator.applyTranslationToElement).not.toHaveBeenCalled()
  })

  it('fires after the delayed API response is inserted into the DOM', async () => {
    const response = deferred<any[]>()
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    const range = createRange('Delayed content')
    let dispatchedEvent: Event
    document.addEventListener(CRAWLER_COMPLETE_EVENT, event => {
      dispatchedEvent = event
    }, {
      once: true
    })
    harness.service.translate.mockReturnValue(response.promise)

    harness.discover([range])
    harness.completeDiscovery()

    expect(onCrawlerComplete).not.toHaveBeenCalled()
    expect(range.element.textContent).toBe('Delayed content')

    response.resolve([{
      translation: 'Aizkavēts saturs',
      segmentId: 1
    }])
    await waitFor(() => onCrawlerComplete.mock.calls.length === 1)

    expect(range.element.textContent).toBe('Aizkavēts saturs')
    expect(dispatchedEvent).toBeInstanceOf(CustomEvent)
    expect(onTranslationFinished).toHaveBeenCalledTimes(1)
  })

  it('fires once despite repeated DOM discovery callbacks', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    harness.service.translate.mockResolvedValue([
      {
        translation: 'Pirmais',
        segmentId: 1
      },
      {
        translation: 'Otrais',
        segmentId: 2
      }
    ])

    harness.discover([createRange('First')])
    harness.discover([createRange('Second')])
    harness.completeDiscovery()

    await waitFor(() => onCrawlerComplete.mock.calls.length === 1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onCrawlerComplete).toHaveBeenCalledTimes(1)
  })

  it('applies mixed SEO and DOM responses in source order in single-batch mode', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    const title = createRange('Products', TranslatableItemType.ELEMENT_SEO, 'title')
    const heading = createRange('Visible heading', TranslatableItemType.ELEMENT, 'h1')
    harness.service.translate.mockResolvedValue([
      {
        translation: 'Translated title',
        segmentId: 101
      },
      {
        translation: 'Translated heading',
        segmentId: 201
      }
    ])

    harness.discover([title, heading])
    harness.completeDiscovery()

    await waitFor(() => onCrawlerComplete.mock.calls.length === 1)

    expect(harness.service.translate).toHaveBeenCalledTimes(1)
    expect(harness.service.translate.mock.calls[0][0].map(item => item.type)).toEqual([
      TranslatableItemType.ELEMENT_SEO,
      TranslatableItemType.ELEMENT
    ])
    expect(title.element.textContent).toBe('Translated title')
    expect(heading.element.textContent).toBe('Translated heading')
  })

  it('fires in word-count mode only after reporting completes', async () => {
    const response = deferred<void>()
    const harness = await createHarness(TranslationMode.WORD_COUNT)
    harness.service.reportWordCountPage.mockReturnValue(response.promise)

    harness.discover([createRange('Count these words')])
    harness.completeDiscovery()
    expect(onCrawlerComplete).not.toHaveBeenCalled()

    response.resolve()
    await waitFor(() => onCrawlerComplete.mock.calls.length === 1)
    expect(onCrawlerComplete).toHaveBeenCalledTimes(1)
  })

  it('does not fire when the API request fails', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    harness.service.translate.mockRejectedValue({
      response: {
        status: 404
      }
    })

    harness.discover([createRange('Failure')])
    harness.completeDiscovery()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(onCrawlerComplete).not.toHaveBeenCalled()
  })

  it('does not modify the DOM or fire completion after navigation invalidates the execution', async () => {
    const response = deferred<any[]>()
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    const range = createRange('Cancelled')
    harness.service.translate.mockReturnValue(response.promise)

    harness.discover([range])
    harness.completeDiscovery()
    harness.navigate()
    response.resolve([{
      translation: 'Atcelts',
      segmentId: 1
    }])
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(range.element.textContent).toBe('Cancelled')
    expect(onCrawlerComplete).not.toHaveBeenCalled()
  })

  it('does not start queued batches after navigation invalidates the execution', async () => {
    const response = deferred<any[]>()
    const harness = await createHarness(TranslationMode.CHUNKED)
    const ranges = Array.from({ length: 41 }, (_, index) => createRange(`Item ${index}`))
    harness.service.translate.mockReturnValue(response.promise)

    harness.discover(ranges)
    await waitFor(() => harness.service.translate.mock.calls.length === 1)
    harness.navigate()
    response.resolve(Array.from({ length: 40 }, (_, index) => ({
      translation: `Translated ${index}`,
      segmentId: index
    })))
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(harness.service.translate).toHaveBeenCalledTimes(1)
    expect(ranges.every((range, index) => range.element.textContent === `Item ${index}`)).toBe(true)
  })

  it('does not flush delayed text after navigation invalidates the execution', async () => {
    jest.useFakeTimers()
    const harness = await createHarness(TranslationMode.CHUNKED)
    const range = createRange('Pending text')
    harness.service.translate.mockResolvedValue([{
      translation: 'Gaidošs teksts',
      segmentId: 1
    }])

    harness.discover([range])
    harness.navigate()
    jest.advanceTimersByTime(5000)

    expect(harness.service.translate).not.toHaveBeenCalled()
    expect(range.element.textContent).toBe('Pending text')
    jest.useRealTimers()
  })

  it('flushes and translates small dynamic discoveries after inactivity', async () => {
    jest.useFakeTimers()
    const harness = await createHarness(TranslationMode.CHUNKED)
    const range = createRange('Dynamic text')
    harness.service.translate.mockResolvedValue([{
      translation: 'Dinamisks teksts',
      segmentId: 1
    }])

    harness.discover([range])
    expect(harness.service.translate).not.toHaveBeenCalled()

    jest.advanceTimersByTime(5000)
    jest.useRealTimers()
    await waitFor(() => range.element.textContent === 'Dinamisks teksts')

    expect(harness.service.translate).toHaveBeenCalledTimes(1)
    expect(range.element.textContent).toBe('Dinamisks teksts')
  })

  it('removes detached processed translation mappings during discovery', async () => {
    const harness = await createHarness(TranslationMode.CHUNKED)
    const detachedElement = document.createElement('p')
    const connectedElement = document.createElement('p')
    document.body.appendChild(connectedElement)
    harness.processedTranslations.set('detached', {
      element: detachedElement
    })
    harness.processedTranslations.set('connected', {
      element: connectedElement
    })

    harness.discover([])

    expect([...harness.processedTranslations.keys()]).toEqual(['connected'])
  })

  it('restores and reprocesses a new route while reusing cached translations', async () => {
    const harness = await createHarness(TranslationMode.SINGLE_BATCH)
    const firstRouteRange = createRange('Shared route content')
    harness.service.translate.mockResolvedValue([{
      translation: 'Kopīgs maršruta saturs',
      segmentId: 1
    }])

    harness.discover([firstRouteRange])
    harness.completeDiscovery()
    await waitFor(() => firstRouteRange.element.textContent === 'Kopīgs maršruta saturs')
    expect(harness.service.translate).toHaveBeenCalledTimes(1)

    firstRouteRange.element.remove()
    const secondRouteRange = createRange('Shared route content')
    const routeTranslation = harness.translateRoute()
    expect(harness.domTranslator.prepareDOM).toHaveBeenCalledTimes(1)
    await routeTranslation
    harness.discover([secondRouteRange])
    harness.completeDiscovery()
    await waitFor(() => secondRouteRange.element.textContent === 'Kopīgs maršruta saturs')

    expect(harness.domTranslator.restoreDOM).toHaveBeenCalledTimes(2)
    expect(harness.domTranslator.prepareDOM).toHaveBeenCalledTimes(2)
    expect(harness.service.translate).toHaveBeenCalledTimes(1)
    expect(harness.domTranslator.applyTranslationToElement).toHaveBeenLastCalledWith(
      secondRouteRange, expect.any(String), 'Kopīgs maršruta saturs', 1
    )
  })

  it('invalidates and restores a route when widget translation should not restart', async () => {
    const harness = await createHarness(TranslationMode.CHUNKED)

    harness.resetRoute()

    expect(harness.domTranslator.restoreDOM).toHaveBeenCalledTimes(2)
    expect(harness.domTranslator.prepareDOM).toHaveBeenCalledTimes(1)
  })
})
