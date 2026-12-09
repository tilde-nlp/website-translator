import axios from 'axios'
import { IPluginOptions } from '../interfaces/IPluginOptions'
import { ISegmentInfo } from '../interfaces/ISegmentInfo'
import { IVisualEditorDetails, VisualEditorContext } from '../interfaces/IVisualEditor'
import { getVisualEditorTranslationError, VisualEditorService } from '../services/VisualEditorService'
import { DOMTranslation, VisualEditorPreview } from './DOMTranslation'
import { DOMExtensions } from './DOMExtensions'
import { VisualEditorPanel } from './VisualEditorPanel'
import { ISegmentExclusions } from '../services/SegmentExclusions'

interface EditorTarget {
  element: HTMLElement
  segment: ISegmentInfo
}

interface EditorDraft {
  details:IVisualEditorDetails
  text:string
  savedText:string
  previewError:string | null
  pendingRefresh:boolean
  saving:Promise<boolean> | null
}

export class VisualEditor {
  private context:VisualEditorContext | null = null
  private readonly service:VisualEditorService
  private panel:VisualEditorPanel | null = null
  private hovered:EditorTarget | null = null
  private selected:EditorTarget | null = null
  private readonly overlays = new Map<string, HTMLElement>()
  private readonly documents = new Set<Document>()
  private readonly iframes = new Set<HTMLIFrameElement>()
  private documentObserver:MutationObserver | null = null
  private expiryTimer:ReturnType<typeof setTimeout> | null = null
  private frame:number | null = null
  private selectionGeneration = 0
  private loadingSegments = false
  private draft:EditorDraft | null = null
  private preview:VisualEditorPreview | null = null
  private exclusions:ISegmentExclusions | null = null
  private exclusionError:string | null = null
  private exclusionOperation:Promise<boolean> | null = null

  constructor (
    options:IPluginOptions,
    private readonly translator:DOMTranslation,
    private readonly refreshTranslations:(language:string) => Promise<void>,
    private readonly onConfirmed:() => void
  ) {
    this.service = new VisualEditorService(options)
  }

  public get enabled () {
    return this.context !== null && this.service.active
  }

  public async activate (code:string):Promise<string | null> {
    this.panel = new VisualEditorPanel(() => this.enabled, {
      close: () => this.requestClose(),
      edit: text => this.editDraft(text),
      save: () => this.saveConfirmed(),
      discard: () => this.discardDraft(),
      exclude: () => this.excludeSelected(),
      include: text => this.includeText(text),
      refreshExclusions: () => this.refreshExclusions()
    })
    this.panel.setStatus('Connecting to the visual editor...')
    try {
      this.context = await this.service.exchange(code)
      this.translator.setVisualEditorEnabled(true)
      this.expiryTimer = setTimeout(() => {
        this.end('Your editor session has expired. Open a new editor session to continue.')
      }, Math.min(this.context.expiresIn * 1000, 2147483647))
      this.documentObserver = new MutationObserver(this.onDocumentRootsChanged)
      this.syncDocuments()
      this.panel.start()
      window.addEventListener('beforeunload', this.onBeforeUnload)
      document.addEventListener('translation-finished', this.onTranslated)
      this.panel.setStatus('Translating the page before loading editor records...')
      await this.refreshExclusions(false)
      return this.enabled ? this.context.targetLanguage : null
    }
    catch (error) {
      this.fail(error, 'Cannot open the visual editor. Open a new editor session to try again.')
      this.service.close()
      return null
    }
  }

  public hover (element:HTMLElement) {
    if (!this.enabled) return
    const segment = this.translator.selectSegmentInformation(element)
    this.hovered = segment?.segmentId > 0
      ? {
          element,
          segment
        }
      : null
    this.listenToDocument(element.ownerDocument)
    this.scheduleFrame()
  }

  public leave () {
    this.hovered = null
    this.removeOverlay('hover')
  }

