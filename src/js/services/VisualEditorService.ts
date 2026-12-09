import axios from 'axios'
import { normalizeLanguageCode } from '../Common'
import { IPluginOptions } from '../interfaces/IPluginOptions'
import { IVisualEditorDetails, IVisualEditorDraft, IVisualEditorSegment, IVisualEditorSegmentsResponse, IVisualEditorSession, VisualEditorContext } from '../interfaces/IVisualEditor'
import { getWebsiteTranslationUrl } from './WebsiteService'
import { TranslationMode } from '../enums/TranslationMode'
import { ISegmentExclusions, validateExclusionTexts, validateSegmentExclusions } from './SegmentExclusions'

export const MAX_VISUAL_EDITOR_DRAFT_LENGTH = 5000

export function getVisualEditorDraftError (text:string):string | null {
  if (typeof text !== 'string' || !text.trim()) return 'Enter a non-blank translation.'
  if (text.length > MAX_VISUAL_EDITOR_DRAFT_LENGTH) return 'Translations cannot exceed 5,000 characters.'
  return null
}

export function consumeVisualEditorCode ():string | null {
  const url = new URL(window.location.href)
  let fragment = url.hash.slice(1)
  let code:string | null = null
  let match:RegExpExecArray | null
  while ((match = /(^|[?&])wt-editor-code=([^&]*)/.exec(fragment))) {
    if (code === null) {
      code = new URLSearchParams(`code=${match[2]}`).get('code')
    }
    const before = fragment.slice(0, match.index)
    const after = fragment.slice(match.index + match[0].length)
    const separator = before && after.startsWith('&') ? match[1] : ''
    fragment = before + separator + after.replace(/^&/, '')
  }
  if (code !== null) {
    url.hash = fragment
    window.history.replaceState(window.history.state, '', url.href)
  }
  return code
}

export class VisualEditorService {
  private accessToken:string | null = null
  private expiresAt = 0
  private targetLanguage:string | null = null
  private exchanged = false
  private readonly cancelSource = axios.CancelToken.source()
  private readonly websiteUrl:string

  constructor (private readonly options:IPluginOptions) {
    this.websiteUrl = getWebsiteTranslationUrl(options)
  }

  public get active () {
    return this.accessToken !== null && Date.now() < this.expiresAt
  }

  public async exchange (code:string):Promise<VisualEditorContext> {
    if (this.exchanged) {
      throw new Error('Create a new visual editor session instead of reusing its code.')
    }
    this.exchanged = true
    const base = new URL(`${this.websiteUrl}/`, window.location.href)
    const url = new URL('../../visual-editor/sessions/exchange', base).href
    const { data } = await axios.post<IVisualEditorSession>(url, { code }, {
      cancelToken: this.cancelSource.token
    }).finally(() => {
      // SPA routers can restore their initial fragment while the exchange is pending.
      const restoredCode = consumeVisualEditorCode()
      if (restoredCode !== null && restoredCode !== code) {
        throw new Error('The visual editor session changed. Open a new editor session.')
      }
    })
    this.cancelSource.token.throwIfRequested()
    if (typeof data.accessToken !== 'string' || !data.accessToken ||
      !Number.isFinite(data.expiresIn) || data.expiresIn <= 0 ||
      typeof data.websiteId !== 'string' ||
      data.websiteId.toLowerCase() !== this.options.api.clientId.toLowerCase() ||
      typeof data.targetLanguage !== 'string' || typeof data.sessionId !== 'string' ||
      typeof data.pageUrl !== 'string') {
      throw new Error('Invalid visual editor session response.')
    }
    const page = new URL(data.pageUrl, window.location.href)
    if (page.origin !== window.location.origin || page.pathname !== window.location.pathname ||
      page.search !== window.location.search || page.hash !== window.location.hash) {
      throw new Error('The visual editor session belongs to another page.')
    }
    const targetLanguage = normalizeLanguageCode(data.targetLanguage)
    if (this.options.translation.mode === TranslationMode.WORD_COUNT ||
      targetLanguage === this.options.sourceLanguage ||
      !this.options.translation.targetLanguages.includes(targetLanguage)) {
      throw new Error('The visual editor session requires a supported translated language.')
    }
    this.accessToken = data.accessToken
    this.targetLanguage = targetLanguage
    this.expiresAt = Date.now() + data.expiresIn * 1000
    return {
      expiresIn: data.expiresIn,
      websiteId: data.websiteId,
      targetLanguage,
      sessionId: data.sessionId,
      pageUrl: data.pageUrl
    }
  }

