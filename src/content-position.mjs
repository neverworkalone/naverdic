import {getSelectionText, normalizeSelectionText} from './content-interaction.mjs'

const DEFAULT_POPUP_MARGIN = 10
const DEFAULT_POPUP_GAP = 12
const DEFAULT_POPUP_WIDTH = 360

function finiteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function positiveNumber(value, fallback = 0) {
  const normalized = finiteNumber(value, fallback)
  return normalized > 0 ? normalized : fallback
}

function normalizeMargin(margin) {
  return Math.max(0, finiteNumber(margin, DEFAULT_POPUP_MARGIN))
}

export function constrainPopupWidth(width, viewportWidth, margin) {
  const availableWidth = Math.max(1, viewportWidth - normalizeMargin(margin) * 2)
  return Math.min(positiveNumber(width, DEFAULT_POPUP_WIDTH), availableWidth)
}

function clamp(value, minimum, maximum) {
  if (maximum < minimum) {
    return minimum
  }

  return Math.min(Math.max(value, minimum), maximum)
}

export function normalizeRect(value = {}) {
  const left = finiteNumber(value.left)
  const top = finiteNumber(value.top)
  const width = Math.max(0, finiteNumber(value.width, finiteNumber(value.right) - left))
  const height = Math.max(0, finiteNumber(value.height, finiteNumber(value.bottom) - top))
  const right = finiteNumber(value.right, left + width)
  const bottom = finiteNumber(value.bottom, top + height)

  return {
    left,
    top,
    right: Math.max(left, right),
    bottom: Math.max(top, bottom),
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top)
  }
}

/**
 * Convert the layout/visual viewport into document coordinates. Content
 * scripts run independently in every frame, so the supplied window is always
 * the frame whose selection owns the popup.
 */
export function getDocumentViewport(windowLike = globalThis.window) {
  const visualViewport = windowLike?.visualViewport
  const scrollX = finiteNumber(windowLike?.scrollX, finiteNumber(windowLike?.pageXOffset))
  const scrollY = finiteNumber(windowLike?.scrollY, finiteNumber(windowLike?.pageYOffset))
  const visualLeft = finiteNumber(visualViewport?.offsetLeft)
  const visualTop = finiteNumber(visualViewport?.offsetTop)
  const width = positiveNumber(
    visualViewport?.width,
    positiveNumber(windowLike?.innerWidth)
  )
  const height = positiveNumber(
    visualViewport?.height,
    positiveNumber(windowLike?.innerHeight)
  )
  const left = scrollX + visualLeft
  const top = scrollY + visualTop

  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    scrollX,
    scrollY,
    visualLeft,
    visualTop
  }
}

export function getDocumentScrollOffset(windowLike = globalThis.window) {
  return {
    x: finiteNumber(windowLike?.scrollX, finiteNumber(windowLike?.pageXOffset)),
    y: finiteNumber(windowLike?.scrollY, finiteNumber(windowLike?.pageYOffset))
  }
}

function toDocumentRect(rect, windowLike) {
  const normalized = normalizeRect(rect)
  if (rect?.coordinateSpace === 'document') {
    return normalized
  }

  const offset = getDocumentScrollOffset(windowLike)
  return {
    ...normalized,
    left: normalized.left + offset.x,
    right: normalized.right + offset.x,
    top: normalized.top + offset.y,
    bottom: normalized.bottom + offset.y
  }
}

function firstRange(selection) {
  try {
    return selection?.rangeCount ? selection.getRangeAt(0) : null
  } catch {
    return null
  }
}

function measuredRect(target) {
  try {
    if (target?.collapsed) return null
    const fragments = target?.getClientRects?.()
    if (fragments?.length === 0) return null
    const rect = fragments?.length === 1 ? fragments[0] : target?.getBoundingClientRect?.()
    if (!Number.isFinite(rect?.left) || !Number.isFinite(rect.top) ||
        !positiveNumber(rect.width) || !positiveNumber(rect.height)) return null
    return normalizeRect(rect)
  } catch {
    return null
  }
}

