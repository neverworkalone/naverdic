import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'

import {MESSAGE_ACTIONS} from '../src/messaging.mjs'
import {addRecentSearch, RECENT_SEARCH_STORAGE} from '../src/recent-search.mjs'
import {
  calculatePopupPosition,
  createPopupAnchor,
  getDocumentViewport
} from '../src/content-position.mjs'
import {createPopupController, createPopupView, POPUP_STATES} from '../src/content-popup.mjs'
import {
  createPopupRequestCoordinator,
  POPUP_REQUEST_STATUSES
} from '../src/content-request.mjs'
import {
  SETTINGS_STORAGE,
  createDefaultSecretsV2,
  createInitialSettingsV2
} from '../src/settings-v2.mjs'

const VIEWPORT = {
  left: 0,
  top: 0,
  right: 1000,
  bottom: 800,
  width: 1000,
  height: 800
}

const POPUP_SIZE = {width: 360, height: 200}

function contentDictionaryResponse(word) {
  return {
    searchResultMap: {
      searchResultListMap: {
        WORD: {
          items: [{
            handleEntry: word,
            meansCollector: [{
              partOfSpeech: 'noun',
              means: [{order: '1', value: 'meaning'}]
            }]
          }]
        }
      }
    }
  }
}

function emptyContentDictionaryResponse() {
  return {searchResultMap: {searchResultListMap: {WORD: {items: []}}}}
}

test('positions the inline popup in all four viewport quadrants', () => {
  const cases = [
    {
      name: 'below-right',
      anchorRect: {left: 300, right: 360, top: 250, bottom: 270},
      direction: 'below-right',
      left: 300,
      top: 282
    },
    {
      name: 'below-left near the right edge',
      anchorRect: {left: 850, right: 900, top: 250, bottom: 270},
      direction: 'below-left',
      left: 540,
      top: 282
    },
    {
      name: 'above-right near the bottom edge',
      anchorRect: {left: 300, right: 360, top: 680, bottom: 700},
      direction: 'above-right',
      left: 300,
      top: 468
    },
    {
      name: 'above-left near the bottom-right corner',
      anchorRect: {left: 850, right: 900, top: 680, bottom: 700},
      direction: 'above-left',
      left: 540,
      top: 468
    }
  ]

  for (const expected of cases) {
    const result = calculatePopupPosition({
      anchorRect: expected.anchorRect,
      popupSize: POPUP_SIZE,
      viewport: VIEWPORT
    })

    assert.equal(result.direction, expected.direction, expected.name)
    assert.equal(result.left, expected.left, expected.name)
    assert.equal(result.top, expected.top, expected.name)
    assert.ok(result.left >= VIEWPORT.left + 10, expected.name)
    assert.ok(result.left + result.width <= VIEWPORT.right - 10, expected.name)
    assert.ok(result.top >= VIEWPORT.top + 10, expected.name)
    assert.ok(result.top + POPUP_SIZE.height <= VIEWPORT.bottom - 10, expected.name)
  }
})

test('accounts for scroll and the visual viewport when calculating document bounds', () => {
  const fakeWindow = {
    scrollX: 120,
    scrollY: 240,
    innerWidth: 1000,
    innerHeight: 800,
    visualViewport: {
      offsetLeft: 15,
      offsetTop: 25,
      width: 600,
      height: 500
    }
  }

  assert.deepEqual(getDocumentViewport(fakeWindow), {
    left: 135,
    top: 265,
    right: 735,
    bottom: 765,
    width: 600,
    height: 500,
    scrollX: 120,
    scrollY: 240,
    visualLeft: 15,
    visualTop: 25
  })

  const position = calculatePopupPosition({
    anchorRect: {left: 650, right: 690, top: 680, bottom: 700},
    popupSize: POPUP_SIZE,
    viewport: getDocumentViewport(fakeWindow)
  })

  assert.equal(position.direction, 'above-left')
  assert.ok(position.left >= 145)
  assert.ok(position.top >= 275)
})

test('limits popup widths at the viewport margin boundaries', () => {
  for (const [width, viewportWidth, margin, expected] of [
    [360, 379, 10, 359],
    [360, 380, 10, 360],
    [360, 381, 10, 360],
    [440, 459, 10, 439],
    [440, 460, 10, 440],
    [440, 461, 10, 440],
    [360, 240, 15, 210],
    [360, 20, 10, 1]
  ]) {
    const position = calculatePopupPosition({
      anchorRect: {left: 30, top: 570},
      popupSize: {width, height: 121},
      viewport: {width: viewportWidth, height: 700},
      margin
    })
    assert.equal(position.width, expected, `${width}px popup in ${viewportWidth}px viewport`)
  }
})

test('limits tall results to the available side and returns a scroll budget', () => {
  const result = calculatePopupPosition({
    anchorRect: {left: 300, right: 360, top: 580, bottom: 600},
    popupSize: {width: 360, height: 1000},
    viewport: VIEWPORT
  })

  assert.equal(result.vertical, 'above')
  assert.equal(result.maxHeight, 780)
  assert.equal(result.top, 10)
})

