import assert from 'node:assert/strict'
import test from 'node:test'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'

import {DEFAULT_MESSAGE_TIMEOUT_MS, MESSAGE_ACTIONS} from '../src/messaging.mjs'
import {createInitialSettingsV2, SETTINGS_STORAGE} from '../src/settings-v2.mjs'

async function startContent(t, {blocked = false} = {}) {
  // Each scenario needs its own module-scoped controllers and runtime client.
  const content = await import(`../src/content.js?case=${encodeURIComponent(t.name)}`)
  const {window} = new JSDOM('<p>Hello</p>', {url: 'https://news.example.org/'})
  const {document} = window
  const word = document.querySelector('p')
  const settings = createInitialSettingsV2()
  settings.translation.enabled = false
  settings.sites = {denyListEnabled: blocked, denyList: ['example.org']}
  const key = SETTINGS_STORAGE.settings.key
  const listeners = new Set()
  const queries = []
  const requestIds = []
  const cancellations = []
  const otherMessages = []
  const replies = []
  const chrome = {
    storage: {
      sync: {get: (_, done) => done({[key]: settings})},
      local: {get: (_, done) => done({})},
      onChanged: {
        addListener: listener => listeners.add(listener),
        removeListener: listener => listeners.delete(listener)
      }
    },
    runtime: {
      sendMessage(request, done) {
        if (request.action === MESSAGE_ACTIONS.DICTIONARY) {
          queries.push(new URL(request.url).searchParams.get('query'))
          requestIds.push(request.requestId)
          replies.push(done)
        } else if (request.action === MESSAGE_ACTIONS.CANCEL_DICTIONARY) {
          cancellations.push(request.requestId)
          // No acknowledgment: closing must not depend on the worker.
        } else {
          otherMessages.push(request)
          done({ok: true, data: []})
        }
      }
    }
  }

  const previous = new Map(['window', 'document', 'chrome'].map(key =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  t.after(() => {
    try {
      content.unregisterEventListener()
      // Clear runtime message timeouts even if an assertion failed mid-lookup.
      for (const reply of replies) reply({ok: true, data: {}})
    } finally {
      window.close()
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
    }
  })
  Object.assign(globalThis, {window, document, chrome})
  content.main()
  await flush()

  function click(target = word) {
    window.getSelection().selectAllChildren(word)
    for (const type of ['mousedown', 'mouseup']) {
      target.dispatchEvent(new window.MouseEvent(type, {bubbles: true, button: 0}))
    }
  }

  function doubleClick() {
    click()
    click()
  }

  async function resolveLookup() {
    assert.deepEqual(queries, ['hello'])
    await replyNext()
  }

  async function replyNext() {
    const items = [{handleEntry: 'hello', meansCollector: [{means: [{order: '1', value: '안녕'}]}]}]
    replies.shift()({ok: true, data: {searchResultMap: {searchResultListMap: {WORD: {items}}}}})
    await flush()
  }

  const hosts = () => document.querySelectorAll('[data-naverdic-popup]')
  const escape = () => document.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape'}))

  async function unblock() {
    settings.sites.denyListEnabled = false
    for (const listener of listeners) listener({[key]: {newValue: settings}}, 'sync')
    await flush()
  }

  return {
    content, listeners, queries, requestIds, cancellations, otherMessages,
    click, doubleClick, resolveLookup, replyNext, hosts, escape, unblock
  }
}

test('one click stays idle and a double click performs one lookup even after repeated startup', async t => {
  const app = await startContent(t)
  app.content.main()
  await flush()
  assert.equal(app.listeners.size, 1)

  app.click()
  assert.deepEqual(app.queries, [])
  assert.deepEqual(app.otherMessages, [])
  assert.equal(app.hosts().length, 0)

  app.click()
  await app.resolveLookup()
  assert.deepEqual(app.queries, ['hello'])
  assert.equal(app.hosts().length, 1)
  assert.match(app.hosts()[0].shadowRoot.querySelector('.naverdic-popup__body').textContent, /안녕/)
  assert.deepEqual(app.otherMessages, [{action: MESSAGE_ACTIONS.RECENT_SEARCH, operation: 'record', term: 'hello'}])
  app.escape()
  assert.deepEqual(app.cancellations, [])
})

test('composition skips new lookups but only a change to the source cancels a pending one', async t => {
  const app = await startContent(t)
  const editor = document.querySelector('p')
  editor.setAttribute('contenteditable', 'true')
  editor.focus()
  editor.dispatchEvent(new window.CompositionEvent('compositionstart'))
  app.doubleClick()
  await flush()
  assert.deepEqual(app.queries, [])
  assert.equal(app.hosts().length, 0)
  assert.deepEqual(app.otherMessages, [])

  editor.dispatchEvent(new window.CompositionEvent('compositionend'))
  app.doubleClick()
  await app.resolveLookup()
  app.doubleClick()
  editor.dispatchEvent(new window.CompositionEvent('compositionstart'))
  assert.equal(app.hosts().length, 1)
  assert.deepEqual(app.cancellations, [])
  editor.firstChild.data = '한'
  editor.dispatchEvent(new window.InputEvent('input', {isComposing: true}))
  assert.equal(app.hosts().length, 0)
  await app.replyNext()
  assert.deepEqual(app.cancellations, [app.requestIds[1]])
  assert.equal(app.hosts().length, 0)
  assert.deepEqual(app.otherMessages, [{action: MESSAGE_ACTIONS.RECENT_SEARCH, operation: 'record', term: 'hello'}])
})

test('a denied subdomain stays inactive until unblocked and stops responding on teardown', async t => {
  const app = await startContent(t, {blocked: true})
  app.doubleClick()
  await flush()
  assert.deepEqual(app.queries, [])
  assert.deepEqual(app.otherMessages, [])
  assert.equal(app.hosts().length, 0)

  await app.unblock()
  app.doubleClick()
  await app.resolveLookup()
  assert.deepEqual(app.queries, ['hello'])
  assert.equal(app.hosts().length, 1)
  assert.equal(app.otherMessages.length, 1)

  app.content.unregisterEventListener()
  assert.equal(app.listeners.size, 0)
  assert.equal(app.hosts().length, 0)

  app.doubleClick()
  await flush()
  assert.equal(app.otherMessages.length, 1)
  assert.deepEqual(app.queries, ['hello'])
  assert.equal(app.hosts().length, 0)
})

test('Escape during lookup prevents a late success from reopening the popup or recording history', async t => {
  const app = await startContent(t)
  app.doubleClick()
  assert.deepEqual(app.queries, ['hello'])
  assert.equal(app.hosts().length, 1)

  app.escape()
  assert.equal(app.hosts().length, 0)
  assert.ok(Number.isSafeInteger(app.requestIds[0]))
  assert.deepEqual(app.cancellations, [app.requestIds[0]])
  await app.resolveLookup()
  assert.deepEqual(app.queries, ['hello'])
  assert.equal(app.hosts().length, 0)
  assert.deepEqual(app.otherMessages, [])
})

test('repeated lookups cancel only superseded requests and ignore late replies without an acknowledgment', async t => {
  const app = await startContent(t)
  for (const word of ['Hello', 'World', 'Hello']) {
    document.querySelector('p').textContent = word
    app.doubleClick()
  }
  assert.deepEqual(app.queries, ['hello', 'world', 'hello'])
  assert.equal(new Set(app.requestIds).size, 3)
  assert.deepEqual(app.cancellations, app.requestIds.slice(0, 2))
  await app.replyNext()
  await app.replyNext()
  assert.equal(app.hosts()[0].shadowRoot.querySelector('.naverdic-popup').dataset.state, 'loading')
  assert.deepEqual(app.otherMessages, [])
  await app.replyNext()
  assert.equal(app.hosts()[0].shadowRoot.querySelector('.naverdic-popup').dataset.state, 'result')
  assert.deepEqual(app.otherMessages, [{action: MESSAGE_ACTIONS.RECENT_SEARCH, operation: 'record', term: 'hello'}])
  app.content.unregisterEventListener()
  assert.deepEqual(app.cancellations, app.requestIds.slice(0, 2))
})

for (const phase of ['loading', 'visible']) {
  for (const change of ['another occurrence', 'removal', 'identical replacement', 'edit']) {
    test(`${phase} lookup loses its source on ${change} without following the selection`, async t => {
      const app = await startContent(t)
      const word = document.querySelector('p')
      const other = word.cloneNode(true)
      document.body.append(other)
      app.doubleClick()
      if (phase === 'visible') await app.resolveLookup()

      if (change === 'another occurrence') {
        window.getSelection().selectAllChildren(other)
        document.dispatchEvent(new window.Event('selectionchange'))
      } else if (change === 'removal') {
        word.remove()
      } else if (change === 'identical replacement') {
        word.replaceWith(word.cloneNode(true))
      } else {
        word.firstChild.data = 'World'
      }
      await flush()
      assert.equal(app.hosts().length, 0)
      if (phase === 'loading') await app.resolveLookup()
      assert.equal(app.hosts().length, 0)
      assert.deepEqual(app.otherMessages.map(message => message.term), phase === 'visible' ? ['hello'] : [])
      assert.deepEqual(app.cancellations, phase === 'loading' ? [app.requestIds[0]] : [])
    })
  }
}

test('a response cannot use a new selection before selectionchange is delivered', async t => {
  const app = await startContent(t)
  const other = document.createElement('p')
  other.textContent = 'World'
  document.body.append(other)
  app.doubleClick()
  const popup = app.hosts()[0].shadowRoot.querySelector('.naverdic-popup')
  window.getSelection().selectAllChildren(other)
  await app.resolveLookup()
  assert.equal(popup.dataset.state, 'loading')
  assert.equal(app.hosts().length, 0)
  assert.deepEqual(app.otherMessages, [])
})

test('a result waiting for styles cannot be revealed or recorded after losing its selection', async t => {
  const app = await startContent(t)
  const css = Promise.withResolvers()
  chrome.runtime.getURL = name => name
  t.mock.method(globalThis, 'fetch', () => css.promise)
  app.doubleClick()
  await app.resolveLookup()
  const popup = app.hosts()[0].shadowRoot.querySelector('.naverdic-popup')
  assert.equal(popup.style.visibility, 'hidden')
  window.getSelection().removeAllRanges()
  css.resolve({ok: false})
  await flush()
  assert.equal(popup.style.visibility, 'hidden')
  assert.equal(app.hosts().length, 0)
  assert.deepEqual(app.otherMessages, [])
})

test('a change immediately after reveal prevents the queued history message', async t => {
  const app = await startContent(t)
  app.doubleClick()
  const popup = app.hosts()[0].shadowRoot.querySelector('.naverdic-popup')
  const observer = new window.MutationObserver(() => {
    if (popup.style.visibility === 'visible') window.getSelection().removeAllRanges()
  })
  observer.observe(popup, {attributeFilter: ['style']})
  await app.resolveLookup()
  observer.disconnect()
  assert.equal(window.getSelection().rangeCount, 0)
  assert.deepEqual(app.otherMessages, [])
  assert.equal(app.hosts().length, 0)
})

// jsdom exposes dialog.open, but has no showModal() or native top layer.
function createModal(parent = document.body) {
  const dialog = document.createElement('dialog')
  dialog.open = true
  const matches = dialog.matches.bind(dialog)
  dialog.matches = selector => selector === ':modal' ? dialog.open : matches(selector)
  parent.append(dialog)
  return dialog
}

test('a non-modal dialog keeps the document host and normal Escape behavior', async t => {
  const app = await startContent(t)
  const dialog = document.createElement('dialog')
  dialog.open = true
  document.body.append(dialog)
  dialog.append(document.querySelector('p'))
  app.doubleClick()
  await app.resolveLookup()
  assert.equal(app.hosts()[0].parentNode, document.documentElement)
  app.escape()
  assert.equal(app.hosts().length, 0)
  assert.equal(dialog.open, true)
})

test('the innermost modal owns the lookup and keeps control of site Escape and cancel', async t => {
  const app = await startContent(t)
  const outer = createModal()
  const inner = createModal(outer)
  inner.append(document.querySelector('p'))
  app.doubleClick()
  await app.resolveLookup()
  const [host] = app.hosts()
  assert.equal(host.parentNode, inner)
  const escape = target => target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, composed: true, cancelable: true
  }))
  assert.equal(escape(inner), true)
  inner.addEventListener('cancel', event => event.preventDefault(), {once: true})
  assert.equal(inner.dispatchEvent(new window.Event('cancel', {cancelable: true})), false)
  await flush()
  assert.equal(app.hosts()[0], host)
  const link = host.shadowRoot.querySelector('a')
  link.focus()
  assert.equal(escape(link), false)
  assert.equal(app.hosts().length, 0)
  assert.equal(inner.open, true)
  assert.equal(outer.open, true)
})

