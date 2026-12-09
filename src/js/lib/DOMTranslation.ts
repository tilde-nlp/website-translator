// TODO: multilevel iframe translation. do we need it?
// TODO: restore dom markers if translation fails?
// TODO: text markers can be raw text wrappers to minimize new DOM node count by wtw
// TODO: fix iframe popup when contents are long and scrollable. Popup snaps to content start.

import { DOMExtensions } from './DOMExtensions'
import { ITranslationAttribute } from '../interfaces/ITranslationAttribute'
import { TranslationAttributeCandidates } from './TranslationAttributeCandidates'
import { skipElements } from './SkipElements'
import { TranslationTextRange } from '../models/TranslationTextRange'
import { Logger } from '../Logger'
import { IPluginOptions } from '../interfaces/IPluginOptions'
import { SearchEngineOptimization } from './SearchEngineOptimization'
import { ISegmentInfo } from '../interfaces/ISegmentInfo'
import { TranslatableItemType } from '../enums/TranslatableItemType'
import { ITranslatedSegment } from '../interfaces/ITranslatedSegment'
import { TranslatableTagNameType } from '../enums/TranslatableTagNameType'
import { TranslationElementMode } from '../enums/TranslationElementMode'
import { TranslationElementCandidates } from './TranslationElementCandidates'
import IAttributeCandidate from '../interfaces/IAttributeCandidate'
import { TranslationPriority } from '../enums/TranslationPriority'
import { PausableMutationObserver } from './PausableMutationObserver'
import { TranslationMode } from '../enums/TranslationMode'
import { DEFAULT_DYNAMIC_CONTENT_DISCOVERY_DELAY_MS } from '../models/PluginOptions'

const WEBSITE_TRANSLATOR_PREFIX = 'TMT-WTW'

const ATTR_ELEMENT_ID = `${WEBSITE_TRANSLATOR_PREFIX}-ID`
const ATTR_PREFIX = `${WEBSITE_TRANSLATOR_PREFIX}-attr-original-`

const RAW_TEXT_NODE_WRAPPER_TAG = `${WEBSITE_TRANSLATOR_PREFIX}-RAW-TXT`

const TEXT_MARKER_START_TAG = `${WEBSITE_TRANSLATOR_PREFIX}-TXT-S`
const TEXT_MARKER_END_TAG = `${WEBSITE_TRANSLATOR_PREFIX}-TXT-E`

const PREFETCH_VIEWPORTS_AHEAD = 3

export interface VisualEditorPreview {
  element:HTMLElement
  update:(text:string) => void
  confirm:(text:string) => void
  restore:() => void
}

class DOMTranslation {
  private translatedSegments: Map<Node, ITranslatedSegment>
  private translatableParentElements: Set<Node>
  private translatableAttributeElements: TranslationTextRange[]
  private translatableElementRanges: TranslationTextRange[]
  private markedNodesWithId: Set<HTMLElement>
  private translatableElements: Set<HTMLElement>
  private registredIframes: Map<HTMLElement, HTMLElement> = new Map<HTMLElement, HTMLElement>()
  private registeredIframeLoadElements: Set<HTMLIFrameElement> = new Set<HTMLIFrameElement>()

  private onTranslationEnter: EventListenerOrEventListenerObject
  private onTranslationLeave: EventListenerOrEventListenerObject
  private onTranslationItemsDiscovered: (items: Array<TranslationTextRange>, priority: TranslationPriority)=>void
  private onSingleBatchDiscoveryCompleted: (() => void) | null

  private logger:Logger
  private pluginOptions: IPluginOptions
  private seoTool:SearchEngineOptimization
  private seoLanguage: string | null
  private seoAvailableLocales: string[] | null

  private xmlSerializer: XMLSerializer

  private mutationObserver: PausableMutationObserver
  private onWindowScrollBound: () => void
  private singleBatchDiscoveryStopTimer: ReturnType<typeof setTimeout> | null
  private watchContentFrameHandle: number | null
  private isExecutionCurrent: (() => boolean) | null
  private visualEditorEnabled = false

  constructor (
    pluginOptions: IPluginOptions,
    onTranslationEnter: EventListenerOrEventListenerObject,
    onTranslationLeave: EventListenerOrEventListenerObject,

    seoTool: SearchEngineOptimization,
    private readonly onTranslationClick: EventListenerOrEventListenerObject = null
  ) {
    this.onTranslationEnter = onTranslationEnter
    this.onTranslationLeave = onTranslationLeave

    this.seoTool = seoTool
    this.seoLanguage = null
    this.seoAvailableLocales = null

    this.logger = new Logger(pluginOptions.debug, DOMTranslation.name)
    this.pluginOptions = pluginOptions
    this.xmlSerializer = new XMLSerializer()
    this.onWindowScrollBound = this.onWindowScroll.bind(this)
    this.singleBatchDiscoveryStopTimer = null
    this.watchContentFrameHandle = null
    this.onSingleBatchDiscoveryCompleted = null
    this.isExecutionCurrent = null

    this.mutationObserver = new PausableMutationObserver(this.pluginOptions, this.onMutationObserved.bind(this))
  }

  /**
   * Restore dom in original state
   */
  public restoreDOM () {
    this.mutationObserver.stop()
    this.mutationObserver.clearRoots()
    window.removeEventListener('scroll', this.onWindowScrollBound)
    for (const iframe of this.registeredIframeLoadElements) {
      iframe.removeEventListener('load', this.onIframeLoad)
    }
    this.registeredIframeLoadElements.clear()
    this.registredIframes.clear()
    if (this.watchContentFrameHandle !== null) {
      cancelAnimationFrame(this.watchContentFrameHandle)
      this.watchContentFrameHandle = null
    }
    if (this.singleBatchDiscoveryStopTimer) {
      clearTimeout(this.singleBatchDiscoveryStopTimer)
      this.singleBatchDiscoveryStopTimer = null
    }
    this.onSingleBatchDiscoveryCompleted = null
    this.isExecutionCurrent = null

    this.restorePartialDocument()
    this.clearTranslationState()
  }

  /**
   * Translate page
   * @param targetLanguage
   * @param onTranslationItemsDiscovered
   */
  public prepareDOM (
    targetLanguage: string,
    onTranslationItemsDiscovered: (items: Array<TranslationTextRange>, priority:TranslationPriority)=>void,
    onSingleBatchDiscoveryCompleted: (() => void) | null = null,
    isExecutionCurrent: (() => boolean) | null = null
  ) {
    this.onTranslationItemsDiscovered = onTranslationItemsDiscovered
    this.onSingleBatchDiscoveryCompleted = onSingleBatchDiscoveryCompleted
    this.isExecutionCurrent = isExecutionCurrent
    this.markedNodesWithId = new Set<HTMLElement>()

    this.translatedSegments = new Map<Node, ITranslatedSegment>()
    this.translatableParentElements = new Set<Node>()
    this.translatableAttributeElements = []
    this.translatableElementRanges = []
    this.translatableElements = new Set<HTMLElement>()
    if (this.watchContentFrameHandle !== null) {
      cancelAnimationFrame(this.watchContentFrameHandle)
      this.watchContentFrameHandle = null
    }
    if (this.singleBatchDiscoveryStopTimer) {
      clearTimeout(this.singleBatchDiscoveryStopTimer)
      this.singleBatchDiscoveryStopTimer = null
    }

    this.translateMetadata()
    this.watchTransaltableContent()
    window.addEventListener('scroll', this.onWindowScrollBound, { passive: true })

    this.mutationObserver.start()
  }

  private onWindowScroll () {
    this.scheduleWatchTranslatableContent()
  }