test('keeps a live selection anchor and falls back to the triggering event', () => {
  const selection = {
    rangeCount: 1,
    getRangeAt: () => ({
      getBoundingClientRect: () => ({
        left: 40,
        right: 90,
        top: 100,
        bottom: 122,
        width: 50,
        height: 22
      })
    })
  }
  const anchor = createPopupAnchor({
    selection,
    event: {clientX: 10, clientY: 20}
  })

  assert.equal(anchor.getRect().left, 40)
  const scrolledAnchor = createPopupAnchor({
    selection,
    event: {clientX: 10, clientY: 20},
    window: {scrollX: 100, scrollY: 200}
  })
  assert.equal(scrolledAnchor.getRect().left, 140)
  assert.equal(scrolledAnchor.getRect().top, 300)
  selection.getRangeAt = () => {
    throw new Error('selection disappeared')
  }
  assert.equal(anchor.getRect().left, 10)
})

test('uses only a complete pointer coordinate pair when the initial selection has no area', () => {
  const window = {scrollX: 25, scrollY: 80}
  const client = {clientX: 50, clientY: 60}
  const page = {pageX: 75, pageY: 140}
  const origin = {left: 0, top: 0, width: 45, height: 22}
  const measure = (rect, event, overrides) => {
    const range = {getBoundingClientRect: () => rect, ...overrides}
    const selection = {rangeCount: 1, getRangeAt: () => range}
    return createPopupAnchor({selection, window, event}).getRect()
  }
  assert.deepEqual(measure(origin, client), {...origin, left: 25, top: 80, right: 70, bottom: 102})
  const point = {left: 75, top: 140, right: 75, bottom: 140, width: 0, height: 0}
  assert.deepEqual(measure({...origin, width: 0, height: 0}, client), point)
  assert.deepEqual(measure({...origin, width: 0}, page), point)
  assert.deepEqual(measure({...origin, top: NaN}, client), point)
  assert.deepEqual(measure(origin, client, {collapsed: true}), point)
  assert.deepEqual(measure(origin, client, {getClientRects: () => []}), point)
  assert.deepEqual(measure(null, {...page, clientX: 7}), point)
  assert.equal(measure(null, {clientX: 20, pageY: 40}), null)
})

test('losing previously measured text closes the lookup instead of reusing mouseup', t => {
  const {window} = new JSDOM('<p>Hello</p>')
  t.after(() => window.close())
  const {document} = window
  const selection = window.getSelection()
  selection.selectAllChildren(document.querySelector('p'))
  let width = 45
  window.Range.prototype.getBoundingClientRect = () => ({left: 0, top: 0, width, height: 22})
  const event = {clientX: 80, clientY: 100}
  const controller = createPopupController({document, window})
  const closed = []
  controller.open({
    popupAnchor: createPopupAnchor({selection, window, event}),
    onPopupClose: reason => closed.push(reason)
  })
  assert.equal(controller.getPopup().style.top, '34px')
  width = 0
  window.dispatchEvent(new window.Event('scroll'))
  assert.deepEqual(closed, ['source-lost'])
  assert.equal(controller.getHost(), null)
})

test('anchors only the matching selection in the open shadow root on the event path', t => {
  const {window} = new JSDOM('<div></div><section></section>')
  t.after(() => window.close())
  const {document} = window
  const root = document.querySelector('div').attachShadow({mode: 'open'})
  root.innerHTML = '<span>Hello</span>'
  const word = root.firstChild
  const range = document.createRange()
  range.selectNodeContents(word)
  const outer = document.createRange()
  outer.setStartBefore(root.host)
  const selection = {rangeCount: 1, getRangeAt: () => outer, toString: () => 'Hello'}
  root.getSelection = () => ({...selection, getRangeAt: () => range})
  window.Range.prototype.getBoundingClientRect = function () {
    return this.collapsed
      ? {left: 0, top: 0, width: 0, height: 0}
      : {left: 65, top: 70, width: 45, height: 22}
  }
  const event = {composedPath: () => [word, root, root.host], clientX: 80, clientY: 85}
  const anchor = createPopupAnchor({selection, window, event})
  assert.ok(anchor.isValid())
  assert.equal(anchor.getRect().left, 65)
  assert.equal(anchor.getRect().bottom, 92)
  const releaseOnHost = {...event, composedPath: () => [root.host]}
  const hostAnchor = createPopupAnchor({selection, window, event: releaseOnHost})
  assert.equal(hostAnchor.getRect().left, 65)
  let scrolls = 0
  const stop = hostAnchor.observe(() => {}, () => scrolls++)
  word.dispatchEvent(new window.Event('scroll'))
  stop()
  word.dispatchEvent(new window.Event('scroll'))
  assert.equal(scrolls, 1)

  const other = document.querySelector('section').attachShadow({mode: 'open'})
  other.textContent = 'Hello'
  range.selectNodeContents(other)
  assert.equal(createPopupAnchor({selection, window, event}).isValid(), false)
})

test('keeps the original field offsets and trigger point through movement and internal scroll', t => {
  const {window} = new JSDOM('<input type="search" value="Hello there">')
  t.after(() => window.close())
  const {document} = window
  const field = document.querySelector('input')
  field.focus()
  field.setSelectionRange(0, 5)
  const range = document.createRange()
  range.setStartBefore(field)
  const selection = {rangeCount: 1, getRangeAt: () => range, toString: () => 'Hello'}
  window.Range.prototype.getBoundingClientRect = () => ({left: 0, top: 0, width: 0, height: 0})
  let left = 100
  field.getBoundingClientRect = () => ({left, top: 120, width: 200, height: 35})
  field.getClientRects = () => [field.getBoundingClientRect()]
  window.scrollY = 80
  const event = {composedPath: () => [field], clientX: 145, clientY: 132}
  const anchor = createPopupAnchor({selection, window, event})
  assert.ok(anchor.isValid())
  assert.equal(anchor.getRect().top, 212)
  left += 50
  field.scrollLeft = 7
  assert.equal(anchor.getRect().left, 188)
  field.scrollLeft = 60
  assert.equal(anchor.getRect(), null)
  field.setSelectionRange(6, 11)
  assert.equal(anchor.isValid(), false)
  field.setSelectionRange(0, 5)
  field.type = 'password'
  Object.defineProperty(field, 'value', {get: () => assert.fail('read password')})
  assert.equal(anchor.isValid(), false)
  assert.equal(createPopupAnchor({selection, window, event}).isValid(), false)
})

