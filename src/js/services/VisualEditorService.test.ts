import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import axios from 'axios'
import { pluginOptions } from '../models/PluginOptions'
import { IVisualEditorDraft, IVisualEditorSegment } from '../interfaces/IVisualEditor'
import { consumeVisualEditorCode, VisualEditorService } from './VisualEditorService'

jest.mock('axios')

const post = axios.post as jest.Mock
const get = axios.get as jest.Mock
const remove = axios.delete as jest.Mock
const cancel = jest.fn()
const realAxios = jest.requireActual('axios') as typeof axios
const response = {
  accessToken: 'editor-only-token',
  expiresIn: 1800,
  websiteId: 'website-1',
  targetLanguage: 'lv',
  sessionId: 'session-1',
  pageUrl: 'https://widget.example/page'
}

function segment (segmentId:number):IVisualEditorSegment {
  return {
    segmentId,
    segmentTranslationId: segmentId + 100,
    source: `Source ${segmentId}`,
    acceptedTranslation: null,
    draftTranslation: null,
    targetLanguage: 'lv',
    status: 4,
    acceptedTranslationId: null,
    draftTranslationId: null,
    page: response.pageUrl,
    isSeo: false,
    tag: null,
    attribute: null,
    referencedAttribute: null
  }
}

function page (ids:number[], nextFrom:number | null = null) {
  return {
    segments: ids.map(segment),
    hasMore: nextFrom !== null,
    nextFrom
  }
}

function draft (text = 'Edited translation'):IVisualEditorDraft {
  return {
    id: 71002,
    text,
    language: 'LV',
    status: 0,
    origin: 1,
    validationIssues: []
  }
}

function service (direct = false) {
  return new VisualEditorService({
    ...pluginOptions,
    api: {
      ...pluginOptions.api,
      url: 'https://api.example',
      clientId: 'website-1',
      websiteTranslationUrl: direct ? 'https://local.example/translate/website/' : undefined
    },
    translation: {
      ...pluginOptions.translation,
      targetLanguages: ['lv']
    }
  })
}

