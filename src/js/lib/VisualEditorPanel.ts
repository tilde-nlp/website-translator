import { IEditorValidationIssue, IVisualEditorDetails } from '../interfaces/IVisualEditor'
import { MAX_VISUAL_EDITOR_TRANSLATION_LENGTH } from '../services/VisualEditorService'
import { IExcludedText } from '../services/SegmentExclusions'

interface PanelActions {
  close:() => boolean | Promise<boolean>
  edit:(text:string) => void
  save:() => Promise<boolean>
  discard:() => void
  exclude:() => Promise<boolean>
  include:(text:string) => Promise<boolean>
  refreshExclusions:() => Promise<boolean>
}

export interface DraftPanelState {
  text:string
  dirty:boolean
  canConfirm:boolean
  saving:boolean
  error:string | null
  refreshOnly:boolean
  issues:IEditorValidationIssue[]
}

export type UnsavedDecision = 'save' | 'discard' | 'cancel'

export class VisualEditorPanel {
  private readonly panel:HTMLElement
  private readonly moveHandle:HTMLButtonElement
  private readonly collapseButton:HTMLButtonElement
  private readonly content:HTMLElement
  private readonly status:HTMLElement
  private readonly details:HTMLElement
  private readonly exclusions:HTMLElement
  private excludeButton:HTMLButtonElement | null = null
  private drag:{ pointerId:number; offsetX:number; offsetY:number } | null = null
  private draftInput:HTMLTextAreaElement | null = null
  private saveButton:HTMLButtonElement | null = null
  private discardButton:HTMLButtonElement | null = null
  private draftMessage:HTMLElement | null = null
  private draftIssues:HTMLElement | null = null
  private draftCount:HTMLElement | null = null
  private decision:{
    element:HTMLElement
    promise:Promise<UnsavedDecision>
    resolve:(decision:UnsavedDecision) => void
    focus:Element | null
  } | null = null

  constructor (private readonly isEnabled:() => boolean, private readonly actions:PanelActions) {
    this.panel = document.createElement('section')
    this.panel.className = 'website-translator-visual-editor'
    this.panel.setAttribute('translate', 'no')
    this.panel.setAttribute('role', 'region')
    this.panel.setAttribute('aria-label', 'Visual editor')
    const header = document.createElement('header')
    header.className = 'website-translator-visual-editor-header'
    this.moveHandle = document.createElement('button')
    this.moveHandle.type = 'button'
    this.moveHandle.className = 'website-translator-visual-editor-move'
    this.moveHandle.textContent = 'Visual editor'
    this.moveHandle.setAttribute('aria-label', 'Move visual editor. Drag or use arrow keys.')
    this.moveHandle.title = 'Drag to move. Arrow keys move 10 pixels; Shift + arrow keys move 1 pixel.'
    this.moveHandle.addEventListener('pointerdown', this.onDragStart)
    this.moveHandle.addEventListener('pointermove', this.onDragMove)
    this.moveHandle.addEventListener('pointerup', this.onDragEnd)
    this.moveHandle.addEventListener('pointercancel', this.onDragEnd)
    this.moveHandle.addEventListener('lostpointercapture', this.onDragEnd)
    this.moveHandle.addEventListener('keydown', this.onMoveKeyDown)
    this.content = document.createElement('div')
    this.content.id = 'website-translator-visual-editor-content'
    this.content.className = 'website-translator-visual-editor-content'
    this.collapseButton = document.createElement('button')
    this.collapseButton.type = 'button'
    this.collapseButton.textContent = 'Collapse'
    this.collapseButton.setAttribute('aria-expanded', 'true')
    this.collapseButton.setAttribute('aria-controls', this.content.id)
    this.collapseButton.addEventListener('click', () => this.setCollapsed(!this.content.hidden))
    const close = document.createElement('button')
    close.type = 'button'
    close.textContent = 'Close'
    close.setAttribute('aria-label', 'Close visual editor')
    close.addEventListener('click', () => {
      const result = this.actions.close()
      if (typeof result === 'boolean') {
        if (result) this.panel.remove()
      }
      else {
        result.then(closed => {
          if (closed) this.panel.remove()
        })
      }
    })
    this.status = document.createElement('p')
    this.status.setAttribute('role', 'status')
    this.details = document.createElement('div')
    this.exclusions = document.createElement('section')
    this.exclusions.setAttribute('aria-label', 'Excluded texts')
    header.append(this.moveHandle, this.collapseButton, close)
    this.content.append(this.status, this.details, this.exclusions)
    this.panel.append(header, this.content)
    document.body.appendChild(this.panel)
  }

  public start () {
    window.addEventListener('resize', this.keepInView)
  }

  public containsEvent (event:Event) {
    return event.composedPath().includes(this.panel)
  }

  public setStatus (message:string) {
    this.status.textContent = message
    this.keepInView()
  }

  public clearDetails () {
    this.finishDecision('cancel')
    this.details.textContent = ''
    this.draftInput = null
    this.saveButton = null
    this.discardButton = null
    this.excludeButton = null
    this.draftMessage = null
    this.draftIssues = null
    this.draftCount = null
  }

