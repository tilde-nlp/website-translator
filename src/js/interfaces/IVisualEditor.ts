export interface IVisualEditorSession {
  accessToken: string
  expiresIn: number
  websiteId: string
  targetLanguage: string
  sessionId: string
  pageUrl: string
}

export type VisualEditorContext = Omit<IVisualEditorSession, 'accessToken'>

export interface IVisualEditorSegment {
  segmentId: number
  segmentTranslationId: number
  source: string
  acceptedTranslation: string | null
  draftTranslation: string | null
  targetLanguage: string
  status: number
  acceptedTranslationId: number | null
  draftTranslationId: number | null
  page: string
  isSeo: boolean
  tag: string | null
  attribute: string | null
  referencedAttribute: string | null
}

export interface IVisualEditorSegmentsResponse {
  segments: IVisualEditorSegment[]
  hasMore: boolean
  nextFrom: number | null
}

interface IEditorText {
  text: string
  wordCount: number
  characterCount: number
}

export interface IEditorValidationIssue {
  ruleCode: string
  severity: string | number
  message: string
  sourceText: string
  targetText: string
}

export interface IVisualEditorDraft {
  id: number
  text: string
  language: string
  status: number
  origin: number
  validationIssues: IEditorValidationIssue[]
}

interface IEditorTranslation extends IEditorText {
  id: number
  origin: number
  validationIssues: IEditorValidationIssue[]
}

export interface IVisualEditorDetails {
  id: number
  sourceLanguage: string
  targetLanguage: string
  source: IEditorText
  acceptedTranslation: IEditorTranslation | null
  draftTranslation: IEditorTranslation | null
  status: number
  reportComment: string | null
  page: string
  elementTypes: string[]
  contentLocations: string[]
  firstSeen: string | null
  lastSeen: string | null
  relatedSegments: Array<{
    id: number
    page: string
    acceptedTranslation: string | null
    draftTranslation: string | null
  }>
  history: Array<{ id: number, text: string, origin: number, createdAt: string | null }>
}
