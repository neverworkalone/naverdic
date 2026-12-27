import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'

import {
  checkTrigger,
  createInteractionController,
  getDictionaryQuery,
  getNavigatorPlatform,
  getTriggerLabels,
  getSelectionText,
  isDeniedSite,
  normalizeDenyList,
  normalizeSelectionText
} from '../src/content-interaction.mjs'

class FakeEventTarget {
  constructor() {
    this.listeners = new Map()
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set())
    }
    this.listeners.get(type).add(listener)
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener)
  }

  dispatch(type, event = {}) {
    this.listeners.get(type)?.forEach(listener => listener(event))
  }

  listenerCount(type) {
    return this.listeners.get(type)?.size || 0
  }
}

function mouseEvent(overrides = {}) {
  return {
    button: 0,
    clientX: 0,
    clientY: 0,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...overrides
  }
}

test('normalizes selected text and prevents whitespace-only selections', () => {
  assert.equal(
    normalizeSelectionText(' \u00a0Hello\t world\r\n next \u200B '),
    'Hello world\nnext'
  )
  assert.equal(normalizeSelectionText('\u200B\uFEFF\n\t'), '')
  assert.equal(getDictionaryQuery('  HELLO\nworld  '), 'hello world')
  assert.equal(getDictionaryQuery('   '), '')
  assert.equal(getDictionaryQuery('한글'), '')
  assert.equal(getDictionaryQuery('one two three four five six'), '')
})

test('reads selected range text and safely handles an empty selection', () => {
  const selection = {
    rangeCount: 1,
    getRangeAt() {
      return {
        cloneContents() {
          return {textContent: '  selected\n text  '}
        }
      }
    },
    toString() {
      return '  selected\n text  '
    }
  }

  assert.equal(getSelectionText(selection), 'selected\ntext')
  assert.equal(getSelectionText({
    rangeCount: 1,
    getRangeAt: () => ({cloneContents: () => ({textContent: '  range fallback  '})})
  }), 'range fallback')
  assert.equal(getSelectionText({rangeCount: 0, toString: () => 'ignored'}), '')
  assert.equal(getSelectionText(null), '')
})

test('matches configured trigger keys on Windows and macOS', () => {
  assert.equal(checkTrigger(mouseEvent(), 'none', 'Win32'), true)
  assert.equal(checkTrigger(mouseEvent({ctrlKey: true}), 'none', 'Win32'), false)
  assert.equal(checkTrigger(mouseEvent({altKey: true}), 'alt', 'Win32'), true)
  assert.equal(checkTrigger(mouseEvent({ctrlKey: true, altKey: true}), 'ctrl', 'Win32'), false)
  assert.equal(checkTrigger(mouseEvent({ctrlKey: true, altKey: true}), 'ctrlalt', 'Win32'), true)
  assert.equal(checkTrigger(mouseEvent({metaKey: true}), 'ctrl', 'Win32'), false)
  assert.equal(checkTrigger(mouseEvent({metaKey: true}), 'ctrl', 'MacIntel'), true)
  assert.equal(checkTrigger(mouseEvent({ctrlKey: true}), 'none', 'MacIntel'), false)
  assert.equal(checkTrigger(mouseEvent({metaKey: true, altKey: true}), 'ctrlalt', 'MacIntel'), true)
  assert.equal(checkTrigger(mouseEvent({metaKey: true, ctrlKey: true}), 'ctrl', 'MacIntel'), false)
})

test('uses one platform rule for trigger labels and navigator fallbacks', () => {
  assert.equal(getNavigatorPlatform({
    userAgentData: {platform: 'macOS'},
    platform: 'Win32'
  }), 'macOS')
  assert.equal(getNavigatorPlatform({platform: 'MacIntel'}), 'MacIntel')

  assert.deepEqual(getTriggerLabels('macOS'), {ctrl: 'cmd', alt: 'option'})
  assert.deepEqual(getTriggerLabels('MACOS'), {ctrl: 'cmd', alt: 'option'})
  assert.deepEqual(getTriggerLabels('MacIntel'), {ctrl: 'cmd', alt: 'option'})
  assert.deepEqual(getTriggerLabels('Win32'), {ctrl: 'ctrl', alt: 'alt'})
})