export function getSelectionRect(selection) {
  return measuredRect(firstRange(selection))
}

export function getEventRect(event = {}) {
  const client = Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
  const x = client ? event.clientX : event.pageX
  const y = client ? event.clientY : event.pageY
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null

  return {
    left: x,
    top: y,
    right: x,
    bottom: y,
    width: 0,
    height: 0,
    coordinateSpace: client ? 'viewport' : 'document'
  }
}

function sameRange(left, right) {
  return left?.startContainer === right.startContainer && left.startOffset === right.startOffset &&
    left.endContainer === right.endContainer && left.endOffset === right.endOffset
}

// A removed element (including a <br>) is no longer in the range. Check
// the two sides of the edit even when the user is selecting popup text.
function editsRange(range, {type, target, previousSibling, nextSibling}) {
  if (!range || type !== 'childList' || !range.intersectsNode(target)) return false
  const afterStart = previousSibling
    ? range.intersectsNode(previousSibling)
    : range.isPointInRange(target, 0)
  const beforeEnd = nextSibling
    ? range.intersectsNode(nextSibling)
    : range.isPointInRange(target, target.childNodes.length)
  return afterStart && beforeEnd
}

// Track the selected text and the path that can move or detach it.
function observeSource({node, range}, onChange, onScroll) {
  const doc = node.ownerDocument || node
  const observer = new doc.defaultView.MutationObserver(records => {
    const edited = records.some(record => editsRange(range, record))
    if (edited || !node.isConnected || records.some(({type, target}) =>
      type !== 'childList' || node.contains(target) || target === node.parentNode)) {
      onChange(edited)
    }
  })
  const options = {childList: true, attributeFilter: ['style', 'class', 'hidden']}
  const roots = []
  for (let current = node; current; current = current.parentNode || current.host) {
    observer.observe(current, {...options, characterData: current === node})
    // Scroll events inside a shadow tree do not reach the document.
    if (current instanceof doc.defaultView.ShadowRoot) {
      current.addEventListener('scroll', onScroll, true)
      roots.push(current)
    }
  }

  // A selection can span several paragraphs directly under body. Watch just
  // the branches it crosses, starting at the first boundary, not the page.
  if (range && node.hasChildNodes()) {
    let child = range.startContainer
    if (child === node) {
      child = node.childNodes[range.startOffset]
    } else {
      while (child.parentNode !== node) child = child.parentNode
    }
    for (; child && range.intersectsNode(child); child = child.nextSibling) {
      if (child === doc.body || child === doc.documentElement) continue
      observer.observe(child, {...options, characterData: true, subtree: true})
    }
  }
  return () => {
    observer.disconnect()
    for (const root of roots) root.removeEventListener('scroll', onScroll, true)
  }
}

function fieldPosition(field, point, windowLike) {
  const initial = measuredRect(field)
  if (!point || !initial) return () => null

  // Keep the release point in the control's scrollable content. A drag can
  // finish outside the control, so start at the nearest edge in that case.
  const box = toDocumentRect(initial, windowLike)
  const x = clamp(point.left - box.left, 0, box.width) + field.scrollLeft
  const y = clamp(point.top - box.top, 0, box.height) + field.scrollTop
  return () => {
    const rect = measuredRect(field)
    if (!rect) return null
    const left = x - field.scrollLeft
    const top = y - field.scrollTop
    if (left < 0 || left > rect.width || top < 0 || top > rect.height) return null
    return toDocumentRect({left: rect.left + left, top: rect.top + top, width: 0, height: 0}, windowLike)
  }
}

