import {
  calculatePopupPosition,
  constrainPopupWidth,
  createPopupAnchor,
  getDocumentViewport
} from './content-position.mjs'
import {POPUP_STATES} from './popup-state.mjs'
import {findAudioEntryIndex} from './dictionary/result-model.mjs'

export {POPUP_STATES} from './popup-state.mjs'

const DEFAULT_POPUP_OPTIONS = Object.freeze({
  width: 360,
  backgroundColor: '#F5F6F8',
  fontColor: '#000000',
  fontSizePt: 11,
  margin: 10,
  gap: 12
})

const TRANSLATION_POPUP_WIDTH = 440

const DEFAULT_TEXT = Object.freeze({
  INLINE_POPUP_DICTIONARY_TITLE: 'Dictionary',
  INLINE_POPUP_TRANSLATION_TITLE: 'Translation',
  INLINE_POPUP_LOADING: 'Loading…',
  INLINE_POPUP_NO_RESULT: 'No result found.',
  INLINE_POPUP_NETWORK_ERROR: 'The result could not be loaded. Please try again.'
})

const FALLBACK_CSS = `
:host { all: initial; }
.naverdic-popup {
  position: absolute;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  height: auto;
  line-height: normal;
  padding: 9px;
  border: 1px solid #999;
  overflow: hidden;
  overflow-wrap: anywhere;
  pointer-events: auto;
}
.naverdic-popup__body {
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  --naverdic-popup-body-reserve: 42px;
  max-height: calc(var(--naverdic-popup-max-height, 480px) - var(--naverdic-popup-body-reserve));
  overflow: auto;
  overscroll-behavior: contain;
}
.naverdic-popup[data-type="translation"] .naverdic-popup__body {
  line-height: 1.45;
}
`

function defaultText(messageId) {
  const getMessage = globalThis.chrome?.i18n?.getMessage
  if (typeof getMessage === 'function') {
    const localized = getMessage.call(globalThis.chrome.i18n, messageId)
    if (localized) {
      return localized
    }
  }

  return DEFAULT_TEXT[messageId] || messageId
}

async function loadDefaultStylesheet() {
  const getURL = globalThis.chrome?.runtime?.getURL
  if (typeof getURL !== 'function' || typeof fetch !== 'function') {
    return FALLBACK_CSS
  }

  try {
    const response = await fetch(getURL('content.css'), {method: 'GET'})
    if (!response.ok) {
      return FALLBACK_CSS
    }
    return response.text()
  } catch (_error) {
    return FALLBACK_CSS
  }
}

function appendTextWithLineBreaks(documentLike, element, value) {
  const lines = String(value ?? '').split(/(?:\r\n|\r|\n)/g)
  lines.forEach((line, index) => {
    if (index > 0) {
      element.appendChild(documentLike.createElement('br'))
    }
    element.appendChild(documentLike.createTextNode(line))
  })
}

function createTextElement(documentLike, tagName, className, value) {
  const element = documentLike.createElement(tagName)
  if (className) {
    element.className = className
  }
  if (value !== undefined) {
    appendTextWithLineBreaks(documentLike, element, value)
  }
  return element
}

function renderDictionary(documentLike, container, entries, onAudioFailure) {
  const audioEntryIndex = findAudioEntryIndex(entries)

  entries.forEach((entry, entryIndex) => {
    const title = createTextElement(documentLike, 'div', 'naverdic-wordTitle')
    const wordLink = documentLike.createElement('a')
    wordLink.href = entry.dictionaryUrl || '#'
    wordLink.target = '_blank'
    wordLink.rel = 'noopener noreferrer'
    appendTextWithLineBreaks(documentLike, wordLink, entry.word)
    title.appendChild(wordLink)

    if (entry.partOfSpeech) {
      appendTextWithLineBreaks(documentLike, title, ` [${entry.partOfSpeech}]`)
    }

    if (entryIndex === audioEntryIndex) {
      if (entry.phoneticSymbol) {
        appendTextWithLineBreaks(
          documentLike,
          title,
          ` [${entry.phoneticSymbol}]`
        )
      }

      const audioWrapper = documentLike.createElement('span')
      audioWrapper.className = 'naverdic-audio-wrapper'
      const audio = documentLike.createElement('audio')
      audio.className = 'naverdic-audio'
      audio.controls = true
      audio.preload = 'none'
      audio.playsInline = true
      audio.src = entry.audioUrl
      audio.setAttribute('controlslist', 'nodownload')
      audio.setAttribute('aria-label', `${entry.word} audio`)
      audio.addEventListener('error', () => onAudioFailure(audio, audioWrapper), {once: true})
      audioWrapper.appendChild(audio)
      title.appendChild(audioWrapper)
    }

    container.appendChild(title)

    const meanings = Array.isArray(entry.meanings) ? entry.meanings : []
    meanings.forEach((meaning, meaningIndex) => {
      const className = meaningIndex === meanings.length - 1
        ? 'naverdic-wordMeans-last'
        : 'naverdic-wordMeans'
      container.appendChild(createTextElement(
        documentLike,
        'div',
        className,
        `${meaning.order}. ${meaning.value}`
      ))
    })
  })
}