describe('VisualEditorService', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    get.mockReset()
    remove.mockReset()
    ;(axios.CancelToken.source as jest.Mock).mockImplementation(() => {
      const source = realAxios.CancelToken.source()
      return {
        token: source.token,
        cancel: () => {
          cancel()
          source.cancel()
        }
      }
    })
    window.history.replaceState({ host: true }, '', '/page')
    post.mockResolvedValue({ data: response })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('reads session-scoped exclusions using only editor authorization', async () => {
    const client = service(true)
    await client.exchange('code')
    const exclusions = {
      pageUrl: response.pageUrl,
      targetLanguage: 'lv',
      texts: [{
        text: ' Original source ',
        textId: 'opaque-backend-identity'
      }]
    }
    get.mockResolvedValueOnce({ data: exclusions })
    await expect(client.getExclusions()).resolves.toEqual(exclusions)
    expect(get).toHaveBeenCalledWith(
      'https://local.example/translate/website/website-1/visual-editor/segment-exclusions',
      {
        cancelToken: expect.anything(),
        headers: { Authorization: 'Bearer editor-only-token' }
      }
    )
  })

  it.each(['exclude', 'include'])('submits original texts for %s without page or language overrides and accepts 204', async action => {
    const client = service(true)
    await client.exchange('code')
    const texts = [' Original\n source ', '<g id="1">Source</g>']
    const url = 'https://local.example/translate/website/website-1/visual-editor/segment-exclusions'
    if (action === 'exclude') {
      post.mockResolvedValueOnce({ status: 204 })
      await expect(client.excludeTexts(texts)).resolves.toBeUndefined()
      expect(post).toHaveBeenLastCalledWith(url, { texts }, {
        cancelToken: expect.anything(),
        headers: { Authorization: 'Bearer editor-only-token' }
      })
    }
    else {
      remove.mockResolvedValueOnce({ status: 204 })
      await expect(client.includeTexts(texts)).resolves.toBeUndefined()
      expect(remove).toHaveBeenCalledWith(url, {
        data: { texts },
        cancelToken: expect.anything(),
        headers: { Authorization: 'Bearer editor-only-token' }
      })
    }
  })

  it.each([
    {
      name: 'empty collection',
      texts: []
    },
    {
      name: 'blank text',
      texts: [' ']
    },
    {
      name: 'mixed valid and blank texts',
      texts: ['valid', '']
    },
    {
      name: 'more than 100 texts',
      texts: Array.from({ length: 101 }, () => 'source')
    }
  ])(
    'rejects $name without issuing an exclusion write',
    async ({ texts }) => {
      const client = service()
      await client.exchange('code')
      const calls = post.mock.calls.length
      await expect(client.excludeTexts(texts)).rejects.toThrow('1 and 100')
      await expect(client.includeTexts(texts)).rejects.toThrow('1 and 100')
      expect(post).toHaveBeenCalledTimes(calls)
      expect(remove).not.toHaveBeenCalled()
    }
  )

  it('accepts exactly 100 nonblank source texts', async () => {
    const client = service()
    await client.exchange('code')
    post.mockResolvedValueOnce({ status: 204 })
    const texts = Array.from({ length: 100 }, (_, index) => `Source ${index}`)
    await client.excludeTexts(texts)
    expect(post.mock.calls[1][1]).toEqual({ texts })
  })

  it.each([400, 401, 403, 404, 409, 429])('propagates exclusion write HTTP %i without retrying', async status => {
    const client = service()
    await client.exchange('code')
    const failure = { response: { status } }
    post.mockRejectedValueOnce(failure)
    await expect(client.excludeTexts(['Source'])).rejects.toBe(failure)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('rejects exclusion lists for a different target language', async () => {
    const client = service()
    await client.exchange('code')
    get.mockResolvedValueOnce({
      data: {
        pageUrl: response.pageUrl,
        targetLanguage: 'et',
        texts: []
      }
    })
    await expect(client.getExclusions()).rejects.toThrow('Invalid segment exclusion')
  })

  it('cancels a late exclusion read when the editor session closes', async () => {
    const client = service()
    await client.exchange('code')
    let resolveRead:(value:unknown) => void
    get.mockImplementationOnce(() => new Promise(resolve => {
      resolveRead = resolve
    }))
    const reading = client.getExclusions()
    client.close()
    resolveRead({
      data: {
        pageUrl: response.pageUrl,
        targetLanguage: 'lv',
        texts: []
      }
    })
    await expect(reading).rejects.toMatchObject({ __CANCEL__: true })
  })

  it.each([
    ['#wt-editor-code=one%2Btwo', ''],
    ['#section&wt-editor-code=one%2Btwo&keep=a%20b', '#section&keep=a%20b'],
    ['#/products?wt-editor-code=one%2Btwo&keep=1', '#/products?keep=1'],
    ['#/products?keep=1&wt-editor-code=one%2Btwo', '#/products?keep=1'],
    ['#wt-editor-code=one%2Btwo&wt-editor-code=duplicate', '']
  ])('consumes and scrubs %s while preserving other fragment state', (hash, expectedHash) => {
    window.history.replaceState({ host: true }, '', `/page?campaign=test${hash}`)
    expect(consumeVisualEditorCode()).toBe('one+two')
    expect(window.location.hash).toBe(expectedHash)
    expect(window.location.search).toBe('?campaign=test')
    expect(window.history.state).toEqual({ host: true })
    expect(consumeVisualEditorCode()).toBeNull()
  })

  it('leaves non-editor fragments untouched', () => {
    window.history.replaceState({}, '', '/page#/products?keep=a%20b')
    expect(consumeVisualEditorCode()).toBeNull()
    expect(window.location.hash).toBe('#/products?keep=a%20b')
  })

  it('exchanges once without widget authorization or origin headers', async () => {
    const client = service()
    const context = await client.exchange('one-use-code')
    expect(post).toHaveBeenCalledWith(
      'https://api.example/api/websitetranslationservice/translate/visual-editor/sessions/exchange',
      { code: 'one-use-code' },
      { cancelToken: expect.anything() }
    )
    expect(context).not.toHaveProperty('accessToken')
    await expect(client.exchange('one-use-code')).rejects.toThrow('new visual editor session')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('never retries a failed code exchange', async () => {
    post.mockRejectedValueOnce(new Error('Unavailable'))
    const client = service()
    await expect(client.exchange('used-code')).rejects.toThrow('Unavailable')
    await expect(client.exchange('used-code')).rejects.toThrow('new visual editor session')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('scrubs an editor code restored by SPA routing while the exchange is pending', async () => {
    window.history.replaceState({ navigationId: 1 }, '', '/page#wt-editor-code=one-use-code')
    expect(consumeVisualEditorCode()).toBe('one-use-code')
    post.mockImplementationOnce(async () => {
      window.history.replaceState({ navigationId: 2 }, '', '/page#wt-editor-code=one-use-code')
      return { data: response }
    })
    await expect(service().exchange('one-use-code')).resolves.toMatchObject({
      pageUrl: response.pageUrl
    })
    expect(window.location.hash).toBe('')
    expect(window.history.state).toEqual({ navigationId: 2 })
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('preserves hash routing and rejects actual route changes during the exchange', async () => {
    post.mockImplementationOnce(async () => {
      window.history.replaceState({ navigationId: 2 }, '', '/page#/other?wt-editor-code=code&keep=1')
      return { data: response }
    })
    await expect(service().exchange('code')).rejects.toThrow('another page')
    expect(window.location.hash).toBe('#/other?keep=1')
  })

  it('scrubs a restored code even when exchange fails, without retrying', async () => {
    post.mockImplementationOnce(async () => {
      window.history.replaceState({}, '', '/page#wt-editor-code=code')
      throw new Error('Unavailable')
    })
    const client = service()
    await expect(client.exchange('code')).rejects.toThrow('Unavailable')
    expect(window.location.hash).toBe('')
    await expect(client.exchange('code')).rejects.toThrow('new visual editor session')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('rejects a different editor code introduced while exchange is pending', async () => {
    post.mockImplementationOnce(async () => {
      window.history.replaceState({}, '', '/page#wt-editor-code=another-code')
      return { data: response }
    })
    await expect(service().exchange('code')).rejects.toThrow('session changed')
    expect(window.location.hash).toBe('')
    expect(get).not.toHaveBeenCalled()
  })

  it('uses the direct service base and a separate editor bearer token for scoped reads', async () => {
    const client = service(true)
    await client.exchange('code')
    get.mockResolvedValueOnce({ data: page([]) })
    await client.getSegments()
    expect(post.mock.calls[0][0]).toBe('https://local.example/translate/visual-editor/sessions/exchange')
    expect(get).toHaveBeenCalledWith(
      'https://local.example/translate/website/website-1/visual-editor/segments',
      {
        cancelToken: expect.anything(),
        headers: { Authorization: 'Bearer editor-only-token' },
        params: {
          from: 0,
          count: 100
        }
      }
    )
  })

  it('follows provider offsets with a fixed page size and preserves provider ordering and credentials', async () => {
    const first = page([9, 3], 250)
    const last = page([8, 1])
    get.mockResolvedValueOnce({ data: first }).mockResolvedValueOnce({ data: last })
    const client = service()
    await client.exchange('code')
    await expect(client.getSegments()).resolves.toEqual([...first.segments, ...last.segments])
    expect(get).toHaveBeenCalledTimes(2)
    expect(get.mock.calls.map(call => call[1].params)).toEqual([
      {
        from: 0,
        count: 100
      }, {
        from: 250,
        count: 100
      }
    ])
    const firstRequest = get.mock.calls[0][1]
    get.mock.calls.forEach(([url, options]) => {
      expect(url).toBe(get.mock.calls[0][0])
      expect(options.headers).toEqual({ Authorization: `Bearer ${response.accessToken}` })
      expect(options.cancelToken).toBe(firstRequest.cancelToken)
    })
  })

  it('continues through empty and partial intermediate pages until hasMore is false', async () => {
    get.mockResolvedValueOnce({ data: page([], 100) })
      .mockResolvedValueOnce({ data: page([4], 300) })
      .mockResolvedValueOnce({ data: page([], 600) })
      .mockResolvedValueOnce({ data: page([2]) })
    const client = service()
    await client.exchange('code')
    await expect(client.getSegments()).resolves.toEqual([segment(4), segment(2)])
    expect(get.mock.calls.map(call => call[1].params)).toEqual([
      {
        from: 0,
        count: 100
      },
      {
        from: 100,
        count: 100
      },
      {
        from: 300,
        count: 100
      },
      {
        from: 600,
        count: 100
      }
    ])
  })

  it.each([
    {
      name: 'empty',
      ids: []
    },
    {
      name: 'partial',
      ids: [4]
    },
    {
      name: 'full',
      ids: Array.from({ length: 100 }, (_, index) => index + 1)
    }
  ])('stops after a $name terminal page without requesting another page', async ({ ids }) => {
    get.mockResolvedValueOnce({ data: page(ids) })
    const client = service()
    await client.exchange('code')
    await expect(client.getSegments()).resolves.toEqual(ids.map(segment))
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('deduplicates within and across pages by segmentId, keeping the first occurrence and its position', async () => {
    const first = page([7, 2, 7], 100)
    first.segments[2].source = 'Duplicate on first page'
    const last = page([2, 5, 7])
    last.segments[0].source = 'Duplicate on last page'
    get.mockResolvedValueOnce({ data: first }).mockResolvedValueOnce({ data: last })
    const client = service()
    await client.exchange('code')
    await expect(client.getSegments()).resolves.toEqual([segment(7), segment(2), segment(5)])
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('rejects a later-page failure instead of returning partial results or retrying', async () => {
    get.mockResolvedValueOnce({ data: page([1], 100) })
      .mockRejectedValueOnce(new Error('List unavailable'))
    const client = service()
    await client.exchange('code')
    await expect(client.getSegments()).rejects.toThrow('List unavailable')
    expect(get).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each([
    {
      name: 'legacy array',
      data: []
    },
    {
      name: 'null response',
      data: null
    },
    {
      name: 'missing continuation flag',
      data: {
        segments: [],
        nextFrom: null
      }
    },
    {
      name: 'null continuation offset',
      data: {
        segments: [],
        hasMore: true,
        nextFrom: null
      }
    },
    {
      name: 'unchanged offset',
      data: {
        segments: [],
        hasMore: true,
        nextFrom: 0
      }
    },
    {
      name: 'fractional offset',
      data: {
        segments: [],
        hasMore: true,
        nextFrom: 0.5
      }
    },
    {
      name: 'string offset',
      data: {
        segments: [],
        hasMore: true,
        nextFrom: '100'
      }
    },
    {
      name: 'non-null terminal offset',
      data: {
        segments: [],
        hasMore: false,
        nextFrom: 100
      }
    },
    {
      name: 'invalid segment ID',
      data: {
        segments: [{ segmentId: 0 }],
        hasMore: false,
        nextFrom: null
      }
    }
  ])('rejects a malformed $name explicitly without continuing', async ({ data }) => {
    get.mockResolvedValueOnce({ data })
    const client = service()
    await client.exchange('code')
    await expect(client.getSegments()).rejects.toThrow('Invalid visual editor segment list')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('rejects a backward offset on a later page instead of looping', async () => {
    get.mockResolvedValueOnce({ data: page([1], 100) }).mockResolvedValueOnce({ data: page([2], 50) })
    const client = service()
    await client.exchange('code')
    await expect(client.getSegments()).rejects.toThrow('Invalid visual editor segment list')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it.each([null, 200])('cancels pending pagination on close even if a page with nextFrom=%s resolves late', async (nextFrom) => {
    let resolvePage:(value:{ data:ReturnType<typeof page> }) => void
    let pageRequested:() => void
    const requested = new Promise<void>(resolve => {
      pageRequested = resolve
    })
    get.mockResolvedValueOnce({ data: page([1], 100) }).mockImplementationOnce(() => {
      pageRequested()
      return new Promise(resolve => {
        resolvePage = resolve
      })
    })
    const client = service()
    await client.exchange('code')
    const pending = client.getSegments()
    await requested
    expect(get).toHaveBeenCalledTimes(2)
    const cancelled = expect(pending).rejects.toHaveProperty('__CANCEL__', true)
    client.close()
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[1][1].cancelToken.reason).toBeDefined()
    resolvePage({ data: page([2], nextFrom) })
    await cancelled
    expect(get).toHaveBeenCalledTimes(2)
    expect(client.active).toBe(false)
  })

  it('keeps replacement-session reads independent of cancelled pagination from the previous session', async () => {
    let resolveOldPage:(value:{ data:ReturnType<typeof page> }) => void
    let pageRequested:() => void
    const requested = new Promise<void>(resolve => {
      pageRequested = resolve
    })
    get.mockResolvedValueOnce({ data: page([1], 100) }).mockImplementationOnce(() => {
      pageRequested()
      return new Promise(resolve => {
        resolveOldPage = resolve
      })
    })
    const previous = service()
    await previous.exchange('old-code')
    const pending = previous.getSegments()
    await requested
    expect(get).toHaveBeenCalledTimes(2)
    const cancelled = expect(pending).rejects.toHaveProperty('__CANCEL__', true)
    previous.close()
    const replacement = service()
    post.mockResolvedValueOnce({
      data: {
        ...response,
        accessToken: 'replacement-editor-token',
        sessionId: 'session-2'
      }
    })
    await replacement.exchange('new-code')
    get.mockResolvedValueOnce({ data: page([9]) })
    await expect(replacement.getSegments()).resolves.toEqual([segment(9)])
    resolveOldPage({ data: page([2], 200) })
    await cancelled
    expect(get).toHaveBeenCalledTimes(3)
    expect(get.mock.calls[2][1].cancelToken).not.toBe(get.mock.calls[0][1].cancelToken)
    expect(get.mock.calls[2][1].headers).toEqual({ Authorization: 'Bearer replacement-editor-token' })
    expect(replacement.active).toBe(true)
    replacement.close()
  })

  it('does not request another page if the session expires between responses', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000)
    const client = service()
    await client.exchange('code')
    get.mockImplementationOnce(async () => {
      now.mockReturnValue(1801000)
      return { data: page([1], 100) }
    })
    await expect(client.getSegments()).rejects.toThrow('expired')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('uses the source segment ID rather than translation IDs for details', async () => {
    const client = service()
    await client.exchange('code')
    get.mockResolvedValue({
      data: {
        id: 12001,
        source: { text: 'Original' },
        targetLanguage: 'lv'
      }
    })
    await expect(client.getSegment(12001)).resolves.toMatchObject({ id: 12001 })
    expect(get.mock.calls[0][0]).toContain('/visual-editor/segments/12001')
    get.mockResolvedValue({
      data: {
        id: 45001,
        source: { text: 'Wrong ID' },
        targetLanguage: 'lv'
      }
    })
    await expect(client.getSegment(12001)).rejects.toThrow('Invalid visual editor segment details')
  })

  it('rejects mismatched website and page sessions', async () => {
    post.mockResolvedValueOnce({
      data: {
        ...response,
        websiteId: 'other-website'
      }
    })
    await expect(service().exchange('code')).rejects.toThrow('Invalid visual editor session')
    post.mockResolvedValueOnce({
      data: {
        ...response,
        pageUrl: 'https://widget.example/other-page'
      }
    })
    await expect(service().exchange('code')).rejects.toThrow('another page')
  })

  it('does not request new credentials or send editor reads after expiry or close', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000)
    const client = service()
    await client.exchange('code')
    now.mockReturnValue(1801000)
    await expect(client.getSegments()).rejects.toThrow('expired')
    expect(get).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(1)
    client.close()
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('rejects a session for a different query or hash route', async () => {
    post.mockResolvedValueOnce({
      data: {
        ...response,
        pageUrl: 'https://widget.example/page?product=2'
      }
    })
    await expect(service().exchange('code')).rejects.toThrow('another page')
    post.mockResolvedValueOnce({
      data: {
        ...response,
        pageUrl: 'https://widget.example/page#/other'
      }
    })
    await expect(service().exchange('code')).rejects.toThrow('another page')
  })

  it('saves an unpublished draft with only text, the source segment ID, and editor credentials', async () => {
    const client = service(true)
    await client.exchange('code')
    post.mockResolvedValueOnce({ data: draft() })
    await expect(client.saveDraft(12001, 'Edited translation')).resolves.toEqual(draft())
    expect(post.mock.calls[1]).toEqual([
      'https://local.example/translate/website/website-1/visual-editor/segments/12001/draft',
      { text: 'Edited translation' },
      {
        cancelToken: expect.anything(),
        headers: { Authorization: `Bearer ${response.accessToken}` }
      }
    ])
    expect(get).not.toHaveBeenCalled()
  })

  it.each(['', ' ', '\n\t', 'x'.repeat(5001)])('rejects invalid draft text of length %s before sending it', async text => {
    const client = service()
    await client.exchange('code')
    await expect(client.saveDraft(12001, text)).rejects.toThrow()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('accepts the maximum draft length and machine origin without changing the returned record ID', async () => {
    const client = service()
    await client.exchange('code')
    const text = 'x'.repeat(5000)
    post.mockResolvedValueOnce({
      data: {
        ...draft(text),
        origin: 0
      }
    })
    await expect(client.saveDraft(12001, text)).resolves.toMatchObject({
      id: 71002,
      origin: 0,
      text
    })
  })

  it.each([0, -1, 1.5])('rejects invalid source segment ID %s before saving', async segmentId => {
    const client = service()
    await client.exchange('code')
    await expect(client.saveDraft(segmentId, 'Text')).rejects.toThrow('source segment ID')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each([
    {
      name: 'wrong language',
      changes: { language: 'de' }
    },
    {
      name: 'wrong workflow status',
      changes: { status: 1 }
    },
    {
      name: 'invalid record ID',
      changes: { id: 0 }
    },
    {
      name: 'blank text',
      changes: { text: ' ' }
    },
    {
      name: 'invalid origin',
      changes: { origin: 5 }
    },
    {
      name: 'invalid issue array',
      changes: { validationIssues: null }
    }
  ])('rejects a draft response with $name', async ({ changes }) => {
    const client = service()
    await client.exchange('code')
    post.mockResolvedValueOnce({
      data: {
        ...draft(),
        ...changes
      }
    })
    await expect(client.saveDraft(12001, 'Text')).rejects.toThrow('Invalid visual editor draft response')
  })

  it('keeps draft-save failures explicit without retrying or replacing editor credentials', async () => {
    const client = service()
    await client.exchange('code')
    const error = {
      response: {
        status: 409,
        data: null
      }
    }
    post.mockRejectedValueOnce(error)
    await expect(client.saveDraft(12001, 'Text')).rejects.toBe(error)
    expect(post).toHaveBeenCalledTimes(2)
    expect(client.active).toBe(true)
  })

  it('cancels a pending draft save and rejects a late response after closing', async () => {
    const client = service()
    await client.exchange('code')
    let resolveSave:(value:{ data:IVisualEditorDraft }) => void
    post.mockImplementationOnce(() => new Promise(resolve => {
      resolveSave = resolve
    }))
    const pending = client.saveDraft(12001, 'Text')
    const cancelled = expect(pending).rejects.toHaveProperty('__CANCEL__', true)
    client.close()
    resolveSave({ data: draft('Text') })
    await cancelled
    expect(client.active).toBe(false)
    expect(get).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('does not reactivate a closed session when its code exchange resolves late', async () => {
    let resolveExchange:(value:{ data:typeof response }) => void
    post.mockImplementationOnce(() => new Promise(resolve => {
      resolveExchange = resolve
    }))
    const client = service()
    const pending = client.exchange('code')
    const cancelled = expect(pending).rejects.toHaveProperty('__CANCEL__', true)
    client.close()
    resolveExchange({ data: response })
    await cancelled
    expect(client.active).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('does not send reads after the session is explicitly closed', async () => {
    const client = service()
    await client.exchange('code')
    client.close()
    await expect(client.getSegment(12001)).rejects.toThrow('expired')
    expect(get).not.toHaveBeenCalled()
  })
})