function captureFrames(window) {
  const frames = new Set()
  window.requestAnimationFrame = callback => {
    frames.add(callback)
    return callback
  }
  window.cancelAnimationFrame = callback => frames.delete(callback)
  function flushFrame() {
    assert.equal(frames.size, 1)
    const [callback] = frames
    frames.clear()
    callback()
  }
  return {frames, flushFrame}
}

test('source movement shares the scroll frame and pagehide cancels further observation', async t => {
  const {window} = new JSDOM('<article><p>Hello</p></article>')
  t.after(() => window.close())
  const {document} = window
  const {frames, flushFrame} = captureFrames(window)
  const selection = window.getSelection()
  const word = document.querySelector('p').firstChild
  selection.setBaseAndExtent(word, 0, word, 5)
  const article = document.querySelector('article')
  window.Range.prototype.getBoundingClientRect = () => ({
    left: 30, top: parseInt(article.style.top) || 100, width: 50, height: 20
  })
  const controller = createPopupController({document, window})
  controller.open({popupAnchor: createPopupAnchor({selection, window})})
  await new Promise(resolve => setImmediate(resolve))
  flushFrame()
  const move = async top => {
    article.style.top = top
    await new Promise(resolve => setImmediate(resolve))
  }
  await move('150px')
  assert.equal(frames.size, 1)
  window.dispatchEvent(new window.Event('scroll'))
  flushFrame()
  assert.equal(controller.getPopup().style.translate, '0px 50px')

  await move('180px')
  assert.equal(frames.size, 1)
  window.dispatchEvent(new window.Event('pagehide'))
  await move('190px')
  assert.equal(controller.getAnchor(), null)
  assert.equal(frames.size, 0)
})

for (const change of ['a paragraph edit', 'line break removal']) {
  test(`a multi-line selection is invalidated by ${change}`, async t => {
    const {window} = new JSDOM('<p>One</p><p>Two</p><br><p>Three</p>')
    t.after(() => window.close())
    const {document} = window
    const [first, middle, last] = document.querySelectorAll('p')
    const selection = window.getSelection()
    selection.setBaseAndExtent(first.firstChild, 0, last.firstChild, 5)
    window.Range.prototype.getBoundingClientRect = () => ({left: 20, top: 40, width: 60, height: 80})
    const controller = createPopupController({document, window})
    controller.open({popupType: 'translation', popupAnchor: createPopupAnchor({selection, window})})
    controller.update(POPUP_STATES.RESULT, '하나\n둘\n셋')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(controller.getPopup().style.visibility, 'visible')
    if (change === 'a paragraph edit') {
      middle.firstChild.data = 'Other'
    } else {
      // Like a Range, jsdom Selection does not include rendered line breaks.
      document.querySelector('br').remove()
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(controller.isOpen(), false)
  })
}

test('ignores a late response after a newer selection starts', async () => {
  const coordinator = createPopupRequestCoordinator()
  let resolveFirst
  let resolveSecond
  let firstSignal

  const first = coordinator.run(({signal}) => {
    firstSignal = signal
    return new Promise(resolve => {
      resolveFirst = resolve
    })
  })
  const second = coordinator.run(() => new Promise(resolve => {
    resolveSecond = resolve
  }))

  assert.equal(firstSignal.aborted, true)
  resolveFirst('old result')
  resolveSecond('new result')

  const [firstResult, secondResult] = await Promise.all([first, second])
  assert.equal(firstResult.status, POPUP_REQUEST_STATUSES.STALE)
  assert.equal(secondResult.status, POPUP_REQUEST_STATUSES.SUCCESS)
  assert.equal(secondResult.data, 'new result')
})

test('renders common states inside an isolated shadow popup and closes on outside or Escape', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', {url: 'https://example.com/'})
  const {document, window} = dom.window
  const controller = createPopupController({
    document,
    window,
    loadStylesheet: () => Promise.resolve(
      '.naverdic-popup { color: red; } .naverdic-popup__body { overflow: auto; }'
    ),
    getText: id => ({
      INLINE_POPUP_DICTIONARY_TITLE: 'Dictionary',
      INLINE_POPUP_TRANSLATION_TITLE: 'Translation',
      INLINE_POPUP_LOADING: 'Loading',
      INLINE_POPUP_NO_RESULT: 'No result',
      INLINE_POPUP_NETWORK_ERROR: 'Network error'
    }[id] || id)
  })

  controller.open({
    popupType: 'dictionary',
    popupAnchor: {getRect: () => ({left: 100, right: 140, top: 100, bottom: 120})}
  })

  const host = document.getElementById('popupFrame')
  assert.ok(host)
  assert.ok(host.shadowRoot)
  assert.equal(host.shadowRoot.querySelector('#popupShadow').dataset.state, POPUP_STATES.LOADING)
  assert.equal(host.shadowRoot.querySelector('#popupShadow').style.visibility, 'hidden')
  assert.ok(host.shadowRoot.querySelector('style'))

  controller.update(POPUP_STATES.RESULT, [{
    word: 'hello',
    dictionaryUrl: 'https://en.dict.naver.com/#/search?query=hello',
    partOfSpeech: 'noun',
    phoneticSymbol: 'həˈloʊ',
    audioUrl: 'https://example.com/hello.mp3',
    meanings: [{order: '1', value: '안녕하세요'}]
  }])
  assert.equal(host.shadowRoot.querySelector('.naverdic-wordTitle a').textContent, 'hello')
  assert.equal(host.shadowRoot.querySelector('#popupShadow').style.width, '360px')
  assert.equal(host.shadowRoot.querySelector('audio').getAttribute('controlslist'), 'nodownload')
  assert.equal(host.shadowRoot.querySelector('audio').id, '')

  const audio = host.shadowRoot.querySelector('audio')
  audio.dispatchEvent(new window.Event('error'))
  assert.equal(host.shadowRoot.querySelector('audio'), null)
  assert.equal(host.shadowRoot.querySelector('.naverdic-audio-wrapper'), null)
  assert.equal(host.shadowRoot.querySelector('.naverdic-audio-unavailable'), null)

  document.body.dispatchEvent(new window.Event('pointerdown', {bubbles: true}))
  assert.equal(controller.isOpen(), false)

  controller.open({
    popupType: 'translation',
    popupAnchor: {getRect: () => ({left: 100, right: 140, top: 100, bottom: 120})}
  })
  const longTranslation = Array.from({length: 80}, () => '긴 번역 결과').join(' ')
  controller.update(POPUP_STATES.RESULT, longTranslation)
  await new Promise(resolve => setImmediate(resolve))
  const translationPopup = document.getElementById('popupFrame').shadowRoot
    .querySelector('#popupShadow')
  assert.equal(translationPopup.style.width, '440px')
  assert.equal(translationPopup.querySelector('.naverdic-popup__body').textContent, longTranslation)
  assert.match(
    document.getElementById('popupFrame').shadowRoot.querySelector('style').textContent,
    /overflow: auto/
  )
  document.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
  assert.equal(controller.isOpen(), false)
  dom.window.close()
})