function renderTranslation(documentLike, container, text) {
  appendTextWithLineBreaks(documentLike, container, text)
}

function renderStatus(documentLike, container, className, text, role = 'status') {
  const status = createTextElement(documentLike, 'p', className, text)
  status.setAttribute('role', role)
  container.appendChild(status)
}

function isModalDialog(node) {
  return node?.localName === 'dialog' && node.open && node.matches(':modal')
}

function isHostOpen(host) {
  return host?.isConnected && (!host.popover || host.matches(':popover-open'))
}

export function findPopupModal(event, selection) {
  // The composed path starts at the innermost target, including across open shadow roots.
  const modal = event?.composedPath?.().find(isModalDialog)
  if (modal) {
    return modal
  }

  for (let node = selection?.anchorNode; node; node = node.parentNode || node.host) {
    if (isModalDialog(node)) {
      return node
    }
  }
  return null
}

function createPopupView({
  document: documentLike = globalThis.document,
  loadStylesheet = loadDefaultStylesheet,
  getText = defaultText,
  options = {}
} = {}) {
  const popupOptions = {...DEFAULT_POPUP_OPTIONS, ...options}
  let popupType = 'dictionary'
  let host = null
  let popup = null
  let body = null
  let stylesPromise = null
  let awaitingReveal = true
  let layoutChangeHandler = null
  let layout = null
  let savedScrollTop = 0

  function invalidateSize() {
    if (layout) {
      // Capture before changing the content or lifting the body's height limit.
      savedScrollTop = body.scrollTop
      layout = null
    }
  }

  function resetLayout() {
    layout = null
    savedScrollTop = 0
  }

  function getPopupWidth(type = popupType) {
    if (type === 'translation') {
      return TRANSLATION_POPUP_WIDTH
    }

    return Number(popupOptions.width) || DEFAULT_POPUP_OPTIONS.width
  }

  function ensureMounted(modal) {
    if (host) {
      return host
    }

    host = documentLike.createElement('div')
    if (!documentLike.getElementById?.('popupFrame')) {
      host.id = 'popupFrame'
    }
    host.dataset.naverdicPopup = 'true'
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'top: 0',
      'left: 0',
      'width: 0',
      'height: 0',
      'overflow: visible',
      'z-index: 2147483647',
      'pointer-events: none'
    ].join(';')

    const shadowRoot = host.attachShadow({mode: 'open'})
    const style = documentLike.createElement('style')
    style.textContent = FALLBACK_CSS
    shadowRoot.appendChild(style)

    popup = documentLike.createElement('div')
    popup.id = 'popupShadow'
    popup.className = 'popupFrame naverdic-popup'
    popup.setAttribute('role', 'dialog')
    popup.setAttribute('aria-live', 'polite')
    popup.setAttribute('aria-label', getText('INLINE_POPUP_DICTIONARY_TITLE'))

    body = documentLike.createElement('div')
    body.className = 'naverdic-popup__body'
    popup.appendChild(body)
    shadowRoot.appendChild(popup)

    popup.style.width = `${getPopupWidth()}px`
    popup.style.backgroundColor = popupOptions.backgroundColor
    popup.style.color = popupOptions.fontColor
    popup.style.fontSize = `${popupOptions.fontSizePt}pt`

    const mountTarget = modal || documentLike.documentElement || documentLike.body
    mountTarget?.appendChild(host)
    if (!host.isConnected) {
      return null
    }

    // Stay inside the dialog's interactive subtree, but outside its clipping
    // and transformed containing block. A manual popover leaves dismissal to the site.
    if (modal && host.showPopover) {
      host.popover = 'manual'
      try {
        host.showPopover()
      } catch {
        return null
      }
      if (!host.matches(':popover-open') || !isModalDialog(modal) || host.parentNode !== modal) {
        return null
      }
    }

    // Protect only our mounted host, after a manual popover has actually opened.
    host.style.setProperty('display', 'block', 'important')

    stylesPromise = Promise.resolve()
      .then(() => loadStylesheet())
      .catch(() => FALLBACK_CSS)
      .then(css => {
        if (host === shadowRoot.host) {
          invalidateSize()
          style.textContent = css || FALLBACK_CSS
          layoutChangeHandler?.()
        }
      })

    return host
  }

  function handleAudioFailure(audio, wrapper) {
    if (!body?.contains(audio)) {
      return
    }

    invalidateSize()
    wrapper.remove()
    layoutChangeHandler?.()
  }

  function update({type = 'dictionary', state = POPUP_STATES.LOADING, data} = {}) {
    popupType = type
    ensureMounted()
    resetLayout()
    if (body.hasChildNodes()) {
      body.scrollTop = 0
    }
    const titleText = type === 'translation'
      ? getText('INLINE_POPUP_TRANSLATION_TITLE')
      : getText('INLINE_POPUP_DICTIONARY_TITLE')
    popup.dataset.type = type
    popup.dataset.state = state
    popup.setAttribute('aria-label', titleText)
    popup.setAttribute('aria-busy', state === POPUP_STATES.LOADING ? 'true' : 'false')
    body.replaceChildren()

    if (state === POPUP_STATES.LOADING) {
      renderStatus(
        documentLike,
        body,
        'naverdic-popup__status naverdic-popup__status--loading',
        getText('INLINE_POPUP_LOADING')
      )
    } else if (state === POPUP_STATES.EMPTY) {
      renderStatus(
        documentLike,
        body,
        'naverdic-popup__status naverdic-popup__status--empty',
        getText('INLINE_POPUP_NO_RESULT')
      )
    } else if (state === POPUP_STATES.ERROR) {
      renderStatus(
        documentLike,
        body,
        'naverdic-popup__status naverdic-popup__status--error',
        getText('INLINE_POPUP_NETWORK_ERROR'),
        'alert'
      )
    } else if (type === 'dictionary') {
      renderDictionary(
        documentLike,
        body,
        Array.isArray(data) ? data : [],
        handleAudioFailure
      )
    } else {
      renderTranslation(documentLike, body, data)
    }

    return popup
  }

  function measure(viewport = getDocumentViewport(documentLike.defaultView)) {
    ensureMounted()
    // Line wrapping must match the final placement before we read the height.
    const width = constrainPopupWidth(getPopupWidth(), viewport.width, popupOptions.margin)
    if (layout?.size.width === width) {
      return layout.size
    }

    invalidateSize()
    popup.style.width = `${width}px`
    popup.style.maxHeight = 'none'
    popup.style.setProperty('--naverdic-popup-max-height', '100000px')
    const rect = popup.getBoundingClientRect?.() || {}
    const height = Number(rect.height) > 0
      ? Number(rect.height)
      : Number(popup.scrollHeight || body.scrollHeight || 0)

    // Both the outer popup and its independently capped body must fit.
    const bodyStyle = documentLike.defaultView.getComputedStyle(body)
    const reserve = parseFloat(bodyStyle.getPropertyValue('--naverdic-popup-body-reserve')) || 0
    const size = {width, height: height > 0 ? height : 80}
    layout = {
      size,
      fullHeight: Math.max(size.height, body.getBoundingClientRect().height + reserve),
      origin: null,
      last: null
    }
    return size
  }

  function setPosition(position) {
    if (!layout) {
      return
    }

    const {origin, last, fullHeight} = layout
    if (!origin) {
      popup.style.left = `${position.left}px`
      popup.style.top = `${position.top}px`
      popup.style.translate = ''
      layout.origin = position
    } else if (last.left !== position.left || last.top !== position.top) {
      // Always translate from the measured layout, never from the previous frame.
      popup.style.translate = `${position.left - origin.left}px ${position.top - origin.top}px`
    }

    if (!last || Math.min(last.maxHeight, fullHeight) !== Math.min(position.maxHeight, fullHeight)) {
      popup.style.maxHeight = `${position.maxHeight}px`
      popup.style.setProperty('--naverdic-popup-max-height', `${position.maxHeight}px`)
    }
    layout.last = position

    if (savedScrollTop) {
      // The browser clamps the old offset to the new scroll range.
      body.scrollTop = savedScrollTop
      savedScrollTop = 0
    }
  }

  function setVisibility(value) {
    if (popup) {
      awaitingReveal = value === 'hidden'
      popup.style.visibility = value
    }
  }

  function canDisplay() {
    if (!isHostOpen(host)) {
      return false
    }
    // Escape still cancels the lookup while we intentionally hide it for data or CSS.
    if (awaitingReveal) {
      return true
    }
    if (!popup.checkVisibility) {
      return documentLike.defaultView.getComputedStyle(host).display !== 'none'
    }
    // The fixed host has a box but no area. Measure only the inner popup.
    if (!host.getClientRects().length ||
        !popup.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) {
      return false
    }
    const {width, height} = popup.getBoundingClientRect()
    return width > 0 && height > 0
  }

  function setOptions(nextOptions = {}) {
    if (nextOptions.fontSizePt !== undefined && nextOptions.fontSizePt !== popupOptions.fontSizePt) {
      invalidateSize()
    }
    Object.assign(popupOptions, nextOptions)
    if (popup) {
      popup.style.backgroundColor = popupOptions.backgroundColor
      popup.style.color = popupOptions.fontColor
      popup.style.fontSize = `${popupOptions.fontSizePt}pt`
    }
  }

  function destroy() {
    resetLayout()
    stylesPromise = null
    if (host) {
      host.remove()
      // Drop the override and keep a closed host hidden if the page reinserts it.
      host.style.display = 'none'
    }
    host = null
    popup = null
    body = null
    popupType = 'dictionary'
  }

  return {
    mount: ensureMounted,
    update,
    measure,
    whenReady: () => stylesPromise || Promise.resolve(),
    setPosition,
    setVisibility,
    canDisplay,
    setOptions,
    destroy,
    getHost: () => host,
    getPopup: () => popup,
    setLayoutChangeHandler: handler => {
      layoutChangeHandler = handler
    }
  }
}