  public select (event:MouseEvent | KeyboardEvent) {
    if (!this.enabled) return
    if ('key' in event && event.key !== 'Enter' && event.key !== ' ') return
    const element = event.currentTarget as HTMLElement
    const segment = this.translator.selectSegmentInformation(element)
    if (!segment || segment.segmentId <= 0) {
      return this.requestClearSelection('This content has no source segment ID. Translate the page again before selecting it.')
    }
    event.preventDefault()
    event.stopPropagation()
    if (this.exclusionOperation) return
    if ((this.hasUnsavedEdits || this.draft?.saving) &&
      this.selected?.element === segment.translatedRange.startContainer.childNodes[segment.translatedRange.startOffset]) return
    if (this.hasUnsavedEdits || this.draft?.saving) {
      return this.confirmSelectionChange().then(allowed => {
        if (allowed && element.isConnected) return this.selectTarget(element, segment)
      })
    }
    return this.selectTarget(element, segment)
  }

  private selectTarget (element:HTMLElement, segment:ISegmentInfo) {
    const restoreError = this.resetDraft()
    if (restoreError) {
      this.end(restoreError)
      return Promise.resolve()
    }
    this.selected = {
      element: segment.translatedRange.startContainer.childNodes[segment.translatedRange.startOffset] as HTMLElement,
      segment
    }
    this.hovered = null
    this.removeOverlay('hover')
    this.listenToDocument(element.ownerDocument)
    this.scheduleFrame()
    this.panel.clearDetails()
    this.panel.setStatus(`Loading segment ${segment.segmentId}...`)
    const generation = ++this.selectionGeneration
    return this.service.getSegment(segment.segmentId).then(details => {
      if (!this.enabled || generation !== this.selectionGeneration) return
      this.preview = this.translator.createVisualEditorPreview(segment)
      this.selected.element = this.preview.element
      const text = details.draftTranslation?.text ?? details.acceptedTranslation?.text ?? segment.translatedHTML
      this.draft = {
        details,
        text,
        savedText: text,
        previewError: null,
        pendingRefresh: false,
        saving: null
      }
      if (details.draftTranslation) this.previewDraft()
      this.panel.showSegment(details, text)
      this.renderDraft()
      this.emitSelection(details)
    }).catch(error => {
      if (generation === this.selectionGeneration) {
        this.fail(error, 'Cannot load this segment. Select it again to retry.')
      }
    })
  }

  public clearSelection () {
    if (this.enabled && this.hasUnsavedEdits) {
      this.end('The translated content changed. Copy your unsaved translation before opening a new session.')
      return
    }
    const hadSelection = this.selected !== null
    const restoreError = this.resetDraft()
    if (restoreError) {
      this.end(restoreError)
      return
    }
    this.selectionGeneration++
    this.selected = null
    this.hovered = null
    this.removeOverlay('hover')
    this.removeOverlay('selected')
    this.panel?.clearDetails()
    if (this.enabled) this.panel.setStatus('Hover over translated text, then click to select it. Press Escape to clear.')
    if (hadSelection) {
      document.dispatchEvent(new CustomEvent('wt-editor-segment-selected', { detail: null }))
    }
  }