test('only the owned host overrides important page display rules', t => {
  const {window} = new JSDOM('<style>html > div, #popupFrame { display: none !important }</style>')
  t.after(() => window.close())
  const {document} = window
  const controller = createPopupController({document, window})
  controller.open()
  const host = controller.getHost()
  assert.equal(host.id, 'popupFrame')
  assert.equal(window.getComputedStyle(host).display, 'block')
  assert.equal(host.style.getPropertyPriority('display'), 'important')
  controller.close()
  assert.equal(host.isConnected, false)
})

test('composing Escape and Esc reach the editor during loading and after reveal', async t => {
  const {window} = new JSDOM('<input type="search" value="hello">')
  t.after(() => window.close())
  const {document} = window
  const editor = document.querySelector('input')
  editor.focus()
  const controller = createPopupController({document, window})
  function escape(key, isComposing) {
    return editor.dispatchEvent(new window.KeyboardEvent('keydown', {
      key, isComposing, bubbles: true, cancelable: true
    }))
  }

  controller.open()
  assert.equal(escape('Escape', true), true)
  assert.equal(controller.isOpen(), true)
  assert.equal(await controller.update(POPUP_STATES.RESULT, [{word: 'hello'}]), true)
  assert.equal(escape('Esc', true), true)
  assert.equal(controller.isOpen(), true)
  assert.equal(escape('Escape', false), false)
  assert.equal(controller.isOpen(), false)
  assert.equal(document.activeElement, editor)
  assert.equal(editor.value, 'hello')
})

test('Escape cancels a pending reveal but passes through an unrenderable result', async t => {
  const {window} = new JSDOM()
  t.after(() => window.close())
  const {document} = window
  const css = Promise.withResolvers()
  const controller = createPopupController({document, window, loadStylesheet: () => css.promise})
  const escape = () => document.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', cancelable: true
  }))
  controller.open()
  const pending = controller.update(POPUP_STATES.RESULT, [{word: 'hello'}])
  assert.equal(escape(), false)
  css.resolve('')
  assert.equal(await pending, undefined)
  assert.equal(controller.isOpen(), false)

  for (const change of ['none', 'missing host box', 'invisible popup', 'zero area']) {
    controller.open()
    const host = controller.getHost()
    const popup = controller.getPopup()
    // A healthy fixed host has one zero-sized box. Only its contents have area.
    host.getClientRects = () => [{width: 0, height: 0}]
    popup.checkVisibility = () => true
    popup.getBoundingClientRect = () => ({width: 360, height: 64})
    assert.equal(await controller.update(POPUP_STATES.RESULT, [{word: 'hello'}]), true)
    if (change === 'missing host box') host.getClientRects = () => []
    if (change === 'invisible popup') popup.checkVisibility = () => false
    if (change === 'zero area') popup.getBoundingClientRect = () => ({width: 0, height: 0})
    assert.equal(escape(), change !== 'none', change)
    assert.equal(controller.isOpen(), false)
    assert.equal(host.isConnected, false)
  }
})