test('closing the selection modal clears the pending lookup timeout before the reply', async t => {
  const app = await startContent(t)
  const dialog = createModal()
  dialog.append(document.querySelector('p'))
  const scheduled = t.mock.method(globalThis, 'setTimeout')
  const cleared = t.mock.method(globalThis, 'clearTimeout')
  // The pointer can finish outside the selection's own subtree.
  app.click(document.body)
  app.click(document.body)
  assert.equal(app.hosts()[0].parentNode, dialog)
  const timeout = scheduled.mock.calls.find(call => call.arguments[1] === DEFAULT_MESSAGE_TIMEOUT_MS)
  assert.ok(timeout)
  dialog.open = false
  await flush()
  assert.ok(cleared.mock.calls.some(call => call.arguments[0] === timeout.result))
  assert.equal(scheduled.mock.calls.filter(call => call.arguments[1] === DEFAULT_MESSAGE_TIMEOUT_MS).length, 1)
  assert.deepEqual(app.cancellations, [app.requestIds[0]])
  await app.resolveLookup()
  assert.deepEqual(app.otherMessages, [])
})

for (const action of ['close', 'reopen', 'replace ancestor', 'another modal']) {
  test(`a modal lookup ignores a late success after ${action}`, async t => {
    const app = await startContent(t)
    const wrapper = document.createElement('section')
    document.body.append(wrapper)
    const dialog = createModal(wrapper)
    dialog.append(document.querySelector('p'))
    app.doubleClick()
    const [host] = app.hosts()
    assert.deepEqual(app.queries, ['hello'])
    if (action === 'replace ancestor') {
      wrapper.replaceWith(document.createElement('section'))
    } else if (action === 'another modal') {
      const button = document.createElement('button')
      createModal().append(button)
      button.focus()
    } else {
      dialog.open = false
      if (action === 'reopen') dialog.open = true
    }
    await flush()
    assert.equal(host.parentNode, null)
    assert.deepEqual(app.cancellations, [app.requestIds[0]])
    await app.resolveLookup()
    assert.equal(app.hosts().length, 0)
    assert.deepEqual(app.otherMessages, [])
  })
}