  public end (message:string) {
    if (!this.panel) return
    const unsavedText = this.hasUnsavedEdits ? this.draft.text : null
    this.context = null
    this.service.close()
    this.translator.setVisualEditorEnabled(false)
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer)
    this.expiryTimer = null
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    document.removeEventListener('translation-finished', this.onTranslated)
    window.removeEventListener('beforeunload', this.onBeforeUnload)
    this.stopObservingDocuments()
    const restoreError = this.resetDraft()
    this.clearSelection()
    this.panel.end(restoreError ? `${message} ${restoreError}` : message, unsavedText)
  }

  private get hasUnsavedEdits () {
    return this.draft !== null && this.draft.text !== this.draft.savedText
  }

  private get needsConfirmation () {
    return this.hasUnsavedEdits || (this.draft !== null && !this.draft.pendingRefresh &&
      (this.draft.details.status !== 1 || this.draft.details.acceptedTranslation?.text !== this.draft.text))
  }

  public async excludeSelected ():Promise<boolean> {
    const draft = this.draft
    if (!this.enabled || !draft || this.exclusionOperation) return false
    if ((this.hasUnsavedEdits || draft.saving) && !await this.confirmSelectionChange()) return false
    if (!this.enabled || this.draft !== draft) return false
    return await this.beginExclusionOperation(() => this.changeExclusion(draft.details.source.text, true))
  }

  public async includeText (text:string):Promise<boolean> {
    if (!this.enabled || this.exclusionOperation) return false
    if ((this.hasUnsavedEdits || this.draft?.saving) && !await this.confirmSelectionChange()) return false
    if (!this.enabled) return false
    return await this.beginExclusionOperation(() => this.changeExclusion(text, false))
  }

  public async refreshExclusions (retranslate = true):Promise<boolean> {
    if (!this.enabled) return false
    if (this.exclusionOperation) return await this.exclusionOperation
    if (retranslate) {
      if ((this.hasUnsavedEdits || this.draft?.saving) && !await this.confirmSelectionChange()) return false
      this.clearSelection()
      if (!this.enabled) return false
    }
    return await this.beginExclusionOperation(() => this.loadExclusions(retranslate, false))
  }

  private beginExclusionOperation (work:() => Promise<boolean>):Promise<boolean> {
    if (this.exclusionOperation) return this.exclusionOperation
    const operation = work().finally(() => {
      if (this.exclusionOperation === operation) this.exclusionOperation = null
      if (this.enabled) this.renderExclusions()
    })
    this.exclusionOperation = operation
    this.renderExclusions()
    return operation
  }

  private async changeExclusion (text:string, exclude:boolean):Promise<boolean> {
    const context = this.context
    try {
      if (exclude) await this.service.excludeTexts([text])
      else await this.service.includeTexts([text])
      if (this.context !== context || !this.enabled) return false
      this.clearSelection()
      if (!this.enabled) return false
      return await this.loadExclusions(true, true)
    }
    catch (error) {
      if (this.context === context && this.enabled) {
        this.exclusionError = 'Cannot change this exclusion. No local exclusion change was applied. Refresh or retry.'
        this.fail(error, this.exclusionError)
      }
      return false
    }
  }

  private async loadExclusions (retranslate:boolean, changed:boolean):Promise<boolean> {
    const context = this.context
    this.exclusionError = null
    try {
      const [exclusions] = await Promise.all([
        this.service.getExclusions(),
        retranslate ? this.refreshTranslations(context.targetLanguage) : Promise.resolve()
      ])
      if (this.context !== context || !this.enabled) return false
      this.exclusions = exclusions
      if (retranslate) this.panel.setStatus('Exclusions refreshed. Page translation has restarted using server exclusion decisions.')
      return true
    }
    catch (error) {
      if (this.context === context && this.enabled) {
        this.exclusionError = changed
          ? 'The exclusion change was saved, but refresh failed. Use Refresh exclusions; do not repeat the write.'
          : 'Cannot refresh exclusions. Use Refresh exclusions to retry.'
        this.fail(error, this.exclusionError)
      }
      return false
    }
  }

  private renderExclusions () {
    this.panel.setExclusions(this.exclusions?.texts ?? null, this.exclusionOperation !== null, this.exclusionError)
    this.renderDraft()
  }

  private resetDraft ():string | null {
    let error:string | null = null
    try {
      this.preview?.restore()
    }
    catch (cause) {
      error = `Cannot restore accepted page content. Reload the page before editing again.${cause instanceof Error ? ` ${cause.message}` : ''}`
    }
    this.preview = null
    this.draft = null
    return error
  }

  private editDraft (text:string) {
    if (!this.enabled || !this.draft || this.draft.saving) return
    this.draft.text = text
    this.previewDraft()
    this.renderDraft()
    this.panel.setStatus(this.hasUnsavedEdits
      ? 'Unsaved changes. This preview is visible only in editor mode.'
      : `Selected segment ${this.draft.details.id}`)
  }

  private previewDraft () {
    this.draft.previewError = null
    try {
      this.preview.update(this.draft.text)
    }
    catch (error) {
      this.draft.previewError = error instanceof Error ? error.message : 'Cannot preview this translation.'
    }
  }

  private renderDraft () {
    if (!this.draft) return
    this.panel.setDraftState({
      text: this.draft.text,
      dirty: this.hasUnsavedEdits,
      canConfirm: this.needsConfirmation,
      saving: this.draft.saving !== null || this.exclusionOperation !== null,
      error: getVisualEditorTranslationError(this.draft.text) || this.draft.previewError,
      refreshOnly: this.draft.pendingRefresh && !this.hasUnsavedEdits,
      issues: this.draft.details.acceptedTranslation?.validationIssues ?? this.draft.details.draftTranslation?.validationIssues ?? []
    })
  }

  private discardDraft () {
    if (!this.enabled || !this.draft || this.draft.saving) return
    this.draft.text = this.draft.savedText
    try {
      this.preview.restore()
      this.draft.previewError = null
    }
    catch (error) {
      this.draft.previewError = error instanceof Error ? error.message : 'Cannot restore the draft preview. Reload the page.'
      this.renderDraft()
      this.panel.setStatus('The page changed the edited content. Reload the page before editing again.')
      return
    }
    if (this.draft.details.draftTranslation || this.draft.pendingRefresh) this.previewDraft()
    this.renderDraft()
    this.panel.setStatus(`Selected segment ${this.draft.details.id}. Unsaved changes discarded.`)
  }

  public saveConfirmed ():Promise<boolean> {
    const draft = this.draft
    if (!this.enabled || !draft) return Promise.resolve(false)
    if (draft.saving) return draft.saving
    const validationError = getVisualEditorTranslationError(draft.text) || draft.previewError
    if (validationError) {
      this.renderDraft()
      this.panel.setStatus(`Cannot confirm the translation. ${validationError}`)
      return Promise.resolve(false)
    }
    if (!this.needsConfirmation && !draft.pendingRefresh) return Promise.resolve(true)
    draft.saving = this.performSave(draft).finally(() => {
      draft.saving = null
      if (this.draft === draft && this.enabled) this.renderDraft()
    })
    this.renderDraft()
    return draft.saving
  }

  private async performSave (draft:EditorDraft):Promise<boolean> {
    const segmentId = draft.details.id
    try {
      if (this.needsConfirmation) {
        await this.service.saveConfirmed(segmentId, draft.text)
        if (!this.enabled || this.draft !== draft) return false
        draft.pendingRefresh = true
        draft.savedText = draft.text
        this.onConfirmed()
        this.preview.confirm(draft.text)
      }
      const details = await this.service.getSegment(segmentId)
      if (!this.enabled || this.draft !== draft) return false
      if (details.status !== 1 || typeof details.acceptedTranslation?.text !== 'string') {
        throw new Error('The confirmed translation is not available in segment details yet.')
      }
      this.preview.confirm(details.acceptedTranslation.text)
      draft.text = details.acceptedTranslation.text
      draft.savedText = draft.text
      draft.details = details
      draft.pendingRefresh = false
      this.panel.showSegment(details, draft.text)
      this.renderDraft()
      this.panel.setStatus('Translation saved and confirmed.')
      this.emitSelection(details)
      return true
    }
    catch (error) {
      if (this.enabled && this.draft === draft) {
        this.fail(error, draft.pendingRefresh
          ? 'Translation confirmed, but details could not be refreshed. Use Refresh details without saving again.'
          : 'Cannot confirm the translation. Your unsaved text has been kept. Correct any validation issue or retry.')
      }
      return false
    }
  }

  private confirmSelectionChange ():Promise<boolean> {
    const generation = this.selectionGeneration
    const draft = this.draft
    if (draft?.saving) {
      return draft.saving.then(saved => saved && this.enabled && generation === this.selectionGeneration)
    }
    return this.panel.confirmUnsavedChanges().then(async choice => {
      if (!this.enabled || generation !== this.selectionGeneration) return false
      if (choice === 'cancel') return false
      if (choice === 'save') {
        const saved = await this.saveConfirmed()
        return saved && this.enabled && generation === this.selectionGeneration
      }
      this.discardDraft()
      return true
    })
  }

  private requestClearSelection (message?:string):Promise<void> | undefined {
    const clear = () => {
      this.clearSelection()
      if (message && this.enabled) this.panel.setStatus(message)
    }
    if (this.hasUnsavedEdits || this.draft?.saving) {
      return this.confirmSelectionChange().then(allowed => {
        if (allowed) clear()
      })
    }
    clear()
  }

  private requestClose ():boolean | Promise<boolean> {
    const close = () => {
      this.end('Visual editor closed.')
      return true
    }
    if (this.enabled && (this.hasUnsavedEdits || this.draft?.saving)) {
      return this.confirmSelectionChange().then(allowed => allowed && close())
    }
    return close()
  }

  private emitSelection (details:IVisualEditorDetails) {
    document.dispatchEvent(new CustomEvent('wt-editor-segment-selected', {
      detail: {
        websiteId: this.context.websiteId,
        targetLanguage: this.context.targetLanguage,
        segment: details
      }
    }))
  }

  private readonly onBeforeUnload = (event:BeforeUnloadEvent) => {
    if (!this.hasUnsavedEdits) return
    event.preventDefault()
    event.returnValue = ''
  }

  public languageChanged (language:string) {
    if (this.context && language !== this.context.targetLanguage) {
      this.end('The language changed. Open a new editor session for this language.')
    }
  }

  private readonly onKeyDown = (event:KeyboardEvent) => {
    if (event.key === 'Escape') {
      this.panel?.stopDragging()
      this.requestClearSelection()
    }
  }

  private readonly onDocumentClick = (event:MouseEvent) => {
    if (!this.enabled || this.panel.containsEvent(event)) return
    const path = event.composedPath()
    const element = path[0] as HTMLElement
    const segment = element?.nodeType === Node.ELEMENT_NODE
      ? this.translator.selectSegmentInformation(element)
      : null
    if (!segment || segment.segmentId <= 0) this.requestClearSelection()
  }

  private readonly onTranslated = () => {
    if (!this.enabled) return
    if (this.loadingSegments) return
    const context = this.context
    this.loadingSegments = true
    this.service.getSegments().then(segments => {
      if (this.context !== context || !this.enabled || this.selected) return
      this.panel.setStatus(`${segments.length} editor records loaded. Hover over translated text and click to select it.`)
    }).catch(error => {
      if (this.context === context) {
        this.fail(error, 'Cannot load editor records. Click translated text to request its details directly.')
      }
    }).finally(() => {
      this.loadingSegments = false
    })
  }

  private readonly onDocumentRootsChanged = (records:MutationRecord[]) => {
    if (this.enabled && records.some(record =>
      [...record.addedNodes, ...record.removedNodes].some(node => this.containsDocumentRoot(node))
    )) {
      this.syncDocuments()
    }
  }

  private containsDocumentRoot (node:Node) {
    if (node.nodeType !== Node.ELEMENT_NODE) return false
    const element = node as Element
    return element.localName === 'iframe' || element.shadowRoot !== null ||
      [...element.querySelectorAll('*')].some(child => child.localName === 'iframe' || child.shadowRoot !== null)
  }

  private readonly onIframeLoad = () => this.syncDocuments()

  private syncDocuments () {
    if (!this.enabled || !this.documentObserver) return
    const roots = DOMExtensions.selectObservableRoots()
    const documents = new Set<Document>()
    const iframes = new Set<HTMLIFrameElement>()
    roots.forEach(root => {
      const doc = root.ownerDocument
      documents.add(doc)
      this.listenToDocument(doc)
      root.querySelectorAll('iframe').forEach(iframe => {
        iframes.add(iframe)
        if (!this.iframes.has(iframe)) {
          iframe.addEventListener('load', this.onIframeLoad)
          this.iframes.add(iframe)
        }
      })
    })
    this.documents.forEach(doc => {
      if (!documents.has(doc)) this.unlistenToDocument(doc)
    })
    this.iframes.forEach(iframe => {
      if (!iframes.has(iframe)) {
        iframe.removeEventListener('load', this.onIframeLoad)
        this.iframes.delete(iframe)
      }
    })
    this.documentObserver.disconnect()
    roots.forEach(root => this.documentObserver.observe(root, {
      childList: true,
      subtree: true
    }))
    if (this.selected && !documents.has(this.selected.element.ownerDocument)) this.clearSelection()
    else if (this.hovered && !documents.has(this.hovered.element.ownerDocument)) this.leave()
  }

  private stopObservingDocuments () {
    this.documentObserver?.disconnect()
    this.documentObserver = null
    this.iframes.forEach(iframe => iframe.removeEventListener('load', this.onIframeLoad))
    this.iframes.clear()
    this.documents.forEach(doc => this.unlistenToDocument(doc))
  }

  private unlistenToDocument (doc:Document) {
    doc.removeEventListener('keydown', this.onKeyDown)
    doc.removeEventListener('click', this.onDocumentClick, true)
    this.documents.delete(doc)
  }

  private listenToDocument (doc:Document) {
    if (!this.documents.has(doc)) {
      doc.addEventListener('keydown', this.onKeyDown)
      doc.addEventListener('click', this.onDocumentClick, true)
      this.documents.add(doc)
    }
  }

  private scheduleFrame () {
    if (this.frame !== null) return
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      if (!this.enabled) return
      if (this.selected && !this.connected(this.selected)) this.clearSelection()
      if (this.hovered && !this.connected(this.hovered)) this.leave()
      this.paint('hover', this.hovered)
      this.paint('selected', this.selected)
      if (this.selected || this.hovered) this.scheduleFrame()
    })
  }

  private connected (target:EditorTarget) {
    const range = target.segment.translatedRange
    const frame = target.element.ownerDocument.defaultView?.frameElement
    return target.element.isConnected && range.startContainer.isConnected &&
      range.endContainer.isConnected && (!frame || frame.isConnected)
  }

  private paint (kind:string, target:EditorTarget | null) {
    if (!target) {
      this.removeOverlay(kind)
      return
    }
    const doc = target.element.ownerDocument
    let overlay = this.overlays.get(kind)
    if (overlay && overlay.ownerDocument !== doc) {
      this.removeOverlay(kind)
      overlay = null
    }
    if (!overlay) {
      overlay = doc.createElement('div')
      overlay.setAttribute('translate', 'no')
      overlay.setAttribute('aria-hidden', 'true')
      overlay.dataset.wtEditorHighlight = kind
      overlay.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483646;'
      doc.documentElement.appendChild(overlay)
      this.overlays.set(kind, overlay)
    }
    const rects = Array.from(target.segment.translatedRange.getClientRects())
      .filter(rect => rect.width > 0 && rect.height > 0)
    while (overlay.children.length > rects.length) overlay.lastElementChild.remove()
    rects.forEach((rect, index) => {
      let box = overlay.children[index] as HTMLElement
      if (!box) {
        box = doc.createElement('div')
        box.style.cssText = `position:fixed;pointer-events:none;box-sizing:border-box;border:2px ${kind === 'selected' ? 'solid #d97706' : 'dashed #2563eb'};`
        overlay.appendChild(box)
      }
      const styles = {
        left: `${rect.left - 2}px`,
        top: `${rect.top - 2}px`,
        width: `${rect.width + 4}px`,
        height: `${rect.height + 4}px`
      }
      Object.entries(styles).forEach(([name, value]) => {
        if (box.style.getPropertyValue(name) !== value) box.style.setProperty(name, value)
      })
    })
  }

  private removeOverlay (kind:string) {
    this.overlays.get(kind)?.remove()
    this.overlays.delete(kind)
  }

  private fail (error:unknown, message:string) {
    if (axios.isCancel(error)) return
    const status = axios.isAxiosError(error) ? error.response?.status : null
    if (status === 401 || status === 403 || (this.context && !this.service.active)) {
      this.end('The editor session is expired or no longer authorized. Open a new editor session.')
    }
    else {
      this.panel?.setStatus(`${message}${status ? ` (HTTP ${status})` : ''}`)
    }
  }
}
