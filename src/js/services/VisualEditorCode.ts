export function removeVisualEditorCode (url:URL):string | null {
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
  if (code !== null) url.hash = fragment
  return code
}

export function consumeVisualEditorCode ():string | null {
  const url = new URL(window.location.href)
  const code = removeVisualEditorCode(url)
  if (code !== null) {
    window.history.replaceState(window.history.state, '', url.href)
  }
  return code
}