function captureSource(selection, event, range, text, point, windowLike) {
  const doc = range.startContainer.ownerDocument || range.startContainer
  const target = event?.composedPath?.()[0]
  // A drag can end on the shadow host's padding instead of a text node.
  const root = target?.shadowRoot || target?.getRootNode?.() || doc
  const field = root.activeElement
  if (field?.type === 'password') return null
  if (range.collapsed && field?.matches('input, textarea') && field.selectionEnd > field.selectionStart) {
    const {selectionStart: start, selectionEnd: end} = field
    return {
      node: field,
      getRect: fieldPosition(field, point, windowLike),
      intact: () => field.type !== 'password' && field.isConnected &&
        field.ownerDocument === doc && field.getRootNode() === root &&
        field.selectionStart === start && field.selectionEnd === end &&
        normalizeSelectionText(field.value.slice(start, end)) === text,
      matches: host => (root.activeElement === field || doc.activeElement === host) &&
        sameRange(firstRange(selection), range)
    }
  }

  const inner = root.host ? root.getSelection?.() : null
  const innerRange = firstRange(inner)
  if (innerRange && (innerRange.startContainer.getRootNode() !== root ||
      innerRange.endContainer.getRootNode() !== root || getSelectionText(inner) !== text)) return null
  const original = innerRange?.cloneRange() || range
  const {startContainer, endContainer} = original
  const sourceRoot = startContainer.getRootNode()
  // Selection includes rendered line breaks (e.g. <br>), Range.toString does
  // not. Compare each with its own snapshot, including during popup copy.
  const domText = normalizeSelectionText(original.toString())
  return {
    node: original.commonAncestorContainer,
    range: original,
    intact: () => startContainer.isConnected && endContainer.isConnected &&
      startContainer.getRootNode({composed: true}) === doc && startContainer.getRootNode() === sourceRoot &&
      original.startContainer === startContainer && original.endContainer === endContainer &&
      normalizeSelectionText(original.toString()) === domText,
    matches: () => sameRange(firstRange(innerRange ? inner : selection), original)
  }
}

export function createPopupAnchor({
  selection, event, window: windowLike, text = getSelectionText(selection)
} = {}) {
  const pointer = getEventRect(event)
  const point = pointer && toDocumentRect(pointer, windowLike)
  const range = firstRange(selection)?.cloneRange?.()
  const source = range && captureSource(selection, event, range, text, point, windowLike)
  let measured = false

  return {
    isValid(host) {
      if (!source?.intact()) return false
      const popupRoot = host?.shadowRoot
      const inside = firstRange(popupRoot?.getSelection?.())
      if (inside && inside.startContainer.getRootNode() === popupRoot) return true
      return source.matches(host) && normalizeSelectionText(selection.toString()) === text
    },
    observe: source && ((onChange, onScroll) => observeSource(source, onChange, onScroll)),
    getRect() {
      if (source?.getRect) return source.getRect()
      const rect = range ? measuredRect(source?.range) : getSelectionRect(selection)
      if (rect) {
        measured = true
        return toDocumentRect(rect, windowLike)
      }
      // Never resurrect a lost source at the original mouse position.
      if (range && (measured || !source?.intact())) return null
      return point
    }
  }
}

function candidateOverflow(candidate, viewport, margin) {
  return (
    Math.max(0, viewport.left + margin - candidate.left) +
    Math.max(0, candidate.left + candidate.width - (viewport.right - margin)) +
    Math.max(0, viewport.top + margin - candidate.top) +
    Math.max(0, candidate.top + candidate.height - (viewport.bottom - margin))
  )
}

function compareCandidates(left, right) {
  for (const index of [0, 1, 2, 3]) {
    if (left.score[index] !== right.score[index]) {
      return left.score[index] - right.score[index]
    }
  }

  return 0
}

/**
 * Place a popup around an anchor using all four quadrants. The returned
 * coordinates are document coordinates suitable for an absolutely positioned
 * element, while the viewport boundaries include scroll and visual viewport
 * offsets. Long content is constrained to the available side of the anchor.
 */