export function createPopupController({
  document: documentLike = globalThis.document,
  window: windowLike = documentLike?.defaultView || globalThis.window,
  getText = defaultText,
  loadStylesheet,
  options = {},
  view
} = {}) {
  const popupView = view || createPopupView({
    document: documentLike,
    getText,
    loadStylesheet,
    options
  })
  const popupOptions = {...DEFAULT_POPUP_OPTIONS, ...options}
  let open = false
  let destroyed = false
  let anchor = null
  let stopObserving = null
  let modal = null
  let modalObserver = null
  let type = 'dictionary'
  let frameId = null
  let listenersBound = false
  let onClose = null
  let visibilityRevision = 0

  function checkSource() {
    if (open && anchor?.isValid && !anchor.isValid(popupView.getHost())) {
      close('source-lost')
    }
    return open
  }

  function handleSourceChange(edited) {
    if (edited) {
      close('source-lost')
    } else if (checkSource()) {
      scheduleReposition()
    }
  }

  function handlePageHide() {
    close('pagehide')
  }

  function scheduleReposition() {
    if (!open || destroyed) {
      return
    }

    if (frameId !== null) {
      return
    }

    const requestFrame = windowLike?.requestAnimationFrame
    if (typeof requestFrame === 'function') {
      frameId = requestFrame(() => {
        frameId = null
        reposition()
      })
      return
    }

    reposition()
  }

  function reposition() {
    if (!open || destroyed) {
      return
    }

    const rect = anchor?.getRect ? anchor.getRect() : anchor?.rect || anchor?.fallback
    if (!rect) {
      if (anchor?.getRect) close('source-lost')
      return
    }

    const viewport = getDocumentViewport(windowLike)
    const position = calculatePopupPosition({
      anchorRect: rect,
      popupSize: popupView.measure(viewport),
      viewport,
      margin: popupOptions.margin,
      gap: popupOptions.gap
    })
    // A translated root can move the fixed host as the document scrolls.
    // Compare both points in client coordinates. Visual offsets only bound placement.
    const hostRect = popupView.getHost().getBoundingClientRect()
    popupView.setPosition({
      ...position,
      left: position.left - viewport.scrollX - hostRect.left,
      top: position.top - viewport.scrollY - hostRect.top
    })
  }

  function checkDisplay() {
    if (popupView.canDisplay()) {
      return true
    }
    close('hidden')
    return false
  }

  function revealWhenReady() {
    const revision = ++visibilityRevision
    return Promise.resolve(popupView.whenReady?.())
      .catch(() => {})
      .then(() => {
        if (revision !== visibilityRevision || !checkSource()) {
          return
        }

        popupView.setVisibility('visible')
        if (!checkDisplay()) {
          return
        }
        scheduleReposition()
        return true
      })
  }

  function eventIsInside(event) {
    const host = popupView.getHost()
    if (!host) {
      return false
    }

    const path = event?.composedPath?.() || []
    return path.includes(host) || host === event?.target || host.contains?.(event?.target)
  }

  function handleOutsidePointer(event) {
    if (!eventIsInside(event)) {
      close('outside')
    }
  }

  function handleKeydown(event) {
    if (event?.key === 'Escape' || event?.key === 'Esc') {
      if (event.isComposing || !checkDisplay() || (modal && !eventIsInside(event))) {
        return
      }
      event.preventDefault?.()
      close('escape')
    }
  }

  function handleFocusIn(event) {
    const focusedModal = findPopupModal(event)
    if (focusedModal && focusedModal !== modal) {
      close('modal-replaced')
    }
  }

  function handlePopoverToggle(event) {
    if (event.newState === 'closed') {
      close('popover-closed')
    }
  }

  function watchModal(host) {
    modalObserver = new windowLike.MutationObserver(records => {
      // close() and showModal() can run in the same turn, before delivery.
      const reopened = records.some(record => record.attributeName === 'open' && record.oldValue === null)
      if (reopened || !isModalDialog(modal) || !isHostOpen(host) || host.parentNode !== modal) {
        close('modal-closed')
      }
    })
    modalObserver.observe(modal, {
      attributeFilter: ['open'], attributeOldValue: true, childList: true
    })
    // Catch removal of any ancestor without observing the entire document subtree.
    for (let node = modal.parentNode; node; node = node.parentNode || node.host) {
      modalObserver.observe(node, {childList: true})
    }
  }

  function stopPopupEvent(event) {
    event.stopPropagation()
  }

  function bindListeners() {
    if (listenersBound) {
      return
    }

    const host = popupView.getHost()
    if (modal) {
      watchModal(host)
      host.addEventListener('beforetoggle', handlePopoverToggle)
    }
    documentLike.addEventListener?.('selectionchange', checkSource, true)
    documentLike.addEventListener?.('input', checkSource, true)
    windowLike?.addEventListener?.('pagehide', handlePageHide)
    documentLike.addEventListener?.('focusin', handleFocusIn, true)
    host?.addEventListener('pointerdown', stopPopupEvent)
    host?.addEventListener('mousedown', stopPopupEvent)
    host?.addEventListener('mousemove', stopPopupEvent)
    host?.addEventListener('mouseup', stopPopupEvent)
    host?.addEventListener('click', stopPopupEvent)
    documentLike.addEventListener?.('pointerdown', handleOutsidePointer, true)
    documentLike.addEventListener?.('keydown', handleKeydown, true)
    documentLike.addEventListener?.('scroll', scheduleReposition, true)
    windowLike?.addEventListener?.('resize', scheduleReposition)
    windowLike?.addEventListener?.('scroll', scheduleReposition)
    windowLike?.visualViewport?.addEventListener?.('resize', scheduleReposition)
    windowLike?.visualViewport?.addEventListener?.('scroll', scheduleReposition)
    listenersBound = true
  }

  function unbindListeners() {
    if (!listenersBound) {
      return
    }

    const host = popupView.getHost()
    modalObserver?.disconnect()
    modalObserver = null
    documentLike.removeEventListener?.('selectionchange', checkSource, true)
    documentLike.removeEventListener?.('input', checkSource, true)
    windowLike?.removeEventListener?.('pagehide', handlePageHide)
    documentLike.removeEventListener?.('focusin', handleFocusIn, true)
    host?.removeEventListener('beforetoggle', handlePopoverToggle)
    host?.removeEventListener('pointerdown', stopPopupEvent)
    host?.removeEventListener('mousedown', stopPopupEvent)
    host?.removeEventListener('mousemove', stopPopupEvent)
    host?.removeEventListener('mouseup', stopPopupEvent)
    host?.removeEventListener('click', stopPopupEvent)
    documentLike.removeEventListener?.('pointerdown', handleOutsidePointer, true)
    documentLike.removeEventListener?.('keydown', handleKeydown, true)
    documentLike.removeEventListener?.('scroll', scheduleReposition, true)
    windowLike?.removeEventListener?.('resize', scheduleReposition)
    windowLike?.removeEventListener?.('scroll', scheduleReposition)
    windowLike?.visualViewport?.removeEventListener?.('resize', scheduleReposition)
    windowLike?.visualViewport?.removeEventListener?.('scroll', scheduleReposition)
    listenersBound = false
  }

  function openPopup({
    popupType = 'dictionary',
    popupAnchor,
    popupModal = null,
    onPopupClose
  } = {}) {
    if (destroyed) {
      return false
    }
    if (open && modal !== popupModal) {
      close('modal-replaced')
    }

    modal = popupModal
    type = popupType
    stopObserving?.()
    anchor = popupAnchor
    onClose = onPopupClose || null
    open = true
    if (!popupView.mount(modal)) {
      close('mount-failed')
      return false
    }
    // A modal's beforetoggle handler can synchronously change the selection.
    if (!checkSource()) {
      return false
    }
    popupView.update({type, state: POPUP_STATES.LOADING})
    popupView.setVisibility('hidden')
    visibilityRevision += 1
    bindListeners()
    stopObserving = anchor?.observe?.(handleSourceChange, scheduleReposition)
    reposition()
    return open
  }

  function update(state, data) {
    if (!open || destroyed) {
      return
    }

    popupView.update({type, state, data})
    popupView.setVisibility('hidden')
    visibilityRevision += 1
    reposition()
    if (state !== POPUP_STATES.LOADING) {
      return revealWhenReady()
    }
  }

  function close(reason = 'programmatic', {notify = true} = {}) {
    if (!open && !popupView.getHost()) {
      return
    }

    open = false
    stopObserving?.()
    stopObserving = null
    anchor = null
    modal = null
    visibilityRevision += 1
    if (frameId !== null) {
      const cancelFrame = windowLike?.cancelAnimationFrame
      if (typeof cancelFrame === 'function') {
        cancelFrame(frameId)
      }
      frameId = null
    }
    unbindListeners()
    popupView.destroy()
    const closeHandler = onClose
    onClose = null
    if (notify) {
      closeHandler?.(reason)
    }
  }

  function setOptions(nextOptions = {}) {
    Object.assign(popupOptions, nextOptions)
    popupView.setOptions(nextOptions)
    if (open) {
      scheduleReposition()
    }
  }

  function destroy() {
    if (destroyed) {
      return
    }

    destroyed = true
    close('destroyed')
  }

  popupView.setLayoutChangeHandler(scheduleReposition)

  return {
    open: openPopup,
    update,
    close,
    destroy,
    setOptions,
    isOpen: () => open,
    checkSource,
    getHost: popupView.getHost,
    getPopup: popupView.getPopup,
    getAnchor: () => anchor,
    createAnchor: createPopupAnchor
  }
}

export {createPopupView}