test('preserves the site popupFrame and its clicks across repeated opens and closes', () => {
  const {window} = new JSDOM('<div id="popupFrame" data-naverdic-popup="true">site</div>')
  const {document} = window
  const original = document.getElementById('popupFrame')
  const originalMarkup = original.outerHTML
  let clicks = 0
  original.addEventListener('click', () => clicks++)
  const controller = createPopupController({document, window})

  for (const dismiss of ['outside', 'Escape']) {
    controller.open()
    const host = controller.getHost()
    controller.open()
    assert.equal(controller.getHost(), host)
    assert.equal(document.getElementById('popupFrame'), original)
    assert.equal(host.id, '')
    assert.equal(host.style.getPropertyPriority('display'), 'important')
    assert.equal(original.outerHTML, originalMarkup)
    assert.equal(document.querySelectorAll('[data-naverdic-popup]').length, 2)

    if (dismiss === 'outside') {
      original.dispatchEvent(new window.Event('pointerdown', {bubbles: true}))
    } else {
      document.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape'}))
    }
    assert.equal(controller.isOpen(), false)
    assert.equal(host.isConnected, false)
    assert.equal(document.getElementById('popupFrame'), original)
    assert.equal(original.outerHTML, originalMarkup)
    document.getElementById('popupFrame').click()
  }
  assert.equal(clicks, 2)
  window.close()
})

for (const outcome of ['success', 'failure']) {
  test(`ignores late stylesheet ${outcome} after remounting the popup`, async () => {
    const {window} = new JSDOM()
    const first = Promise.withResolvers()
    const currentCss = '.naverdic-popup { padding: 17px; }'
    const styles = [first.promise, currentCss]
    const view = createPopupView({document: window.document, loadStylesheet: () => styles.shift()})
    let changes = 0
    view.setLayoutChangeHandler(() => changes++)

    view.mount()
    const previous = view.whenReady()
    await Promise.resolve()
    view.destroy()
    const style = view.mount().shadowRoot.querySelector('style')
    await view.whenReady()
    assert.equal(style.textContent, currentCss)
    assert.equal(changes, 1)

    if (outcome === 'success') {
      first.resolve('.naverdic-popup { padding: 3px; }')
    } else {
      first.reject(new Error('stylesheet unavailable'))
    }
    await previous
    assert.equal(style.textContent, currentCss)
    assert.equal(changes, 1)
    view.destroy()
    window.close()
  })
}

test('uses fallback styles and notifies layout when the current stylesheet fails', async () => {
  const {window} = new JSDOM()
  const view = createPopupView({
    document: window.document,
    loadStylesheet: () => Promise.reject(new Error('stylesheet unavailable'))
  })
  let changes = 0
  view.setLayoutChangeHandler(() => changes++)
  const style = view.mount().shadowRoot.querySelector('style')
  await view.whenReady()
  assert.match(style.textContent, /padding: 9px/)
  assert.equal(changes, 1)
  view.destroy()
  window.close()
})

for (const replacement of ['update', 'remount']) {
  test(`ignores errors from replaced audio after a popup ${replacement}`, async () => {
    const {window} = new JSDOM()
    const view = createPopupView({document: window.document})
    const render = word => view.update({
      state: POPUP_STATES.RESULT,
      data: [{word, audioUrl: `https://example.com/${word}.mp3`}]
    }).querySelector('audio')
    const previous = render('previous')
    if (replacement === 'remount') {
      view.destroy()
    }
    const current = render('current')
    await view.whenReady()
    let changes = 0
    view.setLayoutChangeHandler(() => changes++)

    previous.dispatchEvent(new window.Event('error'))
    assert.equal(changes, 0)
    assert.equal(view.getPopup().querySelector('audio'), current)
    current.dispatchEvent(new window.Event('error'))
    current.dispatchEvent(new window.Event('error'))
    assert.equal(view.getPopup().querySelector('.naverdic-audio-wrapper'), null)
    assert.equal(changes, 1)
    view.destroy()
    window.close()
  })
}

test('keeps the loading shell hidden and reveals only the settled result', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', {url: 'https://example.com/'})
  const {document, window} = dom.window
  let resolveStyles
  const styles = new Promise(resolve => {
    resolveStyles = resolve
  })
  const controller = createPopupController({
    document,
    window,
    loadStylesheet: () => styles,
    getText: id => ({
      INLINE_POPUP_DICTIONARY_TITLE: 'Dictionary',
      INLINE_POPUP_TRANSLATION_TITLE: 'Translation',
      INLINE_POPUP_LOADING: 'Loading',
      INLINE_POPUP_NO_RESULT: 'No result',
      INLINE_POPUP_NETWORK_ERROR: 'Network error'
    }[id] || id)
  })

  controller.open({
    popupType: 'translation',
    popupAnchor: {getRect: () => ({left: 100, right: 140, top: 100, bottom: 120})}
  })
  const popup = document.getElementById('popupFrame').shadowRoot.querySelector('#popupShadow')
  assert.equal(popup.style.visibility, 'hidden')

  resolveStyles('.naverdic-popup { display: block; }')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(popup.style.visibility, 'hidden')

  controller.update(POPUP_STATES.RESULT, 'loaded')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(popup.style.visibility, 'visible')
  controller.close()
  dom.window.close()
})