  private scheduleWatchTranslatableContent () {
    if (this.watchContentFrameHandle !== null) {
      return
    }

    const isExecutionCurrent = this.isExecutionCurrent
    this.watchContentFrameHandle = requestAnimationFrame(() => {
      this.watchContentFrameHandle = null
      if (isExecutionCurrent !== this.isExecutionCurrent ||
        (isExecutionCurrent && !isExecutionCurrent())) {
        return
      }
      this.watchTransaltableContent()
    })
  }

  private onIframeLoad = (event: Event) => {
    const iframe = event.currentTarget as HTMLIFrameElement

    for (const [documentElement, registeredIframe] of this.registredIframes) {
      if (registeredIframe === iframe) {
        this.registredIframes.delete(documentElement)
      }
    }

    this.scheduleWatchTranslatableContent()
  }

  private registerIframeLoad (iframe: HTMLIFrameElement) {
    if (!this.registeredIframeLoadElements.has(iframe)) {
      iframe.addEventListener('load', this.onIframeLoad)
      this.registeredIframeLoadElements.add(iframe)
    }
  }

  private registerAddedIframeLoads (node: Node) {
    if (node.nodeName.toLowerCase() === 'iframe') {
      this.registerIframeLoad(node as HTMLIFrameElement)
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as HTMLElement
      element.querySelectorAll('iframe').forEach(iframe => this.registerIframeLoad(iframe))
    }
  }

  /**
   * Set the translated language
   * @param element
   */
  public setLanguage (element:HTMLElement, targetLanguage:string) {
    this.mutationObserver.usingPause(() => {
      const langElement = DOMExtensions.closestLanguageElement(element)
      if (langElement) {
        const translatableAttributeName = this.getTranslationOriginalAttribute('lang')
        if (langElement.getAttribute(translatableAttributeName) === null) {
          const originalLanguage = langElement.getAttribute('lang')
          langElement.setAttribute('lang', targetLanguage)
          langElement.setAttribute(translatableAttributeName, originalLanguage)
        }
      }
    })
  }

  /**
   * Get original and translated sentence from focused element
   *
   * @param {HTMLELement} focusedElement
   */
  public selectSegmentInformation (focusedElement:HTMLElement): ISegmentInfo {
    let currentElement:HTMLElement = focusedElement
    let translationStartMarker: HTMLElement = null
    let translationEndMarker: HTMLElement
    let startMarkerFound = false

    // Find start marker from focused raw text node
    while (currentElement !== null && !startMarkerFound) {
      let sibling = currentElement
      while (sibling !== null && !startMarkerFound) {
        if (sibling.nodeName === TEXT_MARKER_END_TAG) {
          return null
        }
        if (sibling.nodeName === TEXT_MARKER_START_TAG) {
          startMarkerFound = true
          translationStartMarker = sibling
        }
        sibling = sibling.previousElementSibling as HTMLElement
      }
      currentElement = currentElement.parentElement
    }

    if (translationStartMarker === null) {
      return null
    }
    else {
      for (translationEndMarker = translationStartMarker; translationEndMarker;) {
        if (translationEndMarker.nodeName === TEXT_MARKER_END_TAG) {
          break
        }

        translationEndMarker = translationEndMarker.nextSibling as HTMLElement
      }

      const translatedSegment = this.translatedSegments?.get(translationStartMarker)

      if (!translatedSegment || !translationEndMarker) {
        return null
      }

      const originalHTML = DOMExtensions.stringToElement(translatedSegment.source)
      const range = focusedElement.ownerDocument.createRange()
      range.setStartBefore(translationStartMarker)
      range.setEndAfter(translationEndMarker)

      const result: ISegmentInfo = {
        segmentId: translatedSegment.segmentId,
        originalText: originalHTML.textContent,
        originalHTML: translatedSegment.source,
        translatedHTML: translatedSegment.translation,
        translatedRange: range
      }
      return result
    }
  }

  public setVisualEditorEnabled (enabled:boolean) {
    this.visualEditorEnabled = enabled
    DOMExtensions.selectObservableRoots().forEach(root => {
      root.querySelectorAll<HTMLElement>(RAW_TEXT_NODE_WRAPPER_TAG).forEach(wrapper => {
        this.configureEditorWrapper(wrapper)
      })
    })
  }