test('matches deny-list hosts by exact domain or subdomain boundary', () => {
  assert.deepEqual(normalizeDenyList(' example.com, https://www.naver.com/path\n'), [
    'example.com',
    'www.naver.com'
  ])
  const multipleLines = 'example.com\nnaver.com'
  assert.deepEqual(normalizeDenyList(multipleLines), ['example.com', 'naver.com'])
  assert.equal(isDeniedSite('example.com', multipleLines), true)
  assert.equal(isDeniedSite('www.naver.com', multipleLines), true)
  assert.equal(isDeniedSite('docs.naver.com', multipleLines), true)
  assert.deepEqual(normalizeDenyList('example.com; naver.com'), [
    'example.com',
    'naver.com'
  ])
  assert.equal(isDeniedSite('example.com', 'example.com'), true)
  assert.equal(isDeniedSite('docs.example.com', 'example.com'), true)
  assert.equal(isDeniedSite('not-example.com', 'example.com'), false)
  assert.equal(isDeniedSite('example.com:8443', 'example.com'), true)
  assert.equal(isDeniedSite('example.com', 'example.com', false), false)
  assert.equal(isDeniedSite('example.com', 'other.com'), false)
})

test('distinguishes vertical/horizontal drags from a double click', () => {
  const target = new FakeEventTarget()
  const opened = []
  let removed = 0
  const controller = createInteractionController({
    dclick: true,
    dclick_trigger_key: 'none',
    dclick_speed: 400,
    drag: true,
    drag_trigger_key: 'ctrl',
    translate: false
  }, {
    target,
    openPopup: (...args) => opened.push(args),
    removePopup: () => { removed += 1 },
    // Keep this interaction sequence deterministic on hosts whose Node
    // navigator reports macOS (where the ctrl setting maps to Meta).
    checkTrigger: (event, key) => checkTrigger(event, key, 'Win32')
  })

  target.dispatch('mousedown', mouseEvent({clientX: 10, clientY: 10}))
  target.dispatch('mousemove', mouseEvent({clientX: 10, clientY: 30}))
  target.dispatch('mouseup', mouseEvent({clientX: 10, clientY: 30, ctrlKey: true}))
  assert.equal(opened.length, 1)
  assert.equal(opened[0][3], 'drag')

  target.dispatch('mousedown', mouseEvent({clientX: 20, clientY: 20}))
  target.dispatch('mouseup', mouseEvent({clientX: 20, clientY: 20}))
  target.dispatch('mousedown', mouseEvent({clientX: 20, clientY: 20}))
  target.dispatch('mouseup', mouseEvent({clientX: 20, clientY: 20}))
  assert.equal(opened.length, 2)
  assert.equal(opened[1][3], 'double-click')
  assert.equal(removed >= 3, true)

  controller.destroy()
  assert.equal(target.listenerCount('mousedown'), 0)
  assert.equal(target.listenerCount('mousemove'), 0)
  assert.equal(target.listenerCount('mouseup'), 0)
})

test('destroying the previous controller prevents duplicate event handling', () => {
  const target = new FakeEventTarget()
  const opened = []
  const options = {
    dclick: true,
    dclick_trigger_key: 'none',
    dclick_speed: 400,
    drag: false,
    translate: false
  }

  const first = createInteractionController(options, {
    target,
    openPopup: () => opened.push('first')
  })
  first.destroy()

  const second = createInteractionController(options, {
    target,
    openPopup: () => opened.push('second')
  })

  target.dispatch('mousedown', mouseEvent())
  target.dispatch('mouseup', mouseEvent())
  target.dispatch('mousedown', mouseEvent())
  target.dispatch('mouseup', mouseEvent())

  assert.deepEqual(opened, ['second'])
  for (const type of ['mouseup', 'compositionstart', 'compositionend']) {
    assert.equal(target.listenerCount(type), 1, type)
  }
  target.dispatch('compositionstart', {target})
  second.destroy()
  for (const listeners of target.listeners.values()) assert.equal(listeners.size, 0)
})

