import { normalizeLanguageCode } from '../Common'

export interface IExcludedText {
  text:string
  textId:string
}

export interface ISegmentExclusions {
  pageUrl:string
  targetLanguage:string
  texts:IExcludedText[]
}

export function validateSegmentExclusions (data:ISegmentExclusions, pageUrl:string, language:string):ISegmentExclusions {
  if (!data || typeof data.pageUrl !== 'string' || typeof data.targetLanguage !== 'string' ||
    normalizeLanguageCode(data.targetLanguage) !== normalizeLanguageCode(language) ||
    !Array.isArray(data.texts) || data.texts.some(item =>
    !item || typeof item.text !== 'string' || !item.text.trim() ||
      typeof item.textId !== 'string' || !item.textId
  )) {
    throw new Error('Invalid segment exclusion response.')
  }
  const expected = new URL(pageUrl, window.location.href)
  const actual = new URL(data.pageUrl)
  if (actual.origin !== expected.origin || actual.pathname !== expected.pathname) {
    throw new Error('Segment exclusions belong to another page.')
  }
  return data
}

export function validateExclusionTexts (texts:string[]) {
  if (!Array.isArray(texts) || texts.length < 1 || texts.length > 100 ||
    texts.some(text => typeof text !== 'string' || !text.trim())) {
    throw new Error('Provide between 1 and 100 nonblank source texts.')
  }
}
