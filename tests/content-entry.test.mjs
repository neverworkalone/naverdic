import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {build} from 'vite'

import {MESSAGE_ACTIONS} from '../src/messaging.mjs'
import {createInitialSettingsV2, SETTINGS_STORAGE} from '../src/settings-v2.mjs'

test('the built frame entry starts settings immediately and only handles new, allowed input', async t => {
  const outDir = await mkdtemp(join(tmpdir(), 'naverdic-entry-'))
  t.after(() => rm(outDir, {recursive: true, force: true}))
  await build({logLevel: 'silent', build: {outDir}})
  const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.content_scripts.length, 1)
  const [script] = manifest.content_scripts
  assert.equal(script.run_at, 'document_end')
  assert.equal(script.all_frames, true)

  const {window} = new JSDOM('<p>Apple</p>', {
    url: 'https://news.example.org/',
    runScripts: 'outside-only'
  })
  t.after(() => window.close())
  const word = window.document.querySelector('p')
  window.getSelection().selectAllChildren(word)
  const selection = t.mock.method(window, 'getSelection')
  const listeners = []
  const reads = []
  const messages = []
  const settings = createInitialSettingsV2()
  settings.sites = {denyListEnabled: true, denyList: ['example.org']}
  const key = SETTINGS_STORAGE.settings.key
  window.Translator = {
    availability: t.mock.fn(async () => 'available'),
    create: t.mock.fn(async () => ({translate: async () => '사과'}))
  }
  window.chrome = {
    storage: {
      sync: {get: (_, done) => reads.push(done)},
      local: {get: (_, done) => done({})},
      onChanged: {addListener: fn => listeners.push(fn)}
    },
    runtime: {
      sendMessage(request, done) {
        messages.push(request.action)
        done({ok: true, data: {}})
      }
    }
  }
  function doubleClick() {
    for (const type of ['mousedown', 'mouseup', 'mousedown', 'mouseup']) {
      word.dispatchEvent(new window.MouseEvent(type, {bubbles: true}))
    }
  }

  async function applySettings() {
    listeners[0]({[key]: {newValue: settings}}, 'sync')
    reads.shift()({[key]: settings})
    await flush()
  }

  const files = await Promise.all(script.js.map(file => readFile(join(outDir, file), 'utf8')))
  for (const source of files) window.eval(source)
  // Injection must start the read in this task, without a module fetch.
  assert.equal(listeners.length, 1)
  assert.equal(reads.length, 1)
  doubleClick()
  reads.shift()({[key]: settings})
  await flush()
  doubleClick()
  assert.equal(window.Translator.availability.mock.callCount(), 0)
  settings.sites.denyListEnabled = false
  await applySettings()
  assert.equal(window.Translator.availability.mock.callCount(), 1)
  assert.equal(selection.mock.callCount(), 0)
  assert.deepEqual(messages, [])

  word.setAttribute('contenteditable', 'true')
  word.dispatchEvent(new window.CompositionEvent('compositionstart'))
  settings.popup.fontSizePt += 1
  await applySettings()
  doubleClick()
  assert.deepEqual(messages, [])
  assert.equal(selection.mock.callCount(), 0)
  word.dispatchEvent(new window.CompositionEvent('compositionend'))
  word.removeAttribute('contenteditable')

  doubleClick()
  assert.deepEqual(messages, [MESSAGE_ACTIONS.DICTIONARY])
  assert.equal(window.document.querySelectorAll('[data-naverdic-popup]').length, 1)
  await flush()

  // A prepared Translator must start inside the drag's mouseup handler.
  assert.equal(window.Translator.create.mock.callCount(), 0)
  for (const type of ['mousedown', 'mousemove', 'mouseup']) {
    word.dispatchEvent(new window.MouseEvent(type, {
      bubbles: true, ctrlKey: true, clientX: type === 'mousedown' ? 0 : 40
    }))
  }
  assert.equal(window.Translator.create.mock.callCount(), 1)
  await flush()

  // A blocked frame must forget an editor even when compositionend is missed.
  word.setAttribute('contenteditable', 'true')
  word.dispatchEvent(new window.CompositionEvent('compositionstart'))
  settings.sites.denyListEnabled = true
  await applySettings()
  settings.sites.denyListEnabled = false
  await applySettings()
  doubleClick()
  assert.deepEqual(messages, [MESSAGE_ACTIONS.DICTIONARY, MESSAGE_ACTIONS.DICTIONARY])
})