test('starting composition cancels the click timer and any press or drag in progress', t => {
  const target = new FakeEventTarget()
  const opened = t.mock.fn()
  const controller = createInteractionController({dclick: true, dclick_speed: 400, drag: true}, {
    target, openPopup: opened
  })
  t.after(() => controller.destroy())
  const scheduled = t.mock.method(globalThis, 'setTimeout')
  const cleared = t.mock.method(globalThis, 'clearTimeout')
  function dispatch(...types) {
    for (const type of types) {
      target.dispatch(type, mouseEvent({target, clientX: type === 'mousedown' ? 0 : 40}))
    }
  }

  dispatch('mousedown', 'mouseup', 'compositionstart', 'compositionend')
  dispatch('mousedown', 'mouseup')
  assert.equal(opened.mock.callCount(), 0)
  dispatch('mousedown', 'compositionstart', 'compositionend', 'mouseup')
  dispatch('mousedown', 'mousemove', 'compositionstart', 'compositionend', 'mouseup')
  assert.equal(opened.mock.callCount(), 0)
  assert.deepEqual(cleared.mock.calls.map(call => call.arguments[0]), scheduled.mock.calls.map(call => call.result))
  dispatch('mousedown', 'mouseup', 'mousedown', 'mouseup')
  assert.equal(opened.mock.callCount(), 1)
})

test('composition excludes dictionary and translation drags only in the composing editor', t => {
  const {window} = new JSDOM('<main></main>')
  t.after(() => window.close())
  const root = window.document.querySelector('main').attachShadow({mode: 'open'})
  root.innerHTML = '<div contenteditable><span>hello</span></div><textarea>world</textarea>'
  const editor = root.querySelector('div')
  const word = root.querySelector('span')
  const other = root.querySelector('textarea')
  const opened = []
  const removed = t.mock.fn()
  const controller = createInteractionController({
    drag: true, drag_trigger_key: 'alt', translate: true, translate_trigger_key: 'none'
  }, {
    target: window.document, openPopup: (_, key, type) => opened.push(type), removePopup: removed
  })
  t.after(() => controller.destroy())
  function drag(target, altKey) {
    for (const type of ['mousedown', 'mousemove', 'mouseup']) {
      const event = new window.MouseEvent(type, {
        composed: true, bubbles: true, cancelable: true, altKey, clientX: type === 'mousedown' ? 0 : 40
      })
      assert.equal(target.dispatchEvent(event), true)
    }
  }

  editor.focus()
  editor.dispatchEvent(new window.CompositionEvent('compositionstart', {composed: true}))
  drag(word, true)
  drag(word, false)
  assert.deepEqual(opened, [])
  assert.equal(removed.mock.callCount(), 0)
  drag(other, true)
  other.focus() // Focus moves without compositionend.
  editor.focus()
  drag(word, false)
  assert.deepEqual(opened, ['search', 'translate'])

  editor.dispatchEvent(new window.CompositionEvent('compositionstart', {composed: true}))
  window.dispatchEvent(new window.Event('pagehide'))
  drag(word, true)
  assert.deepEqual(opened, ['search', 'translate', 'search'])

  editor.dispatchEvent(new window.CompositionEvent('compositionstart', {composed: true}))
  editor.remove()
  drag(other, false)
  root.prepend(editor)
  drag(word, true)
  assert.deepEqual(opened.slice(3), ['translate', 'search'])
})

test('routes a triggered drag to translation when dictionary drag is disabled', () => {
  const target = new FakeEventTarget()
  const opened = []
  const controller = createInteractionController({
    dclick: false,
    drag: false,
    translate: true,
    translate_trigger_key: 'alt',
    deepl_auth_key: 'test-key'
  }, {
    target,
    openPopup: (...args) => opened.push(args)
  })

  target.dispatch('mousedown', mouseEvent({clientX: 5, clientY: 5}))
  target.dispatch('mousemove', mouseEvent({clientX: 25, clientY: 5}))
  const event = mouseEvent({clientX: 25, clientY: 5, altKey: true})
  target.dispatch('mouseup', event)

  assert.deepEqual(opened, [[event, 'test-key', 'translate']])
  controller.destroy()
})
