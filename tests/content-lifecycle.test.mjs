import assert from 'node:assert/strict'
import test from 'node:test'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'

import {MESSAGE_ACTIONS} from '../src/messaging.mjs'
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
          replies.push(done)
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

  function click() {
    window.getSelection().selectAllChildren(word)
    for (const type of ['mousedown', 'mouseup']) {
      word.dispatchEvent(new window.MouseEvent(type, {bubbles: true, button: 0}))
    }
  }

  function doubleClick() {
    click()
    click()
  }

  async function resolveLookup() {
    assert.deepEqual(queries, ['hello'])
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

  return {content, listeners, queries, otherMessages, click, doubleClick, resolveLookup, hosts, escape, unblock}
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
  await app.resolveLookup()
  assert.deepEqual(app.queries, ['hello'])
  assert.equal(app.hosts().length, 0)
  assert.deepEqual(app.otherMessages, [])
})