for (const [popupType, preferredWidth] of [['dictionary', 360], ['translation', 440]]) {
  test(`measures the ${popupType} at its display width before positioning it above the selection`, () => {
    const {window} = new JSDOM()
    let viewportWidth = 240
    let widthReads = 0
    window.visualViewport = {
      height: 700,
      get width() {
        widthReads++
        return viewportWidth
      }
    }
    const controller = createPopupController({document: window.document, window})
    controller.open({popupType, popupAnchor: {rect: {left: 30, right: 115, top: 573, bottom: 595}}})
    const popup = controller.getPopup()
    const measuredWidths = []
    popup.getBoundingClientRect = () => {
      const width = parseFloat(popup.style.width)
      measuredWidths.push(width)
      return {width, height: width === 220 ? 189 : 121}
    }

    widthReads = 0
    const meaning = '단어의 길이와 줄바꿈을 확인하는 예시'
    const meanings = [1, 2, 3, 4].map(order => ({order, value: meaning}))
    controller.update(POPUP_STATES.RESULT, popupType === 'dictionary'
      ? [{word: 'moderate', meanings}]
      : meaning.repeat(4))
    assert.deepEqual(measuredWidths, [220])
    assert.equal(widthReads, 1)
    assert.equal(popup.style.width, '220px')
    assert.equal(popup.style.left, '10px')
    assert.equal(popup.style.top, '372px')

    viewportWidth = 1000
    window.dispatchEvent(new window.Event('resize'))
    assert.deepEqual(measuredWidths, [220, preferredWidth])
    assert.equal(popup.style.width, `${preferredWidth}px`)
    assert.equal(popup.style.top, '440px')
    controller.destroy()
    window.close()
  })
}

test('positions relative to a translated host as its client origin changes on scroll', async t => {
  const {window} = new JSDOM()
  t.after(() => window.close())
  window.visualViewport = {width: 1000, height: 800, offsetLeft: 15, offsetTop: 25}
  const controller = createPopupController({document: window.document, window})
  controller.open({popupAnchor: {rect: {left: 185, right: 270, top: 248, bottom: 270}}})
  const host = controller.getHost()
  host.getBoundingClientRect = () => ({left: 55, top: 35})
  await controller.update(POPUP_STATES.RESULT, [{word: 'dictionary'}])

  const {style} = controller.getPopup()
  assert.equal(style.left, '130px')
  assert.equal(style.top, '247px')

  window.scrollY = 100
  host.getBoundingClientRect = () => ({left: 55, top: -65})
  window.dispatchEvent(new window.Event('scroll'))
  assert.equal(style.translate, '')
  assert.equal(style.top, '247px')
  controller.destroy()
})

test('coalesces scroll events, moves from the original position without measuring and cancels on close', async t => {
  const {window} = new JSDOM('<aside></aside>')
  t.after(() => window.close())
  const {document} = window
  const {frames, flushFrame} = captureFrames(window)

  const controller = createPopupController({document, window})
  let anchors = 0
  const popupAnchor = {
    getRect() {
      anchors++
      return {left: 100, right: 140, top: 100, bottom: 120}
    }
  }
  controller.open({popupAnchor})
  controller.update(POPUP_STATES.RESULT, [{word: 'hello'}])
  await new Promise(resolve => setImmediate(resolve))
  flushFrame()
  const popup = controller.getPopup()
  let measurements = 0
  popup.getBoundingClientRect = () => {
    measurements++
    return {height: 80}
  }
  const observer = new window.MutationObserver(() => {})
  observer.observe(popup, {attributes: true})
  const scroll = () => window.dispatchEvent(new window.Event('scroll'))
  anchors = 0
  document.querySelector('aside').dispatchEvent(new window.Event('scroll'))
  scroll()
  window.dispatchEvent(new window.Event('resize'))
  flushFrame()
  assert.equal(anchors, 1)
  assert.equal(measurements, 0)
  assert.equal(observer.takeRecords().length, 0)

  for (const y of [12, 30, 6]) {
    window.scrollY = y
    scroll()
    flushFrame()
    assert.equal(popup.style.top, '132px')
    assert.equal(popup.style.translate, `0px -${y}px`)
    assert.equal(observer.takeRecords().length, 1)
  }
  assert.equal(measurements, 0)
  assert.equal(anchors, 4)
  scroll()
  assert.equal(frames.size, 1)
  controller.close()
  scroll()
  window.dispatchEvent(new window.Event('resize'))
  assert.equal(frames.size, 0)
  assert.equal(anchors, 4)
  observer.disconnect()
})

for (const change of ['width', 'font', 'stylesheet', 'audio']) {
  test(`preserves body scroll when ${change} changes and resets it for a new result`, async t => {
    const {window} = new JSDOM()
    t.after(() => window.close())
    const controller = createPopupController({document: window.document, window})
    const popupAnchor = {rect: {left: 100, top: 100, bottom: 120}}
    controller.open({popupAnchor})
    const popup = controller.getPopup()
    const body = popup.querySelector('.naverdic-popup__body')
    let measurements = 0
    popup.getBoundingClientRect = () => {
      measurements++
      // A layout read with the height limit removed clamps native scrollTop to zero.
      if (popup.style.maxHeight === 'none') body.scrollTop = 0
      return {height: 2905}
    }
    controller.update(POPUP_STATES.RESULT, [{word: 'longest', audioUrl: 'https://example.com/a.mp3'}])
    if (change !== 'stylesheet') {
      await new Promise(resolve => setImmediate(resolve))
    }
    measurements = 0
    body.scrollTop = 150
    if (change === 'width') {
      window.innerWidth = 240
      window.dispatchEvent(new window.Event('resize'))
    } else if (change === 'font') {
      controller.setOptions({fontSizePt: 14})
    } else if (change === 'stylesheet') {
      await new Promise(resolve => setImmediate(resolve))
    } else {
      popup.querySelector('audio').dispatchEvent(new window.Event('error'))
    }
    assert.equal(body.scrollTop, 150)
    assert.equal(measurements, 1)
    assert.equal(popup.style.maxHeight, `${window.innerHeight - 20}px`)

    controller.setOptions({fontColor: '#123456'})
    window.innerHeight = 600
    window.dispatchEvent(new window.Event('resize'))
    assert.equal(popup.style.maxHeight, '580px')
    assert.equal(measurements, 1)
    assert.equal(body.scrollTop, 150)
    controller.open({popupAnchor})
    controller.update(POPUP_STATES.RESULT, [{word: 'another'}])
    assert.equal(body.scrollTop, 0)
    controller.destroy()
  })
}