test('a result without a visible popup is discarded before recording history', async t => {
  const app = await startContent(t)
  app.doubleClick()
  const [host] = app.hosts()
  host.getClientRects = () => [{width: 0, height: 0}]
  host.shadowRoot.querySelector('.naverdic-popup').checkVisibility = () => false
  await app.resolveLookup()
  assert.equal(app.hosts().length, 0)
  assert.deepEqual(app.otherMessages, [])
})

for (const action of ['hidePopover', 'reinsert']) {
  test(`closing the manual popover via ${action} cancels the lookup but keeps the dialog`, async t => {
    const app = await startContent(t)
    const dialog = createModal()
    dialog.append(document.querySelector('p'))
    let popoverOpen = false
    window.HTMLElement.prototype.showPopover = function () {
      popoverOpen = true
      const matches = this.matches.bind(this)
      this.matches = selector => selector === ':popover-open' ? popoverOpen : matches(selector)
    }
    app.doubleClick()
    const [host] = app.hosts()
    assert.equal(host.popover, 'manual')
    if (action === 'hidePopover') {
      host.dispatchEvent(new window.ToggleEvent('beforetoggle', {oldState: 'open', newState: 'closed'}))
    } else {
      // Removing and reinserting a popover closes it without a beforetoggle event.
      popoverOpen = false
      dialog.append(host)
      await flush()
    }
    assert.equal(host.isConnected, false)
    assert.equal(host.style.getPropertyPriority('display'), '')
    assert.equal(host.style.display, 'none')
    assert.equal(dialog.open, true)
    assert.deepEqual(app.cancellations, [app.requestIds[0]])
    await app.resolveLookup()
    assert.equal(app.hosts().length, 0)
    assert.deepEqual(app.otherMessages, [])
  })
}

test('a cancelled modal popover mount leaves no host or lookup', async t => {
  const app = await startContent(t)
  createModal().append(document.querySelector('p'))
  // A cancelled beforetoggle returns normally without opening the popover.
  window.HTMLElement.prototype.showPopover = () => {}
  app.doubleClick()
  await flush()
  assert.deepEqual(app.queries, [])
  assert.equal(app.hosts().length, 0)
})