  public async getSegments ():Promise<IVisualEditorSegment[]> {
    const segments = new Map<number, IVisualEditorSegment>()
    const count = 100
    let from = 0
    while (true) {
      this.cancelSource.token.throwIfRequested()
      const { data } = await axios.get<IVisualEditorSegmentsResponse>(`${this.websiteUrl}/visual-editor/segments`, {
        ...this.requestOptions(),
        params: {
          from,
          count
        }
      })
      this.cancelSource.token.throwIfRequested()
      if (!data || !Array.isArray(data.segments) ||
        data.segments.some(item => !item || !Number.isSafeInteger(item.segmentId) || item.segmentId <= 0) ||
        typeof data.hasMore !== 'boolean' ||
        (data.hasMore
          ? !Number.isSafeInteger(data.nextFrom) || data.nextFrom <= from
          : data.nextFrom !== null)) {
        throw new Error('Invalid visual editor segment list.')
      }
      data.segments.forEach(segment => {
        if (!segments.has(segment.segmentId)) segments.set(segment.segmentId, segment)
      })
      if (!data.hasMore) return [...segments.values()]
      from = data.nextFrom
    }
  }

  public async getSegment (id:number):Promise<IVisualEditorDetails> {
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error('A source segment ID is required.')
    }
    const { data } = await axios.get<IVisualEditorDetails>(
      `${this.websiteUrl}/visual-editor/segments/${id}`, this.requestOptions()
    )
    this.cancelSource.token.throwIfRequested()
    if (data.id !== id || !data.source || typeof data.source.text !== 'string' ||
      typeof data.targetLanguage !== 'string' ||
      normalizeLanguageCode(data.targetLanguage) !== this.targetLanguage) {
      throw new Error('Invalid visual editor segment details.')
    }
    return data
  }

  public async saveDraft (segmentId:number, text:string):Promise<IVisualEditorDraft> {
    if (!Number.isSafeInteger(segmentId) || segmentId <= 0) {
      throw new Error('A source segment ID is required.')
    }
    const validationError = getVisualEditorDraftError(text)
    if (validationError) throw new Error(validationError)
    const { data } = await axios.post<IVisualEditorDraft>(
      `${this.websiteUrl}/visual-editor/segments/${segmentId}/draft`,
      { text },
      this.requestOptions()
    )
    this.cancelSource.token.throwIfRequested()
    if (!data || !Number.isSafeInteger(data.id) || data.id <= 0 ||
      typeof data.text !== 'string' || getVisualEditorDraftError(data.text) ||
      typeof data.language !== 'string' || normalizeLanguageCode(data.language) !== this.targetLanguage ||
      data.status !== 0 || (data.origin !== 0 && data.origin !== 1) ||
      !Array.isArray(data.validationIssues) || data.validationIssues.some(issue =>
      !issue || typeof issue.ruleCode !== 'string' || typeof issue.message !== 'string' ||
        typeof issue.sourceText !== 'string' || typeof issue.targetText !== 'string' ||
        (typeof issue.severity !== 'string' && typeof issue.severity !== 'number')
    )) {
      throw new Error('Invalid visual editor draft response.')
    }
    return data
  }

  public async getExclusions ():Promise<ISegmentExclusions> {
    const { data } = await axios.get<ISegmentExclusions>(
      `${this.websiteUrl}/visual-editor/segment-exclusions`, this.requestOptions()
    )
    this.cancelSource.token.throwIfRequested()
    return validateSegmentExclusions(data, window.location.href, this.targetLanguage)
  }

  public async excludeTexts (texts:string[]):Promise<void> {
    validateExclusionTexts(texts)
    await axios.post<void>(`${this.websiteUrl}/visual-editor/segment-exclusions`, { texts }, this.requestOptions())
    this.cancelSource.token.throwIfRequested()
  }

  public async includeTexts (texts:string[]):Promise<void> {
    validateExclusionTexts(texts)
    await axios.delete<void>(`${this.websiteUrl}/visual-editor/segment-exclusions`, {
      ...this.requestOptions(),
      data: { texts }
    })
    this.cancelSource.token.throwIfRequested()
  }

  public close () {
    this.accessToken = null
    this.expiresAt = 0
    this.cancelSource.cancel()
  }

  private requestOptions () {
    if (!this.active) {
      throw new Error('The visual editor session has expired. Create a new session.')
    }
    return {
      cancelToken: this.cancelSource.token,
      headers: { Authorization: `Bearer ${this.accessToken}` }
    }
  }
}
