import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { DOMExtensions } from './DOMExtensions'

describe('Observable DOM roots', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    jest.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('returns document elements and open shadow roots with an owner document', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const roots = DOMExtensions.selectObservableRoots()
    expect(roots).toEqual([document.documentElement, shadow])
    expect(roots.every(root => root.ownerDocument === document)).toBe(true)
  })

  it('normalizes cross-realm iframe documents and includes nested frames and shadow roots', () => {
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const frameDocument = frame.contentDocument
    expect(frameDocument instanceof Document).toBe(false)
    const nestedFrame = frameDocument.createElement('iframe')
    frameDocument.body.appendChild(nestedFrame)
    const host = frameDocument.createElement('div')
    frameDocument.body.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const roots = DOMExtensions.selectObservableRoots()
    expect(roots).toEqual(expect.arrayContaining([
      document.documentElement,
      frameDocument.documentElement,
      nestedFrame.contentDocument.documentElement,
      shadow
    ]))
    expect(roots).not.toContain(frameDocument)
    expect(roots.every(root => root.ownerDocument !== null)).toBe(true)
  })

  it('skips inaccessible iframe documents and discovers them when access becomes available', () => {
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const frameDocument = frame.contentDocument
    const inaccessible = jest.spyOn(frame, 'contentDocument', 'get').mockReturnValue(null)
    expect(DOMExtensions.selectObservableRoots()).toEqual([document.documentElement])
    inaccessible.mockRestore()
    expect(DOMExtensions.selectObservableRoots()).toContain(frameDocument.documentElement)
  })
})