test('repositions an above-anchor popup after failed audio is removed', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', {url: 'https://example.com/'})
  const {document, window} = dom.window
  Object.defineProperty(window, 'innerWidth', {configurable: true, value: 1000})
  Object.defineProperty(window, 'innerHeight', {configurable: true, value: 800})
  const controller = createPopupController({
    document,
    window,
    loadStylesheet: () => Promise.resolve('')
  })

  controller.open({
    popupType: 'dictionary',
    popupAnchor: {getRect: () => ({left: 300, right: 340, top: 650, bottom: 670})}
  })
  const popup = document.getElementById('popupFrame').shadowRoot.querySelector('#popupShadow')
  let popupHeight = 200
  popup.getBoundingClientRect = () => ({width: 360, height: popupHeight})
  controller.update(POPUP_STATES.RESULT, [{
    word: 'hello',
    dictionaryUrl: 'https://en.dict.naver.com/#/search?query=hello',
    phoneticSymbol: 'həˈloʊ',
    audioUrl: 'https://example.com/hello.mp3',
    meanings: [{order: '1', value: '안녕하세요'}]
  }])
  assert.equal(popup.style.top, '438px')

  popupHeight = 180
  popup.querySelector('audio').dispatchEvent(new window.Event('error'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(popup.style.top, '458px')

  controller.close()
  dom.window.close()
})

test('mounts outside positioned or transformed body coordinate systems', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', {url: 'https://example.com/'})
  const {document, window} = dom.window
  document.body.style.cssText = [
    'position: relative',
    'transform: translate(40px, 20px)',
    'overflow: hidden'
  ].join(';')
  const controller = createPopupController({
    document,
    window
  })

  controller.open({
    popupType: 'translation',
    popupAnchor: {getRect: () => ({left: 100, right: 140, top: 100, bottom: 120})}
  })
  controller.update(POPUP_STATES.RESULT, 'result')
  await new Promise(resolve => setImmediate(resolve))

  const host = document.getElementById('popupFrame')
  const popup = host.shadowRoot.querySelector('#popupShadow')
  assert.equal(host.parentElement, document.documentElement)
  assert.equal(host.style.position, 'fixed')
  assert.match(host.shadowRoot.querySelector('style').textContent, /line-height: 1\.45/)
  assert.equal(popup.style.left, '100px')
  assert.equal(popup.style.top, '132px')

  controller.close()
  dom.window.close()
})