  public showSegment (segment:IVisualEditorDetails, text:string) {
    this.status.textContent = `Selected segment ${segment.id}`
    this.clearDetails()
    this.addDetail('Source', segment.source.text)
    this.addDetail('Accepted translation', segment.acceptedTranslation?.text ?? '(none)')
    this.addDetail('Draft translation', segment.draftTranslation?.text ?? '(none)')
    const statuses = ['Draft', 'Confirmed', 'In review', 'Issue reported', 'Machine translation']
    this.addDetail('Status', statuses[segment.status] || `Unknown (${segment.status})`)
    const label = document.createElement('label')
    label.textContent = 'Edit translation'
    this.draftInput = document.createElement('textarea')
    this.draftInput.rows = 4
    this.draftInput.maxLength = MAX_VISUAL_EDITOR_TRANSLATION_LENGTH
    this.draftInput.value = text
    this.draftInput.setAttribute('aria-label', 'Edit translation')
    this.draftInput.addEventListener('input', () => this.actions.edit(this.draftInput.value))
    label.appendChild(this.draftInput)
    const help = document.createElement('p')
    help.textContent = 'Unsaved changes preview on this page only. Saving confirms the translation immediately. Keep any <g> and <x> markers, their IDs, and nesting.'
    this.draftCount = document.createElement('small')
    this.draftMessage = document.createElement('p')
    this.draftMessage.setAttribute('role', 'alert')
    this.draftIssues = document.createElement('div')
    const controls = document.createElement('div')
    controls.className = 'website-translator-visual-editor-actions'
    this.saveButton = document.createElement('button')
    this.saveButton.type = 'button'
    this.saveButton.dataset.wtEditorAction = 'save'
    this.saveButton.addEventListener('click', () => {
      this.actions.save()
    })
    this.discardButton = document.createElement('button')
    this.discardButton.type = 'button'
    this.discardButton.textContent = 'Discard changes'
    this.discardButton.dataset.wtEditorAction = 'discard'
    this.discardButton.addEventListener('click', () => this.actions.discard())
    this.excludeButton = document.createElement('button')
    this.excludeButton.type = 'button'
    this.excludeButton.textContent = 'Exclude source text'
    this.excludeButton.dataset.wtEditorAction = 'exclude'
    this.excludeButton.addEventListener('click', () => {
      this.actions.exclude()
    })
    controls.append(this.saveButton, this.discardButton, this.excludeButton)
    this.details.append(label, this.draftCount, help, this.draftMessage, controls, this.draftIssues)
    this.keepInView()
  }

  public setDraftState (state:DraftPanelState) {
    if (!this.draftInput) return
    if (this.draftInput.value !== state.text) this.draftInput.value = state.text
    this.draftInput.disabled = state.saving || !this.isEnabled()
    this.saveButton.textContent = state.saving ? 'Saving...' : state.refreshOnly ? 'Refresh details' : 'Save and confirm'
    this.saveButton.disabled = state.saving || !!state.error || (!state.canConfirm && !state.refreshOnly) || !this.isEnabled()
    this.discardButton.disabled = state.saving || !state.dirty || !this.isEnabled()
    this.excludeButton.disabled = state.saving || !this.isEnabled()
    this.draftMessage.textContent = state.error || ''
    this.draftCount.textContent = `${state.text.length} / ${MAX_VISUAL_EDITOR_TRANSLATION_LENGTH} characters`
    this.draftIssues.textContent = ''
    state.issues.forEach(issue => {
      const text = document.createElement('p')
      text.textContent = `${issue.severity} - ${issue.ruleCode}: ${issue.message}`
      this.draftIssues.appendChild(text)
    })
    this.keepInView()
  }

  public setExclusions (texts:IExcludedText[] | null, busy:boolean, error:string | null) {
    this.exclusions.textContent = ''
    const heading = document.createElement('h3')
    heading.textContent = 'Excluded texts'
    const message = document.createElement('p')
    message.setAttribute('role', 'alert')
    message.textContent = error || (busy ? 'Loading or updating exclusions...' : '')
    const refresh = document.createElement('button')
    refresh.type = 'button'
    refresh.textContent = 'Refresh exclusions'
    refresh.disabled = busy || !this.isEnabled()
    refresh.addEventListener('click', () => {
      this.actions.refreshExclusions()
    })
    this.exclusions.append(heading, message, refresh)
    if (texts !== null && texts.length === 0) {
      const empty = document.createElement('p')
      empty.textContent = 'No excluded texts on this page in this language.'
      this.exclusions.appendChild(empty)
    }
    texts?.forEach(item => {
      const row = document.createElement('div')
      const text = document.createElement('p')
      text.textContent = item.text
      const include = document.createElement('button')
      include.type = 'button'
      include.textContent = 'Include text again'
      include.setAttribute('aria-label', `Include text again: ${item.text}`)
      include.disabled = busy || !!error || !this.isEnabled()
      include.addEventListener('click', () => {
        this.actions.include(item.text)
      })
      row.append(text, include)
      this.exclusions.appendChild(row)
    })
    this.keepInView()
  }