  public createVisualEditorPreview (segment:ISegmentInfo):VisualEditorPreview {
    const range = segment.translatedRange
    const start = range.startContainer.childNodes[range.startOffset] as HTMLElement
    const end = range.endContainer.childNodes[range.endOffset - 1] as HTMLElement
    const record = this.translatedSegments?.get(start)
    if (!start || !end || start.parentNode !== end.parentNode || start.nodeName !== TEXT_MARKER_START_TAG ||
      end.nodeName !== TEXT_MARKER_END_TAG || !record || record.segmentId !== segment.segmentId) {
      throw new Error('The selected segment is no longer available. Select it again.')
    }
    const source = DOMExtensions.stringToElement(record.source)
    const expectedTags = [...source.querySelectorAll('g, x')]
    const standaloneIds = new Set(expectedTags.filter(tag => tag.localName === 'x').map(tag => tag.getAttribute('id')))
    const tagNames = new Map(expectedTags.map(tag => [tag.getAttribute('id'), tag.localName]))
    const inlineNodes = new Map<string, { element:Element; parent:Node | null }>()
    const serialize = (node:Node):string => {
      if (node.nodeType === Node.TEXT_NODE) return this.serializeTextToXML(node.textContent)
      if (node.nodeType === Node.COMMENT_NODE) return ''
      if (node.nodeType !== Node.ELEMENT_NODE) throw new Error('The selected segment contains unsupported content.')
      const element = node as Element
      if (element.nodeName === RAW_TEXT_NODE_WRAPPER_TAG) return [...element.childNodes].map(serialize).join('')
      const id = element.getAttribute(ATTR_ELEMENT_ID)
      const tag = tagNames.get(id)
      if (!tag) throw new Error('The selected segment structure changed. Translate the page again before editing it.')
      if (inlineNodes.has(id)) throw new Error('The selected segment contains duplicate inline IDs.')
      inlineNodes.set(id, {
        element,
        parent: element.parentNode
      })
      return tag === 'x'
        ? `<x id="${id}"/>`
        : `<g id="${id}">${[...element.childNodes].map(serialize).join('')}</g>`
    }
    let acceptedMarkup = ''
    for (let node = start.nextSibling; node && node !== end; node = node.nextSibling) acceptedMarkup += serialize(node)
    if (inlineNodes.size !== expectedTags.length) throw new Error('The selected segment structure changed. Translate the page again before editing it.')
    const structureMatches = () => {
      const visited = new Set<string>()
      const matches = (node:Node):boolean => {
        if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.COMMENT_NODE) return true
        if (node.nodeType !== Node.ELEMENT_NODE) return false
        const element = node as Element
        if (element.nodeName === RAW_TEXT_NODE_WRAPPER_TAG) return [...element.childNodes].every(matches)
        const id = element.getAttribute(ATTR_ELEMENT_ID)
        const original = inlineNodes.get(id)
        if (!original || original.element !== element || original.parent !== element.parentNode) return false
        visited.add(id)
        return standaloneIds.has(id) || [...element.childNodes].every(matches)
      }
      for (let node = start.nextSibling; node && node !== end; node = node.nextSibling) {
        if (!matches(node)) return false
      }
      return visited.size === inlineNodes.size
    }
    const signature = (element:Element) => `${element.localName}:${element.getAttribute('id')}:${element.parentElement.getAttribute('id') || ''}`
    const expected = new Set(expectedTags.map(signature))
    let changed = false
    const apply = (target:HTMLElement) => {
      this.mutationObserver.usingPause(() => {
        for (let node:Node = start.nextSibling; node && node !== end;) {
          const next = node.nextSibling
          this.unwrapTextNodes(node as HTMLElement, standaloneIds)
          node = next
        }
        this.replaceTextContent(start, target.firstChild, true, false)
      })
    }
    const preview:VisualEditorPreview = {
      element: start,
      update: (text:string) => {
        if (!this.visualEditorEnabled || !start.isConnected || !end.isConnected ||
          this.translatedSegments.get(start) !== record) {
          throw new Error('The selected segment is no longer available. Select it again.')
        }
        if (!structureMatches()) throw new Error('The page changed this segment. Copy your edits and reload before editing again.')
        const markup = expectedTags.length > 0
          ? text
          : text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        const target = DOMExtensions.stringToElement(markup)
        const tags = [...target.querySelectorAll('*')]
        const walker = target.ownerDocument.createTreeWalker(target, NodeFilter.SHOW_ALL)
        let unsupportedNode = false
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.TEXT_NODE) {
            unsupportedNode = true
            break
          }
        }
        if (target.localName !== 'span' || unsupportedNode || tags.length !== expectedTags.length ||
          new Set(tags.map(signature)).size !== expected.size ||
          tags.some(tag => !expected.has(signature(tag)) || tag.attributes.length !== 1 ||
            !tag.hasAttribute('id') || (tag.localName === 'x' && tag.childNodes.length > 0))) {
          throw new Error('Keep the original <g> and <x> markers, their IDs, and nesting. Escape & as &amp; in marked-up text.')
        }
        changed = true
        apply(target)
      },
      confirm: (text:string) => {
        preview.update(text)
        acceptedMarkup = expectedTags.length > 0 ? text : this.serializeTextToXML(text)
        record.translation = text
        changed = false
      },
      restore: () => {
        if (!changed || !start.isConnected || !end.isConnected || this.translatedSegments?.get(start) !== record) return
        if (!structureMatches()) throw new Error('The page changed the edited segment structure.')
        apply(DOMExtensions.stringToElement(acceptedMarkup))
        changed = false
      }
    }
    return preview
  }

  private configureEditorWrapper (wrapper:HTMLElement) {
    if (!this.onTranslationClick) return
    wrapper.removeEventListener('focus', this.onTranslationEnter)
    wrapper.removeEventListener('blur', this.onTranslationLeave)
    wrapper.removeEventListener('keydown', this.onTranslationClick, true)
    if (this.visualEditorEnabled) {
      wrapper.tabIndex = 0
      wrapper.setAttribute('role', 'button')
      wrapper.addEventListener('focus', this.onTranslationEnter)
      wrapper.addEventListener('blur', this.onTranslationLeave)
      wrapper.addEventListener('keydown', this.onTranslationClick, true)
    }
    else {
      wrapper.removeAttribute('tabindex')
      wrapper.removeAttribute('role')
    }
  }

  /**
   * When suggestion is submitted, then try to update dom to display future changes that may be when suggestion is used in page
   * @param sentenceStart
   * @param sentenceEnd
   * @param originalText
   * @param previewText
   */
  public applySuggestionPreviewToElement (sentenceStart: HTMLElement, sentenceEnd: HTMLElement, originalText:string, previewText:string) {
    this.mutationObserver.usingPause(() => {
      const suggestion = DOMExtensions.stringToElement(previewText)
      // Translated segments in DOM will already have all text nodes wrapped in translation.
      // We need same format to run text replace.
      this.unwrapTextNodes(sentenceStart)
      this.replaceTextContent(sentenceStart.firstChild, suggestion.firstChild, true)
      this.wrapAllTextNodes(sentenceStart, true)
    })
  }

  /**
   * Apply translated text to element
   *
   * Do not try to wrap each translation sentence in wrapper element
   * because translation may change tags in result sentences, so you cannot know what elements to wrap.
   * Later on find these sentence markers and cut out original sentence
   * @param translationRange
   * @param sourceHTML
   * @param translatedHTML
   */
  public applyTranslationToElement (
    translationRange: TranslationTextRange,
    sourceHTML: string,
    translatedHTML:string,
    segmentId:number
  ) {
    if (!translationRange.startMarker?.isConnected || !translationRange.endMarker?.isConnected) {
      return
    }

    this.mutationObserver.usingPause(() => {
      this.translatedSegments.set(
        translationRange.startMarker,
        {
          segmentId: segmentId,
          source: sourceHTML,
          translation: translatedHTML
        }
      )
      const translatedDom = DOMExtensions.stringToElement(translatedHTML)

      try {
        if (translationRange.startMarker.parentElement) {
          this.replaceTextContent(translationRange.startMarker, translatedDom.firstChild, true)
        }
      }
      catch (err) {
        this.logger.warn(`Failed to translate part of document. \n\tError: ${err} \n\tTranslated: ${translatedDom.innerHTML}`)
      // Nothing that we can do actually for example in case that JS is modifying page at the very same time
      }
    })
  }

  public restorePartialDocument (rootElement: HTMLElement = null) {
    this.mutationObserver.usingPause(() => {
      this.cleanupDisconnectedState()
      this.restoreElements(rootElement)
      this.restoreAttributes(rootElement)
    })
  }

  public applySeo (language:string, availableLocales:string[]) {
    this.seoLanguage = language
    this.seoAvailableLocales = availableLocales
    this.seoTool.applyLinkedPages(language, availableLocales)
  }

  public applyUrlLocalization (targetLanguage: string = null) {
    this.mutationObserver.usingPause(() => {
      const urls = this.getLocalizableUrls()
      this.seoTool.localizeUrls(urls, targetLanguage)
    })
  }

  public restoreSeo () {
    this.mutationObserver.usingPause(() => {
      const urls = this.getLocalizableUrls()
      this.seoTool.restoreUrlLocalization(urls)
    })
  }

  /**
   * apply translation to HTML attribute
   * @param element
   * @param attributeName
   * @param translated
   */
  public applyAttributeTranslationToElement (
    element:HTMLElement,
    attributeName:string,
    translated:string
  ) {
    if (!element?.isConnected) {
      return
    }

    this.mutationObserver.usingPause(() => {
      const alreadyTranslated = element.hasAttribute(this.getTranslationOriginalAttribute(attributeName))

      if (!alreadyTranslated) {
        const originalText = element.getAttribute(attributeName)

        element.setAttribute(this.getTranslationOriginalAttribute(attributeName), originalText)
        element.setAttribute(`${attributeName}`, translated)
      }
    })
  }

  /**
   * Selects all elements and their translatable attributes
   */
  public gatherTranslationAttributes (elements:Set<HTMLElement>) {
    const translationElementsWithAttributes:Array<TranslationTextRange> = []

    elements.forEach(element => {
      const attributes = this.getTranslatableAttributes(element)
      if (attributes.length > 0) {
        const translation = new TranslationTextRange()
        translation.attributes = attributes
        translation.element = element
        translation.type = TranslatableItemType.ATTRIBUTE

        translationElementsWithAttributes.push(translation)
      }
    })

    return translationElementsWithAttributes
  }

  private serializeTextToXML (html: string) {
    // Construct dom
    const tmpElement = document.createElement('span')
    tmpElement.textContent = html

    // Serialize to XML
    const escapedXML = this.xmlSerializer.serializeToString(tmpElement)

    // Get pure XML
    tmpElement.innerHTML = escapedXML
    const wrapper = tmpElement.firstElementChild
    return wrapper.innerHTML
  }

  private getTranslationRoots () {
    let translationRoots = []
    if (this.pluginOptions.translation.translateOnlyAllowedTags) {
      translationRoots = DOMExtensions.selectDOMElements('[translate="yes"]')
    }
    else {
      translationRoots.push(document.documentElement)
    }
    return translationRoots
  }

  private translateMetadata () {
    const translationRoots = this.getTranslationRoots()
    const translationRanges = this.prepareNextTranslationRanges(translationRoots, TranslationElementMode.METADATA_ELEMENTS)

    this.onTranslationItemsDiscovered(translationRanges, TranslationPriority.SEO)
  }

  private onMutationObserved (mutation: MutationRecord) {
    if (this.isExecutionCurrent && !this.isExecutionCurrent()) {
      return
    }

    if (mutation.type === 'characterData') {
      const wrapper = mutation.target.parentElement
      const prevElement = wrapper.previousSibling
      const nextElement = wrapper.nextSibling

      const isTextBlock = wrapper?.nodeName === RAW_TEXT_NODE_WRAPPER_TAG &&
        prevElement?.nodeName === TEXT_MARKER_START_TAG &&
        nextElement?.nodeName === TEXT_MARKER_END_TAG
      if (isTextBlock && wrapper.parentElement) {
        wrapper.parentElement.insertBefore(mutation.target, wrapper)
        prevElement.remove()
        nextElement.remove()
        wrapper.remove()
      }

      this.scheduleWatchTranslatableContent()
    }
    else if (mutation.type === 'attributes') {
      const element = mutation.target as HTMLElement
      const attributeName = mutation.attributeName

      if (attributeName && this.isTranslatableAttribute(element, attributeName)) {
        element.removeAttribute(this.getTranslationOriginalAttribute(attributeName))
        this.scheduleWatchTranslatableContent()
      }
    }
    else if (mutation.type === 'childList' && (mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0)) {
      if (mutation.addedNodes.length > 0) {
        mutation.addedNodes.forEach(node => this.registerAddedIframeLoads(node))
        this.mutationObserver.observeNewRoots()
      }
      this.scheduleWatchTranslatableContent()
    }
  }

  private watchTransaltableContent () {
    if (this.isExecutionCurrent && !this.isExecutionCurrent()) {
      return
    }

    this.cleanupDisconnectedState()
    this.mutationObserver.observeNewRoots()

    if (this.seoTool && this.seoAvailableLocales) {
      this.seoTool.applyLinkedPages(this.seoLanguage, this.seoAvailableLocales)
      this.applyUrlLocalization(this.seoLanguage)
    }

    let translationRoots = []
    if (this.pluginOptions.translation.translateOnlyAllowedTags) {
      translationRoots = DOMExtensions.selectDOMElements('[translate="yes"]')
    }
    else {
      translationRoots.push(document.documentElement)
    }

    const translationRanges = this.prepareNextTranslationRanges(translationRoots, TranslationElementMode.VISIBLE_ELEMENTS)

    this.onTranslationItemsDiscovered(translationRanges, TranslationPriority.Text)

    if (this.pluginOptions.translation.mode === TranslationMode.SINGLE_BATCH || this.pluginOptions.translation.mode === TranslationMode.WORD_COUNT) {
      this.scheduleSingleBatchDiscoveryStop()
    }
  }

  private scheduleSingleBatchDiscoveryStop () {
    if (this.singleBatchDiscoveryStopTimer) {
      clearTimeout(this.singleBatchDiscoveryStopTimer)
    }

    const configuredDelay = this.pluginOptions.translation.dynamicContentDiscoveryDelayMs
    const discoveryDelay = Number.isFinite(configuredDelay) && configuredDelay >= 0
      ? configuredDelay
      : DEFAULT_DYNAMIC_CONTENT_DISCOVERY_DELAY_MS

    const isExecutionCurrent = this.isExecutionCurrent
    this.singleBatchDiscoveryStopTimer = setTimeout(() => {
      this.singleBatchDiscoveryStopTimer = null
      if (isExecutionCurrent !== this.isExecutionCurrent ||
        (isExecutionCurrent && !isExecutionCurrent())) {
        return
      }
      this.mutationObserver.stop()
      window.removeEventListener('scroll', this.onWindowScrollBound)
      if (this.watchContentFrameHandle !== null) {
        cancelAnimationFrame(this.watchContentFrameHandle)
        this.watchContentFrameHandle = null
      }
      if (this.onSingleBatchDiscoveryCompleted) {
        this.onSingleBatchDiscoveryCompleted()
      }
    }, discoveryDelay)
  }

  private cleanupDisconnectedState () {
    if (this.translatableElementRanges) {
      this.translatableElementRanges = this.translatableElementRanges.filter(range =>
        range.startMarker?.isConnected && range.endMarker?.isConnected
      )
    }
    if (this.translatableAttributeElements) {
      this.translatableAttributeElements = this.translatableAttributeElements.filter(range => range.element?.isConnected)
    }
    if (this.translatedSegments) {
      for (const marker of this.translatedSegments.keys()) {
        if (!marker.isConnected) {
          this.translatedSegments.delete(marker)
        }
      }
    }
    if (this.translatableParentElements) {
      this.translatableParentElements = new Set(
        [...this.translatableParentElements].filter(node => node.isConnected)
      )
    }
    if (this.translatableElements) {
      this.translatableElements = new Set(
        [...this.translatableElements].filter(element => element.isConnected)
      )
    }
    if (this.markedNodesWithId) {
      this.markedNodesWithId = new Set(
        [...this.markedNodesWithId].filter(element => element.isConnected)
      )
    }

    for (const iframe of this.registeredIframeLoadElements) {
      if (!iframe.isConnected) {
        iframe.removeEventListener('load', this.onIframeLoad)
        this.registeredIframeLoadElements.delete(iframe)
      }
    }
    for (const [documentElement, iframe] of this.registredIframes) {
      if (!documentElement.isConnected || !iframe.isConnected) {
        this.registredIframes.delete(documentElement)
      }
    }
  }

  private clearTranslationState () {
    this.translatedSegments?.clear()
    this.translatableParentElements?.clear()
    this.translatableAttributeElements = []
    this.translatableElementRanges = []
    this.markedNodesWithId?.clear()
    this.translatableElements?.clear()
  }

  private prepareNextTranslationRanges (
    translationRoots: Array<Node>,
    mode: TranslationElementMode
  ): TranslationTextRange[] {
    let ranges = []
    this.mutationObserver.usingPause(() => {
      const newTranslatableParentElements = new Set<HTMLElement>()
      const translatableElements = new Set<HTMLElement>()

      translationRoots.forEach(rootElement => {
        this.collectTextElements(
          newTranslatableParentElements,
          translatableElements,
          rootElement,
          this.pluginOptions.sourceLanguage,
          mode
        )
      })

      this.translatableParentElements = new Set([...this.translatableParentElements, ...newTranslatableParentElements])

      const newElementRanges = this.markTranslationRanges(
        this.translatableParentElements,
        translatableElements
      )

      this.translatableElementRanges = this.translatableElementRanges.concat(newElementRanges)

      let newTranslatableAttributeElements:TranslationTextRange[] = []
      if (this.pluginOptions.translation.translateAttributes) {
        newTranslatableAttributeElements = this.gatherTranslationAttributes(translatableElements)
        this.translatableAttributeElements = this.translatableAttributeElements.concat(newTranslatableAttributeElements)
      }

      this.translatableElements = new Set([...translatableElements, ...this.translatableElements])

      ranges = newElementRanges.concat(newTranslatableAttributeElements)
    })
    return ranges
  }

  private getLocalizableUrls () {
    const newTranslatableParentElements = new Set<HTMLElement>()
    const translatableElements = new Set<HTMLElement>()
    const translationRoots = this.getTranslationRoots()

    translationRoots.forEach(rootElement => {
      this.collectTextElements(
        newTranslatableParentElements,
        translatableElements,
        rootElement,
        this.pluginOptions.sourceLanguage,
        TranslationElementMode.URLS
      )
    })

    return [...translatableElements]
  }

  /**
   * Remove {TEXT} wrappers
   *
   * @param {HTMLElement} element
   */
  private unwrapTextNodes (element:HTMLElement, excludedIds?:ReadonlySet<string>) {
    if (element.nodeType === Node.ELEMENT_NODE && excludedIds?.has(element.getAttribute(ATTR_ELEMENT_ID))) return
    if (element.nodeName === RAW_TEXT_NODE_WRAPPER_TAG) {
      this.unwrapTextNode(element)
    }
    else if (element.nodeType === Node.ELEMENT_NODE) {
      const textWrappers = [...element.querySelectorAll(RAW_TEXT_NODE_WRAPPER_TAG)]

      textWrappers.forEach(wrapper => {
        if (excludedIds?.size) {
          for (let parent = wrapper.parentElement; parent && parent !== element; parent = parent.parentElement) {
            if (excludedIds.has(parent.getAttribute(ATTR_ELEMENT_ID))) return
          }
        }
        this.unwrapTextNode(wrapper as HTMLElement)
      })
    }
  }

  /**
   * Unwrap single text node
   * @param wrapper
   */
  private unwrapTextNode (wrapper:HTMLElement) {
    const nextSibling = wrapper.nextSibling
    wrapper.parentNode.insertBefore(wrapper.firstChild, nextSibling)

    wrapper.removeEventListener('mouseenter', this.onTranslationEnter)
    wrapper.removeEventListener('mouseleave', this.onTranslationLeave)
    if (this.onTranslationClick) {
      wrapper.removeEventListener('click', this.onTranslationClick, true)
    }

    wrapper.remove()
  }

  /**
   * Get attribute name
   * @param attributeName
   * @returns
   */
  private getTranslationOriginalAttribute (attributeName: string):string {
    return `${ATTR_PREFIX}${attributeName}`
  }

  /**
   * Collect attributes that can be translated
   * @see https://html.spec.whatwg.org/multipage/dom.html#the-translate-attribute
   * @todo TODO: implement rest of attributes
   *
   * @param {HTMLElement} element
   */
  private getTranslatableAttributes (element:HTMLElement) {
    const attributes:Array<ITranslationAttribute> = []

    if (element.nodeType === Node.ELEMENT_NODE) {
      this.getAttributesFromCandidate(element, TranslationAttributeCandidates.get(element.nodeName), attributes)
      this.getAttributesFromCandidate(element, TranslationAttributeCandidates.get(null), attributes)
    }
    return attributes
  }

  private isTranslatableAttribute (element: HTMLElement, attributeName: string) {
    const candidates = [
      ...(TranslationAttributeCandidates.get(element.nodeName) || []),
      ...(TranslationAttributeCandidates.get(null) || [])
    ]

    return candidates.some(candidate => candidate.translatableAttribute === attributeName)
  }

  private getAttributesFromCandidate (element: HTMLElement, attributeCandidates: IAttributeCandidate[], attributes:Array<ITranslationAttribute>) {
    if (attributeCandidates) {
      attributeCandidates.forEach(candidate => {
        if (element.hasAttribute(candidate.translatableAttribute)) {
          const matchesRequiredAttribute = element.hasAttribute(candidate.requiredAttributeName) && element.getAttribute(candidate.requiredAttributeName) === candidate.requiredAttributeValue
          const attributeIsAlreadyTranslated = element.hasAttribute(this.getTranslationOriginalAttribute(candidate.translatableAttribute))

          if (!attributeIsAlreadyTranslated && (candidate.requiredAttributeName == null || matchesRequiredAttribute)) {
            const xmlString = this.serializeTextToXML(element.getAttribute(candidate.translatableAttribute))

            if (xmlString.trim().length > 0) {
              const attribute:ITranslationAttribute = {
                descriptionAttributeValue: candidate.requiredAttributeValue ?? candidate.translatableAttribute,
                translationAtttibuteName: candidate.translatableAttribute,
                translationAtttibuteValue: xmlString,
                type: candidate.type
              }

              attributes.push(attribute)
            }
          }
        }
      })
    }
  }

  /**
   * Restore original attribute values
   */
  private restoreAttributes (rootElement: HTMLElement = null) {
    if (this.translatableAttributeElements) {
      for (const item of this.translatableAttributeElements) {
        if (rootElement) {
          const containedInRoot = rootElement.contains(item.element)
          if (!containedInRoot) {
            continue
          }
        }
        for (const attribute of item.attributes) {
          this.restoreElementAttribute(item.element, attribute.translationAtttibuteName)
        }
      }
    }

    if (this.markedNodesWithId) {
      for (const element of this.markedNodesWithId) {
        if (rootElement) {
          const containedInRoot = rootElement.contains(element)
          if (!containedInRoot) {
            continue
          }
        }
        element.removeAttribute(ATTR_ELEMENT_ID)
      }
    }
  }

  /**
   * Restore single attribute on HTML element
   * @param element
   * @param attribute
   */
  private restoreElementAttribute (element, attribute) {
    const translatedAttributeName = this.getTranslationOriginalAttribute(attribute)
    const originalAttributeValue = element.getAttribute(translatedAttributeName)
    if (originalAttributeValue) {
      element.setAttribute(attribute, originalAttributeValue)
      element.removeAttribute(translatedAttributeName)
    }
  }

  /**
   * Wrap {TEXT} nodes with content in element.
   * All text nodes must be wrapped to apply sentence highlighing later on.
   * You can only apply sentence highlight on real elements not {TEXT} nodes
   * Whitespaces must be wrapped too to be included properly in selected sentence.
   *
   * @param element
   * @param registerEvents add mouse event listeners for elements
   */
  private wrapAllTextNodes (element: HTMLElement, registerEvents = false) {
    if (!DOMTranslation.canTranslateElement(element)) {
      return
    }

    if (element.nodeType === Node.COMMENT_NODE) {
      return
    }

    if (element.nodeType === Node.TEXT_NODE) {
      this.wrapTextNode(element)
    }
    else {
      for (const childNode of [...element.childNodes]) {
        this.wrapAllTextNodes(childNode as HTMLElement, registerEvents)
      }
    }
  }

  private wrapTextNode (element: Node, registerEvents = false) {
    if (DOMExtensions.elementIsTextOnly(element.parentElement)) {
      return
    }
    const wrapper = document.createElement(RAW_TEXT_NODE_WRAPPER_TAG)
    if (registerEvents) {
      wrapper.addEventListener('mouseenter', this.onTranslationEnter)
      wrapper.addEventListener('mouseleave', this.onTranslationLeave)
      if (this.onTranslationClick) {
        wrapper.addEventListener('click', this.onTranslationClick, true)
        this.configureEditorWrapper(wrapper)
      }
    }
    const nextSibling = element.nextSibling
    const parentElement = element.parentElement
    wrapper.appendChild(element)

    parentElement.insertBefore(wrapper, nextSibling)
  }

  /**
   * Restore original translation for element
   */
  private restoreElementTranslation (range: TranslationTextRange) {
    const translatedSegment = this.translatedSegments.get(range.startMarker)

    if (translatedSegment) {
      const originalHTML = DOMExtensions.stringToElement(translatedSegment.source)

      this.unwrapTextNodes(originalHTML)

      this.replaceTextContent(range.startMarker, originalHTML.childNodes[0], false)
    }
  }

  /**
   * Restore original element values
   */
  private restoreElements (rootElement: HTMLElement = null) {
    if (this.translatableElementRanges) {
      for (const range of this.translatableElementRanges) {
        if (rootElement) {
          const containedInRoot = rootElement.contains(range.startMarker) || rootElement.contains(range.endMarker)
          if (!containedInRoot) {
            continue
          }
        }

        try {
          const langElement = DOMExtensions.closestLanguageElement(range.startMarker)

          if (langElement) {
            this.restoreElementAttribute(langElement, 'lang')
          }

          // If element is not removed from dom yet
          if (range.startMarker.isConnected) {
            for (let current = range.startMarker; current !== range.endMarker;) {
              const nextElement = current.nextSibling as HTMLElement
              this.unwrapTextNodes(current)
              current = nextElement
            }

            this.restoreElementTranslation(range)
          }

          range.startMarker.remove()
          range.endMarker.remove()
        }
        catch (err) {
          this.logger.error('Failed to restore text segment')
        }
      }
    }
  }

  /**
   * Reorder single level element nodes to sequence exactly like in target
   * @param sourceElement
   * @param targetElement
   */
  private reorderSourceNodesAsInTarget (sourceElement:Node, targetElement:Node) {
    const sourceNodes: Map<string, HTMLElement> = new Map<string, HTMLElement>()
    const targetNodes: Array<{id:string, element: HTMLElement}> = []

    for (let node = sourceElement; node && node.nodeName !== TEXT_MARKER_END_TAG; node = node.nextSibling) {
      if (node.nodeType === Node.ELEMENT_NODE && node.nodeName !== TEXT_MARKER_START_TAG) {
        const htmlNode = node as HTMLElement
        sourceNodes.set(
          htmlNode.getAttribute(ATTR_ELEMENT_ID),
          htmlNode
        )
      }
    }
    for (let node = targetElement; node && node.nodeName !== TEXT_MARKER_END_TAG; node = node.nextSibling) {
      if (node.nodeType === Node.ELEMENT_NODE && node.nodeName !== TEXT_MARKER_START_TAG) {
        const htmlNode = node as HTMLElement
        targetNodes.push({
          id: htmlNode.getAttribute('id'),
          element: htmlNode
        })
      }
    }
    if (sourceNodes.size !== targetNodes.length) {
      this.logger.warn(`Source and target node count is different ${sourceNodes.size} != ${targetNodes.length}`)
    }
    if (sourceNodes.size > 1) {
      targetNodes.forEach((_, index) => {
        const orderedTargetNode = targetNodes[index]
        const orderedSourceNode: HTMLElement = sourceNodes.get(orderedTargetNode.id)

        // Reference node is either "first unordered node" if nothing has been ordered yet or next element after already ordered nodes.
        const referenceNode = index === 0 ? sourceNodes.entries().next().value[1] : sourceNodes.get(targetNodes[index - 1].id).nextSibling

        if (referenceNode) {
        // Dont reorder Iframe, because reordering Iframe elements causes iframe to reload.
        // It should be correct sequence without because we reorder all other elements.
          if (orderedSourceNode.nodeName !== 'IFRAME') {
            referenceNode.parentElement.insertBefore(orderedSourceNode, referenceNode)
          }
        }
        else {
          this.logger.warn('Tag reorder skip, because reference node not found')
        }
      })
    }
  }

  /**
   * Replace only text content, dont change tags breaking registered JS event handlers on elements
   * Replaces all sibling elements starting from specified elements
   * @param sourceElement first element that text needs to be replaced in source html
   * @param targetElement first element that text needs to be replaced in target html
   */
  private replaceTextContent (sourceElement:Node, targetElement:Node, wrapText: boolean, preserveStandaloneSpacing = true) {
    this.reorderSourceNodesAsInTarget(sourceElement, targetElement)

    const sourceParent = sourceElement.parentElement
    let nextTarget: Node

    while (sourceElement || targetElement) {
      if (sourceElement && (sourceElement.nodeName === TEXT_MARKER_START_TAG)) {
        sourceElement = sourceElement.nextSibling
      }
      else if (sourceElement && sourceElement.nodeType === Node.COMMENT_NODE) {
        // Skip comments nodes
        sourceElement = sourceElement.nextSibling
      }
      else if (targetElement && targetElement.nodeType === Node.COMMENT_NODE) {
        // Skip comments nodes
        targetElement = targetElement.nextSibling
      }
      else if (sourceElement && sourceElement.nodeType === Node.ELEMENT_NODE &&
        targetElement && (targetElement as HTMLElement).localName === TranslatableTagNameType.STANDALONE) {
        // Elements with [translate="no"]... etc.
        sourceElement = sourceElement.nextSibling
        targetElement = targetElement.nextSibling
      }
      else if (!sourceElement || !targetElement) {
        if (!sourceElement) {
          // Target has more elements
          nextTarget = targetElement.nextSibling
          sourceParent.insertBefore(targetElement, sourceElement)
          targetElement = nextTarget
        }
        else {
          if (sourceElement.nodeType === Node.TEXT_NODE) {
            // Source has more elements, so remove text
            sourceElement.textContent = ''

            sourceElement = sourceElement.nextSibling
          }
          else {
            break
          }
        }
      }
      else {
        if (sourceElement.nodeType === Node.TEXT_NODE) {
        // Both have text nodes
          if (targetElement.nodeType === Node.TEXT_NODE) {
            // If source text had leading or trailing whitespaces, add them
            if (
              preserveStandaloneSpacing && targetElement.nextSibling &&
              (targetElement.nextSibling as HTMLElement).localName === TranslatableTagNameType.STANDALONE
            ) {
              const trailingSpaces = sourceElement.textContent.match(/(\s*)$/)[0]
              sourceElement.textContent = targetElement.textContent + trailingSpaces
            }
            else if (
              preserveStandaloneSpacing && targetElement.previousSibling &&
              (targetElement.previousSibling as HTMLElement).localName === TranslatableTagNameType.STANDALONE
            ) {
              const leadingSpaces = sourceElement.textContent.match(/^(\s*)/)[0]
              sourceElement.textContent = leadingSpaces + targetElement.textContent
            }
            else {
              sourceElement.textContent = targetElement.textContent
            }

            const nextSourceElement = sourceElement.nextSibling
            if (wrapText) {
              this.wrapTextNode(sourceElement, true)
            }

            sourceElement = nextSourceElement
            targetElement = targetElement.nextSibling
          }
          // Text node missing in target element
          else {
            sourceElement.textContent = ''
            sourceElement = sourceElement.nextSibling
          }
        }
        else if (targetElement.nodeType === Node.TEXT_NODE) {
          // Target has text node that source have not
          nextTarget = targetElement.nextSibling
          sourceParent.insertBefore(targetElement, sourceElement)

          if (wrapText) {
            this.wrapTextNode(targetElement, true)
          }

          targetElement = nextTarget
        }
        else {
          // Non text nodes
          if (sourceElement.childNodes[0] && targetElement.childNodes[0]) {
            this.replaceTextContent(sourceElement.childNodes[0], targetElement.childNodes[0], wrapText, preserveStandaloneSpacing)
          }
          else if (sourceElement.childNodes.length === 1) {
            // This is alignment + tag problem where translated tag does not have text content
            if (sourceElement.childNodes[0].nodeType === Node.TEXT_NODE) {
              sourceElement.childNodes[0].textContent = ''
            }
          }
          sourceElement = sourceElement.nextSibling
          targetElement = targetElement.nextSibling
        }
      }
    }
  }

  /**
   * Create wrapper element for Text nodes to translate
   */
  private createTranslatableTextMarker (startMarker:boolean) {
    return document.createElement(startMarker ? TEXT_MARKER_START_TAG : TEXT_MARKER_END_TAG)
  }

  /**
   * Check if element is inline element.
   * We need this to split text blocks in smaller chunks that can be translated in parallel
   */
  private elementIsInline (element: HTMLElement) {
    if (element.nodeType === Node.ELEMENT_NODE) {
      const computedStyle = window.getComputedStyle(element)
      return computedStyle.display.trim() === 'inline'
    }
    return element.nodeType !== Node.ELEMENT_NODE
  }

  /**
   * Split element into translatable texts and insert text markers.
   * @param element
   * @param translationRanges
   * @param currentTranslationRange
   * @param translatableElements
   * @param visitedElements
   * @param level
   */
  private findTranslationRanges (
    element:Node,
    translationRanges: Array<TranslationTextRange>,
    currentTranslationRange:TranslationTextRange,
    translatableElements:Set<Node>,
    visitedElements:Set<Node>,
    level:number = 0
  ) {
    const childNodes = [...element.childNodes]
    let index = -1

    let translatedZone = false
    for (const child of childNodes) {
      index++
      if (visitedElements.has(child)) {
        continue
      }

      const skipElement = this.skipElement(child)
      const inlineElement = this.elementIsInline(child as HTMLElement)
      const lastRootChild = level === 0 && index === childNodes.length - 1
      visitedElements.add(child)

      if (child.nodeName === TEXT_MARKER_START_TAG || child.previousSibling?.nodeName === TEXT_MARKER_START_TAG) {
        translatedZone = true
      }
      if (child.nodeName === TEXT_MARKER_END_TAG || child.previousSibling?.nodeName === TEXT_MARKER_END_TAG) {
        translatedZone = false
      }

      if (!translatedZone) {
        if (translatableElements.has(child) && !skipElement && inlineElement) {
          if (!currentTranslationRange.startMarker) {
            const startMarker = this.createTranslatableTextMarker(true)
            child.parentElement.insertBefore(startMarker, child)
            currentTranslationRange.startMarker = startMarker
          }
        }

        if (currentTranslationRange.startMarker && (skipElement || !inlineElement || lastRootChild)) {
          const range = new TranslationTextRange()
          const endMarker = this.createTranslatableTextMarker(false)

          range.startMarker = currentTranslationRange.startMarker
          range.endMarker = endMarker

          if (lastRootChild && inlineElement) {
            child.parentElement.insertBefore(endMarker, child.nextSibling)
          }
          else {
            child.parentElement.insertBefore(endMarker, child)
          }
          currentTranslationRange.startMarker = null

          translationRanges.push(range)
        }
      }
    }
    return true
  }

  /**
   * Crop non translatable elements from range and minimize html
   * @param currentHtml
   * @param currentElement
   */
  private cropAndMinifyTranslationRange (range: TranslationTextRange, translatableElements:Set<Node>, currentElement:Node, startMarker:Node = null, endMarker:Node = null) {
    let currentHTML = ''

    for (let child = currentElement; child; child = child.nextSibling) {
      if (startMarker && child === startMarker) {
        continue
      }
      if (endMarker && child === endMarker) {
        break
      }
      if (child.nodeType === Node.ELEMENT_NODE) {
        const currentElementId = range.markedElementCount++
        const childNode = child as HTMLElement
        childNode.setAttribute(ATTR_ELEMENT_ID, `${currentElementId}`)
        this.markedNodesWithId.add(childNode)

        if (this.elementIsInline(child as HTMLElement) && translatableElements.has(child) && !this.skipElement(child) && !DOMExtensions.selfClosingTag(child.nodeName)) {
          let childHTML = ''
          if (child.childNodes.length > 0) {
            childHTML = this.cropAndMinifyTranslationRange(range, translatableElements, child.childNodes[0])
          }
          currentHTML += `<${TranslatableTagNameType.PAIRED} id="${currentElementId}">${childHTML}</${TranslatableTagNameType.PAIRED}>`
        }
        else {
          currentHTML += `<${TranslatableTagNameType.STANDALONE} id="${currentElementId}"/>`
        }
        range.tagNames[currentElementId] = childNode.nodeName
      }
      else if (child.nodeType === Node.TEXT_NODE) {
        currentHTML += this.serializeTextToXML(child.textContent)
      }
    }
    return currentHTML
  }

  private markTranslationRanges (
    translatableParentElements:Set<Node>,
    translatableElements:Set<Node>
  ) {
    // Parent nodes may actually overlap in different levels
    const visitedElements = new Set<HTMLElement>()
    const translationRanges:Array<TranslationTextRange> = []
    const currentTranslationRange = new TranslationTextRange()

    for (const parent of translatableParentElements) {
      const rangeExists = this.findTranslationRanges(
        parent,
        translationRanges,
        currentTranslationRange,
        translatableElements,
        visitedElements
      )
      if (rangeExists) {
        translatableParentElements.delete(parent)
      }
    }
    for (const range of translationRanges) {
      const isSeo = TranslationElementCandidates.get(range.startMarker.parentElement.tagName)?.type === TranslatableItemType.ELEMENT_SEO

      range.visibleInCurrentView = DOMExtensions.elementIsVisible(range.startMarker, this.registredIframes)
      range.type = isSeo ? TranslatableItemType.ELEMENT_SEO : TranslatableItemType.ELEMENT
      range.html = this.cropAndMinifyTranslationRange(range, translatableElements, range.startMarker, range.startMarker, range.endMarker)
    }

    const tagsRegex = new RegExp(`<${TranslatableTagNameType.PAIRED}[^>]*>|</${TranslatableTagNameType.PAIRED}>|<${TranslatableTagNameType.STANDALONE}[^>]*/>`, 'g')
    const translationRangesWithText = translationRanges.filter(range => {
      const hasContent = range.html.replace(tagsRegex, '').trim().length > 0
      if (!hasContent) {
        range.startMarker.remove()
        range.endMarker.remove()
      }
      return hasContent
    })

    return translationRangesWithText.sort((a, b) => {
      const bView = b.visibleInCurrentView ? 1 : 0
      const aView = a.visibleInCurrentView ? 1 : 0
      return bView - aView
    })
  }

  /**
   * Check if HTML lang attribute matches with WTW required language
   * @param element
   * @param sourceLanguage
   * @returns
   */
  private languageMatches (element: HTMLElement, sourceLanguage:string) {
    const langAttribute = element.getAttribute('lang').split('-').map(part => part.trim().toLowerCase())
    const langExpected = sourceLanguage.split('-').map(part => part.trim().toLowerCase())

    const elementisTranslated = element.hasAttribute(this.getTranslationOriginalAttribute('lang'))
    return langAttribute[0] === langExpected[0] || elementisTranslated
  }

  /**
   * Gather text elements suitable for translation from DOM.
   * Gather all elements which are not excluded
   *
   * We cannot eazy gather translatable text here, because we dont know where text is located
   * For example:
   * <div>
   *    <span>
   *        <span>
   *            Hello
   *        </span>
   *    </span>
   *    i'm text
   * </div
   * @param translatableTextNodes
   * @param translatableElements
   * @param element
   * @param sourceLanguage
   * @param mode
   */
  private collectTextElements (
    translatableParentElements:Set<HTMLElement>,
    translatableElements:Set<HTMLElement>,
    element:Node,
    sourceLanguage:string,
    mode: TranslationElementMode
  ) {
    const singleBatchMode = this.pluginOptions.translation.mode === TranslationMode.SINGLE_BATCH || this.pluginOptions.translation.mode === TranslationMode.WORD_COUNT
    const forceVisibility = singleBatchMode && mode === TranslationElementMode.VISIBLE_ELEMENTS

    this.collectTextElementsChunked(
      translatableParentElements,
      translatableElements,
      element,
      sourceLanguage,
      true,
      true,
      mode,
      forceVisibility,
      element as HTMLElement,
      true
    )
  }

  private addUserElementToCollection (collection: Set<HTMLElement>, element) {
    if (
      element.nodeType === Node.ELEMENT_NODE && (
        element.nodeName === RAW_TEXT_NODE_WRAPPER_TAG ||
        element.nodeName === TEXT_MARKER_START_TAG ||
        element.nodeName === TEXT_MARKER_END_TAG
      )
    ) {
      return
    }
    collection.add(element)
  }

  private isInDiscoveryWindow (element: HTMLElement) {
    if (!element) {
      return false
    }

    if (DOMExtensions.elementIsVisible(element, this.registredIframes)) {
      return true
    }

    let position:DOMRect = element.getBoundingClientRect()
    if (document !== element.ownerDocument) {
      const closestIframe = this.registredIframes.get(element.ownerDocument.documentElement)
      if (!closestIframe) {
        return false
      }

      const iframePrefetchWindowBottom = closestIframe.clientHeight * (1 + PREFETCH_VIEWPORTS_AHEAD)
      const elementIsInVisibleIframe =
        position.x + position.width > 0 &&
        position.y + position.height > 0 &&
        position.x < closestIframe.clientWidth &&
        position.y < iframePrefetchWindowBottom

      if (!elementIsInVisibleIframe) {
        return false
      }

      position = closestIframe.getBoundingClientRect()
    }

    const prefetchWindowBottom = window.innerHeight * (1 + PREFETCH_VIEWPORTS_AHEAD)
    const elementTop = position.y
    const elementBottom = position.y + position.height

    return elementBottom > 0 && elementTop < prefetchWindowBottom
  }

  /**
   *
   * @param translatableParentElements
   * @param translatableElements
   * @param element
   * @param sourceLanguage
   * @param sourceLanguageSame Element some level child of translatable language
   * @param isTranslatable If element is not some level of [translate="no"]. [translate="yes"] resets this
   * @param mode
   * @param forceVisibility
   * @param currentParent
   * @param firstLevel
   * @returns
   */
  private collectTextElementsChunked (
    translatableParentElements:Set<HTMLElement>,
    translatableElements:Set<HTMLElement>,
    element:any,
    sourceLanguage:string,
    sourceLanguageSame:boolean,
    isTranslatable:boolean,
    mode:TranslationElementMode,
    forceVisibility: boolean,
    currentParent: HTMLElement,
    firstLevel: boolean = false
  ) {
    try {
      if (element.nodeType === Node.TEXT_NODE && element.textContent.trim().length === 0) {
        return
      }

      // Properties to determine if elements shall be included in translation
      let currentSourceLangSame = sourceLanguageSame
      if (element.attributes && element.getAttribute('lang')) {
      // Check if language country code matches. If it does, then use it. We may not have systems with country codes.
        currentSourceLangSame = this.languageMatches(element, sourceLanguage)
      }

      let currentIsTranslatable = isTranslatable
      if (element.attributes && element.getAttribute('translate')) {
        currentIsTranslatable = element.getAttribute('translate') === 'yes'
      }
      if (element.classList && element.classList.contains('notranslate')) {
        currentIsTranslatable = false
      }
      if (DOMTranslation.elementIsPartOfWTW(element)) {
        // Don't translate child elements of website translator
        return
      }
      if (currentSourceLangSame && currentIsTranslatable) {
        if (mode === TranslationElementMode.VISIBLE_ELEMENTS) {
          if (element.nodeType === Node.ELEMENT_NODE && this.isInDiscoveryWindow(element)) {
            // Select <option> will always be "invisible", so we need to translate it if select itself is visible
            if (element.nodeName === 'SELECT') {
              forceVisibility = true
            }

            this.addUserElementToCollection(translatableElements, element)
          }
        }
        else if (mode === TranslationElementMode.METADATA_ELEMENTS) {
          const hasSeoAttributes = this.getTranslatableAttributes(element)
            .some(item => item.type === TranslatableItemType.ATTRIBUTE_SEO)

          if (hasSeoAttributes) {
            this.addUserElementToCollection(translatableElements, element)
          }
        }
        else if (mode === TranslationElementMode.URLS) {
          if (element.nodeType === Node.ELEMENT_NODE) {
            const htmlElement = (element as HTMLElement)
            if (htmlElement.parentNode.nodeName !== 'HEAD' && htmlElement.hasAttribute('HREF')) {
              this.addUserElementToCollection(translatableElements, element)
            }
          }
        }

        if (!firstLevel && element.parentElement) {
          const parentIsInlineRoot = !this.elementIsInline(element.parentElement) && this.elementIsInline(element)

          if (parentIsInlineRoot || !isTranslatable) {
            // We have found new parent element
            currentParent = element.parentElement
          }
        }
      }
      else {
        currentParent = null
        if (this.pluginOptions.translation.translateOnlyAllowedTags) {
          return
        }
      }

      if (element.nodeName.toLowerCase() === 'iframe') {
        const iframe = element as HTMLIFrameElement
        this.registerIframeLoad(iframe)

        if (DOMExtensions.canAccessIframe(iframe)) {
          this.registredIframes.set(iframe.contentDocument.documentElement, iframe)
          const frameDocument = iframe.contentDocument.documentElement

          this.collectTextElementsChunked(
            translatableParentElements,
            translatableElements,
            frameDocument,
            sourceLanguage,
            currentSourceLangSame,
            currentIsTranslatable,
            mode,
            forceVisibility,
            currentParent
          )
        }
      }
      else {
        if (!this.skipElement(element)) {
          const children = element.childNodes
          if (children.length === 0 && currentSourceLangSame && currentIsTranslatable) {
            const parentIsPreformattedElement = element.parentNode && element.parentNode.nodeName === 'PRE'
            if (element.textContent.trim().length > 0 || parentIsPreformattedElement) {
              const visibleChildAllowed = mode === TranslationElementMode.VISIBLE_ELEMENTS && this.isInDiscoveryWindow(element.parentElement)
              const metadataChildAllowed = mode === TranslationElementMode.METADATA_ELEMENTS && TranslationElementCandidates.get(element.parentElement.nodeName)?.type === TranslatableItemType.ELEMENT_SEO

              if (visibleChildAllowed || metadataChildAllowed || forceVisibility) {
                this.addUserElementToCollection(translatableParentElements, currentParent)
                this.addUserElementToCollection(translatableElements, element)
              }
            }
          }
          else {
            children.forEach(child => {
              this.collectTextElementsChunked(
                translatableParentElements,
                translatableElements,
                child,
                sourceLanguage,
                currentSourceLangSame,
                currentIsTranslatable,
                mode,
                forceVisibility,
                currentParent
              )
            })
          }

          if (element.shadowRoot) {
            this.mutationObserver.observeRoot(element.shadowRoot)
            this.collectTextElementsChunked(
              translatableParentElements,
              translatableElements,
              element.shadowRoot,
              sourceLanguage,
              currentSourceLangSame,
              currentIsTranslatable,
              mode,
              forceVisibility,
              element.shadowRoot
            )
          }
        }
      }
    }
    catch (err) {
      this.logger.error(err)
    }
  }

  /**
   * Check if element should be translated or not
   * @param element
   */
  private skipElement (element:Node) {
    if (skipElements[element.nodeName] === true || element.nodeType === Node.COMMENT_NODE) {
      return true
    }
  }

  /**
   * Check if element can be translated
   * @param element
   */
  private static canTranslateElement (element:HTMLElement) {
    const hasNoTranslateAttribute = element.attributes && element.getAttribute('translate') && element.getAttribute('translate') === 'no'
    const isWidget = this.elementIsPartOfWTW(element)
    const hasNoTranslateClass = element.classList && element.classList.contains('notranslate')

    const canTranslate = !isWidget && !hasNoTranslateAttribute && !hasNoTranslateClass

    return canTranslate
  }

  /**
   * Check if element is one of WTW UI elements.
   * We generally dont want to translate them
   * @param element
   * @returns
   */
  private static elementIsPartOfWTW (element:HTMLElement) {
    if (element.classList &&
      (
        element.classList.contains('website-translator-tooltip') ||
        element.classList.contains('website-translator') ||
        element.classList.contains('website-translator-toolbar') ||
        element.classList.contains('website-translator-toolbar-spacer')
      )
    ) {
      return true
    }
    return false
  }
}
export {
  DOMTranslation
}