export function calculatePopupPosition({
  anchorRect,
  popupSize = {},
  viewport = getDocumentViewport(),
  margin = DEFAULT_POPUP_MARGIN,
  gap = DEFAULT_POPUP_GAP,
  preferredVertical = 'below'
} = {}) {
  const anchor = normalizeRect(anchorRect)
  const normalizedViewport = normalizeRect(viewport)
  const viewportHeight = Math.max(1, normalizedViewport.bottom - normalizedViewport.top)
  const normalizedMargin = normalizeMargin(margin)
  const normalizedGap = Math.max(0, finiteNumber(gap, DEFAULT_POPUP_GAP))
  const width = constrainPopupWidth(popupSize.width, normalizedViewport.width, normalizedMargin)
  const height = Math.max(0, finiteNumber(popupSize.height))

  const belowAvailable = Math.max(
    0,
    normalizedViewport.bottom - anchor.bottom - normalizedGap - normalizedMargin
  )
  const aboveAvailable = Math.max(
    0,
    anchor.top - normalizedViewport.top - normalizedGap - normalizedMargin
  )

  let verticalPreference
  if (height > 0 && belowAvailable < height && aboveAvailable >= height) {
    verticalPreference = 'above'
  } else if (height > 0 && aboveAvailable < height && belowAvailable >= height) {
    verticalPreference = 'below'
  } else if (height > 0 && belowAvailable !== aboveAvailable) {
    verticalPreference = belowAvailable > aboveAvailable ? 'below' : 'above'
  } else {
    verticalPreference = preferredVertical === 'above' ? 'above' : 'below'
  }

  const verticalOrder = verticalPreference === 'above'
    ? ['above', 'below']
    : ['below', 'above']
  const horizontalOrder = ['right', 'left']
  const candidates = []

  verticalOrder.forEach((vertical, verticalIndex) => {
    horizontalOrder.forEach((horizontal, horizontalIndex) => {
      const top = vertical === 'below'
        ? anchor.bottom + normalizedGap
        : anchor.top - height - normalizedGap
      const left = horizontal === 'right'
        ? anchor.left
        : anchor.right - width
      const candidate = {
        top,
        left,
        width,
        height,
        vertical,
        horizontal
      }
      const overflow = candidateOverflow(candidate, normalizedViewport, normalizedMargin)
      candidates.push({
        candidate,
        score: [overflow > 0 ? 1 : 0, overflow, verticalIndex, horizontalIndex]
      })
    })
  })

  candidates.sort(compareCandidates)
  const selected = candidates[0]?.candidate || {
    top: normalizedViewport.top + normalizedMargin,
    left: normalizedViewport.left + normalizedMargin,
    width,
    height,
    vertical: verticalPreference,
    horizontal: 'right'
  }

  const minLeft = normalizedViewport.left + normalizedMargin
  const maxLeft = normalizedViewport.right - normalizedMargin - width
  const maxAvailableHeight = Math.max(1, viewportHeight - normalizedMargin * 2)
  const verticalAvailable = selected.vertical === 'above'
    ? aboveAvailable
    : belowAvailable
  const largestSideAvailable = Math.max(belowAvailable, aboveAvailable)
  const needsScrollableViewport = height > largestSideAvailable
  const maxHeight = Math.min(
    maxAvailableHeight,
    needsScrollableViewport
      ? maxAvailableHeight
      : Math.max(1, verticalAvailable || maxAvailableHeight)
  )
  const minTop = normalizedViewport.top + normalizedMargin
  const maxTop = normalizedViewport.bottom - normalizedMargin - Math.min(height || maxHeight, maxAvailableHeight)

  return {
    left: clamp(selected.left, minLeft, maxLeft),
    top: clamp(selected.top, minTop, Math.max(minTop, maxTop)),
    width,
    maxHeight,
    vertical: selected.vertical,
    horizontal: selected.horizontal,
    direction: `${selected.vertical}-${selected.horizontal}`,
    viewport: normalizedViewport
  }
}

export const POPUP_POSITION_DEFAULTS = Object.freeze({
  margin: DEFAULT_POPUP_MARGIN,
  gap: DEFAULT_POPUP_GAP,
  width: DEFAULT_POPUP_WIDTH
})