  public confirmUnsavedChanges ():Promise<UnsavedDecision> {
    if (this.decision) return this.decision.promise
    const dialog = document.createElement('div')
    dialog.className = 'website-translator-visual-editor-decision'
    dialog.setAttribute('role', 'alertdialog')
    dialog.setAttribute('aria-label', 'Unsaved translation changes')
    const message = document.createElement('p')
    message.textContent = 'Save and confirm or discard your unsaved translation before continuing?'
    dialog.appendChild(message)
    let resolveDecision:(decision:UnsavedDecision) => void
    const promise = new Promise<UnsavedDecision>(resolve => {
      resolveDecision = resolve
    })
    this.decision = {
      element: dialog,
      promise,
      resolve: resolveDecision,
      focus: document.activeElement
    }
    const choices:Array<{ value:UnsavedDecision; label:string }> = [
      {
        value: 'save',
        label: 'Save, confirm, and continue'
      },
      {
        value: 'discard',
        label: 'Discard and continue'
      },
      {
        value: 'cancel',
        label: 'Cancel'
      }
    ]
    choices.forEach(choice => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = choice.label
      button.dataset.wtEditorAction = `confirm-${choice.value}`
      button.addEventListener('click', () => this.finishDecision(choice.value))
      dialog.appendChild(button)
    })
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        this.finishDecision('cancel')
      }
    })
    this.content.appendChild(dialog)
    this.setCollapsed(false)
    dialog.querySelector('button').focus()
    return promise
  }

  private finishDecision (choice:UnsavedDecision) {
    const decision = this.decision
    if (!decision) return
    this.decision = null
    decision.element.remove()
    decision.resolve(choice)
    if (decision.focus?.isConnected && 'focus' in decision.focus) (decision.focus as HTMLElement).focus()
  }

  public end (message:string, unsavedText:string | null = null) {
    this.stopDragging()
    this.finishDecision('cancel')
    window.removeEventListener('resize', this.keepInView)
    this.status.textContent = message
    this.exclusions.querySelectorAll('button').forEach(button => {
      button.disabled = true
    })
    if (unsavedText !== null) {
      const label = document.createElement('label')
      label.textContent = 'Unsaved translation - copy this text before closing'
      const input = document.createElement('textarea')
      input.rows = 4
      input.readOnly = true
      input.value = unsavedText
      input.setAttribute('aria-label', 'Unsaved translation')
      label.appendChild(input)
      this.details.appendChild(label)
    }
    this.setCollapsed(false)
  }

  public stopDragging () {
    const drag = this.drag
    this.drag = null
    if (drag && this.moveHandle.hasPointerCapture(drag.pointerId)) {
      this.moveHandle.releasePointerCapture(drag.pointerId)
    }
  }

  private readonly onDragStart = (event:PointerEvent) => {
    if (!this.isEnabled() || event.button !== 0 || !event.isPrimary) return
    this.stopDragging()
    const rect = this.panel.getBoundingClientRect()
    this.moveHandle.setPointerCapture(event.pointerId)
    this.drag = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top
    }
    this.moveHandle.focus()
    event.preventDefault()
  }

  private readonly onDragMove = (event:PointerEvent) => {
    if (!this.drag || event.pointerId !== this.drag.pointerId) return
    this.position(event.clientX - this.drag.offsetX, event.clientY - this.drag.offsetY)
  }

  private readonly onDragEnd = (event:PointerEvent) => {
    if (event.pointerId === this.drag?.pointerId) this.stopDragging()
  }

  private readonly onMoveKeyDown = (event:KeyboardEvent) => {
    if (!this.isEnabled() || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 1 : 10
    const rect = this.panel.getBoundingClientRect()
    const x = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
    const y = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
    this.position(rect.left + x, rect.top + y)
  }

  private position (left:number, top:number) {
    const rect = this.panel.getBoundingClientRect()
    this.panel.style.left = `${Math.max(0, Math.min(left, window.innerWidth - rect.width))}px`
    this.panel.style.top = `${Math.max(0, Math.min(top, window.innerHeight - rect.height))}px`
    this.panel.style.right = 'auto'
  }

  private readonly keepInView = () => {
    if (!this.panel.style.left) return
    const rect = this.panel.getBoundingClientRect()
    this.position(rect.left, rect.top)
  }

  private setCollapsed (collapsed:boolean) {
    this.content.hidden = collapsed
    this.collapseButton.textContent = collapsed ? 'Expand' : 'Collapse'
    this.collapseButton.setAttribute('aria-expanded', `${!collapsed}`)
    this.keepInView()
  }

  private addDetail (label:string, value:string) {
    const heading = document.createElement('strong')
    heading.textContent = label
    const text = document.createElement('p')
    text.textContent = value
    this.details.append(heading, text)
  }
}