test('installs dictionary interaction while Chrome Translator availability is pending', async () => {
  const dom = new JSDOM(
    '<!doctype html><body><p id="word">hello</p></body>',
    {url: 'https://example.com/', pretendToBeVisual: true}
  )
  const {document, window} = dom.window
  const settings = createInitialSettingsV2()
  settings.dictionary.drag.enabled = false
  settings.recentSearch.enabled = true
  const secrets = createDefaultSecretsV2()
  const localItems = {
    [SETTINGS_STORAGE.secrets.key]: secrets
  }
  const listeners = new Set()
  const storage = {
    sync: {
      get: (_keys, callback) => callback({
        [SETTINGS_STORAGE.settings.key]: settings
      })
    },
    local: {
      get: (keys, callback) => {
        const requestedKeys = Array.isArray(keys) ? keys : [keys]
        callback(Object.fromEntries(requestedKeys
          .filter(key => Object.prototype.hasOwnProperty.call(localItems, key))
          .map(key => [key, localItems[key]])))
      },
      set: (values, callback) => {
        Object.assign(localItems, values)
        callback?.()
      }
    },
    onChanged: {
      addListener: listener => listeners.add(listener),
      removeListener: listener => listeners.delete(listener)
    }
  }
  let resolveAvailability
  const availability = new Promise(resolve => {
    resolveAvailability = resolve
  })
  let recentSearchMessageCount = 0
  const pendingDictionaryResponses = []
  const previousGlobals = {
    chrome: globalThis.chrome,
    document: globalThis.document,
    fetch: globalThis.fetch,
    navigatorDescriptor: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    self: globalThis.self,
    window: globalThis.window
  }

  globalThis.window = window
  globalThis.document = document
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: window.navigator
  })
  globalThis.self = window
  globalThis.fetch = async () => ({ok: false})
  window.Translator = {
    availability: () => availability,
    create: () => Promise.resolve({translate: async () => '안녕'})
  }
  globalThis.chrome = {
    storage,
    runtime: {
      getURL: name => `https://extension.test/${name}`,
      sendMessage: (request, callback) => {
        if (request.action === MESSAGE_ACTIONS.RECENT_SEARCH) {
          recentSearchMessageCount += 1
          const current = localItems[RECENT_SEARCH_STORAGE.key] || []
          const next = request.operation === 'record' && settings.recentSearch.enabled
            ? addRecentSearch(current, request.term)
            : current
          if (request.operation === 'record') {
            if (settings.recentSearch.enabled) {
              localItems[RECENT_SEARCH_STORAGE.key] = next
            }
          } else {
            delete localItems[RECENT_SEARCH_STORAGE.key]
          }
          callback({ok: true, data: next})
          return
        }

        if (request.action === MESSAGE_ACTIONS.TRANSLATION) {
          callback({ok: true, data: {translations: [{text: '안녕'}]}})
          return
        }

        if (request.action === MESSAGE_ACTIONS.DICTIONARY) {
          const query = new URL(request.url).searchParams.get('query') || 'hello'
          if (query === 'stale' || query === 'current') {
            pendingDictionaryResponses.push({query, callback})
            return
          }
          if (request.url.includes('missing')) {
            callback({ok: true, data: emptyContentDictionaryResponse()})
            return
          }
          if (request.url.includes('offline')) {
            callback({
              ok: false,
              error: {code: 'NETWORK_ERROR', message: 'offline'}
            })
            return
          }

          callback({ok: true, data: contentDictionaryResponse(query)})
          return
        }

        callback({
          ok: true,
          data: {searchResult: {searchResultList: []}}
        })
      }
    },
    i18n: {getMessage: () => ''}
  }

  try {
    const range = document.createRange()
    const text = document.getElementById('word').firstChild
    range.setStart(text, 0)
    range.setEnd(text, text.length)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    window.getSelection = () => selection
    const selectedText = document.getElementById('word').firstChild
    const setSelectedText = value => {
      selectedText.data = value
      range.setStart(selectedText, 0)
      range.setEnd(selectedText, selectedText.length)
      selection.removeAllRanges()
      selection.addRange(range)
    }
    const dispatchDoubleClick = () => {
      for (let index = 0; index < 2; index += 1) {
        document.dispatchEvent(new window.MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
          clientX: 100,
          clientY: 100
        }))
        document.dispatchEvent(new window.MouseEvent('mouseup', {
          bubbles: true,
          button: 0,
          clientX: 100,
          clientY: 100
        }))
      }
    }

    const content = await import(`../src/content.js?pending-availability=${Date.now()}`)
    content.main()
    await new Promise(resolve => setImmediate(resolve))

    dispatchDoubleClick()

    assert.ok(document.getElementById('popupFrame'))
    assert.equal(listeners.size, 1)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(localItems[RECENT_SEARCH_STORAGE.key], ['hello'])
    assert.equal(recentSearchMessageCount, 1)

    settings.dictionary.drag.enabled = true
    listeners.forEach(listener => listener({
      [SETTINGS_STORAGE.settings.key]: {newValue: settings}
    }, 'sync'))
    await new Promise(resolve => setImmediate(resolve))

    setSelectedText('world')
    document.dispatchEvent(new window.MouseEvent('mousedown', {
      bubbles: true,
      button: 0,
      clientX: 100,
      clientY: 100
    }))
    document.dispatchEvent(new window.MouseEvent('mousemove', {
      bubbles: true,
      button: 0,
      clientX: 120,
      clientY: 100
    }))
    document.dispatchEvent(new window.MouseEvent('mouseup', {
      bubbles: true,
      button: 0,
      clientX: 120,
      clientY: 100,
      altKey: true
    }))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(recentSearchMessageCount, 1)

    settings.dictionary.drag.enabled = false
    listeners.forEach(listener => listener({
      [SETTINGS_STORAGE.settings.key]: {newValue: settings}
    }, 'sync'))
    await new Promise(resolve => setImmediate(resolve))

    setSelectedText('again')
    document.dispatchEvent(new window.MouseEvent('mousedown', {
      bubbles: true,
      button: 0,
      clientX: 100,
      clientY: 100
    }))
    document.dispatchEvent(new window.MouseEvent('mousemove', {
      bubbles: true,
      button: 0,
      clientX: 120,
      clientY: 100
    }))
    document.dispatchEvent(new window.MouseEvent('mouseup', {
      bubbles: true,
      button: 0,
      clientX: 120,
      clientY: 100,
      ctrlKey: true
    }))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(recentSearchMessageCount, 1)
    assert.deepEqual(localItems[RECENT_SEARCH_STORAGE.key], ['hello'])

    setSelectedText('missing')
    dispatchDoubleClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(recentSearchMessageCount, 1)
    assert.deepEqual(localItems[RECENT_SEARCH_STORAGE.key], ['hello'])

    setSelectedText('offline')
    dispatchDoubleClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(recentSearchMessageCount, 1)
    assert.deepEqual(localItems[RECENT_SEARCH_STORAGE.key], ['hello'])

    setSelectedText('stale')
    dispatchDoubleClick()
    setSelectedText('current')
    dispatchDoubleClick()
    assert.equal(pendingDictionaryResponses.length, 2)
    pendingDictionaryResponses.find(item => item.query === 'stale').callback({
      ok: true,
      data: contentDictionaryResponse('stale')
    })
    pendingDictionaryResponses.find(item => item.query === 'current').callback({
      ok: true,
      data: contentDictionaryResponse('current')
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(recentSearchMessageCount, 2)
    assert.deepEqual(localItems[RECENT_SEARCH_STORAGE.key], ['current', 'hello'])

    resolveAvailability('available')
    await new Promise(resolve => setImmediate(resolve))
    content.unregisterEventListener()
  } finally {
    globalThis.chrome = previousGlobals.chrome
    globalThis.document = previousGlobals.document
    globalThis.fetch = previousGlobals.fetch
    if (previousGlobals.navigatorDescriptor) {
      Object.defineProperty(globalThis, 'navigator', previousGlobals.navigatorDescriptor)
    } else {
      delete globalThis.navigator
    }
    globalThis.self = previousGlobals.self
    globalThis.window = previousGlobals.window
    dom.window.close()
  }
})
