import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_MESSAGE_TIMEOUT_MS,
  MESSAGE_ACTIONS,
  MESSAGE_CONTRACTS,
  MESSAGE_ERROR_CODES,
  createCancelDictionaryRequest,
  createClearRecentSearchRequest,
  createDictionaryRequest,
  createErrorResponse,
  createRecentSearchRequest,
  createSuccessResponse,
  createTranslationRequest,
  isMessageResponse,
  reportMessageFailure,
  respondOnce,
  sendRuntimeMessage
} from '../src/messaging.mjs'
import {
  handleBackgroundMessage,
  registerBackgroundListener,
  validateMessageRequest
} from '../src/background-handler.mjs'
import {getProviderPreset} from '../src/translation-provider.mjs'
import {RECENT_SEARCH_STORAGE} from '../src/recent-search.mjs'
import {SETTINGS_STORAGE, createInitialSettingsV2} from '../src/settings-v2.mjs'

function jsonResponse(data, overrides = {}) {
  return {
    ok: true,
    status: 200,
    json: async () => data,
    ...overrides
  }
}

function dictionaryRequest(overrides = {}) {
  return createDictionaryRequest({
    method: 'GET',
    url: 'https://en.dict.naver.com/api3/enko/search?query=hello',
    ...overrides
  })
}

const owner = {tab: {id: 8}, frameId: 0, documentId: 'doc-1'}
const inline = dictionaryRequest({requestId: 1})
const cancel = createCancelDictionaryRequest({requestId: 1})
const flush = () => new Promise(resolve => setImmediate(resolve))

function backgroundChannel() {
  const listener = registerBackgroundListener({onMessage: {addListener() {}}})
  return (request, sender = owner) => {
    const replies = []
    assert.equal(listener(request, sender, response => replies.push(response)), true)
    return replies
  }
}

function translationRequest(overrides = {}) {
  return createTranslationRequest({
    method: 'POST',
    url: 'https://api-free.deepl.com/v2/translate',
    key: 'test-key',
    data: {text: ['hello'], target_lang: 'ko'},
    ...overrides
  })
}

class AsyncStorageArea {
  constructor(items = {}) {
    this.items = {...items}
    this.setCalls = []
  }

  get(keys, callback) {
    const requestedKeys = Array.isArray(keys) ? keys : [keys]
    const values = Object.fromEntries(requestedKeys
      .filter(key => Object.prototype.hasOwnProperty.call(this.items, key))
      .map(key => [key, this.items[key]]))
    setImmediate(() => callback(values))
  }

  set(values, callback) {
    this.setCalls.push({...values})
    setImmediate(() => {
      Object.assign(this.items, values)
      callback?.()
    })
  }

  remove(keys, callback) {
    setImmediate(() => {
      for (const key of (Array.isArray(keys) ? keys : [keys])) {
        delete this.items[key]
      }
      callback?.()
    })
  }
}

class DeferredRecentStorageArea extends AsyncStorageArea {
  constructor(items = {}) {
    super(items)
    this.pendingGets = []
  }

  get(keys, callback) {
    const requestedKeys = Array.isArray(keys) ? keys : [keys]
    const values = Object.fromEntries(requestedKeys
      .filter(key => Object.prototype.hasOwnProperty.call(this.items, key))
      .map(key => [key, this.items[key]]))
    this.pendingGets.push({callback, values})
  }

  resolveNextGet() {
    const pending = this.pendingGets.shift()
    pending?.callback(pending.values)
  }
}

function createRecentStorage({enabled = true, local = new AsyncStorageArea()} = {}) {
  const settings = createInitialSettingsV2()
  settings.recentSearch.enabled = enabled
  const listeners = new Set()
  const sync = new AsyncStorageArea({
    [SETTINGS_STORAGE.settings.key]: settings
  })
  return {
    sync,
    local,
    onChanged: {
      addListener(listener) {
        listeners.add(listener)
      },
      removeListener(listener) {
        listeners.delete(listener)
      }
    },
    updateSettings(changes) {
      const oldValue = sync.items[SETTINGS_STORAGE.settings.key]
      const newValue = {...oldValue, ...changes}
      sync.items[SETTINGS_STORAGE.settings.key] = newValue
      listeners.forEach(listener => listener({
        [SETTINGS_STORAGE.settings.key]: {oldValue, newValue}
      }, 'sync'))
    },
    setRecentSearchEnabled(nextEnabled) {
      this.updateSettings({
        recentSearch: {
          ...sync.items[SETTINGS_STORAGE.settings.key].recentSearch,
          enabled: nextEnabled
        }
      })
    },
    setPopupFontSize(nextFontSize) {
      this.updateSettings({
        popup: {
          ...sync.items[SETTINGS_STORAGE.settings.key].popup,
          fontSizePt: nextFontSize
        }
      })
    }
  }
}

test('documents the existing actions and creates their request envelopes', () => {
  assert.deepEqual(MESSAGE_ACTIONS, {
    DICTIONARY: 'endic',
    CANCEL_DICTIONARY: 'cancel-endic',
    TRANSLATION: 'translation',
    RECENT_SEARCH: 'recent-search'
  })
  assert.ok(MESSAGE_CONTRACTS.endic.request.includes("action: 'endic'"))
  assert.ok(MESSAGE_CONTRACTS['cancel-endic'].request.includes('requestId'))
  assert.ok(MESSAGE_CONTRACTS.translation.response.includes('TranslationResponse'))
  assert.ok(MESSAGE_CONTRACTS['recent-search'].request.includes("action: 'recent-search'"))

  assert.deepEqual(dictionaryRequest(), {
    action: 'endic',
    method: 'GET',
    url: 'https://en.dict.naver.com/api3/enko/search?query=hello'
  })
  assert.deepEqual(inline, {...dictionaryRequest(), requestId: 1})
  assert.deepEqual(cancel, {action: 'cancel-endic', requestId: 1})
  assert.deepEqual(translationRequest(), {
    action: 'translation',
    method: 'POST',
    url: 'https://api-free.deepl.com/v2/translate',
    key: 'test-key',
    data: {text: ['hello'], target_lang: 'ko'}
  })
  assert.deepEqual(createRecentSearchRequest({term: 'Hello'}), {
    action: MESSAGE_ACTIONS.RECENT_SEARCH,
    operation: 'record',
    term: 'Hello'
  })
  assert.deepEqual(createClearRecentSearchRequest(), {
    action: MESSAGE_ACTIONS.RECENT_SEARCH,
    operation: 'clear'
  })
  assert.deepEqual(createSuccessResponse({value: 1}), {ok: true, data: {value: 1}})
  assert.deepEqual(createErrorResponse('TEST', 'failed', {status: 500}), {
    ok: false,
    error: {code: 'TEST', message: 'failed', status: 500}
  })
})

test('rejects unknown and incomplete requests before calling fetch', async () => {
  let fetchCalls = 0
  const dependencies = {
    fetchFn: async () => {
      fetchCalls += 1
      return jsonResponse({})
    }
  }

  const cases = [
    [null, MESSAGE_ERROR_CODES.INVALID_REQUEST],
    [{action: 'unknown', url: 'https://example.com', method: 'GET'}, MESSAGE_ERROR_CODES.UNKNOWN_ACTION],
    [{action: 'endic', method: 'GET'}, MESSAGE_ERROR_CODES.MISSING_PAYLOAD],
    [{action: 'endic', method: 'POST', url: 'https://example.com'}, MESSAGE_ERROR_CODES.INVALID_REQUEST],
    [{action: 'endic', method: 'GET', url: 'not-a-url'}, MESSAGE_ERROR_CODES.INVALID_REQUEST],
    [{action: 'cancel-endic'}, MESSAGE_ERROR_CODES.INVALID_REQUEST],
    [{action: 'recent-search', operation: 'record'}, MESSAGE_ERROR_CODES.MISSING_PAYLOAD],
    [{action: 'recent-search', operation: 'unknown', term: 'hello'}, MESSAGE_ERROR_CODES.INVALID_REQUEST],
    [translationRequest({key: ''}), MESSAGE_ERROR_CODES.MISSING_PAYLOAD],
    [translationRequest({data: undefined}), MESSAGE_ERROR_CODES.MISSING_PAYLOAD],
    [translationRequest({data: {text: ['hello']}}), MESSAGE_ERROR_CODES.MISSING_PAYLOAD]
  ]

  for (const [request, code] of cases) {
    const response = await handleBackgroundMessage(request, dependencies)
    assert.equal(response.ok, false)
    assert.equal(response.error.code, code)
  }

  for (const requestId of [null, '1', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    for (const request of [inline, cancel]) {
      const response = await handleBackgroundMessage({...request, requestId}, dependencies)
      assert.equal(response.error.code, MESSAGE_ERROR_CODES.INVALID_REQUEST)
    }
  }
  assert.equal(fetchCalls, 0)
  assert.equal(validateMessageRequest(dictionaryRequest()), null)
  assert.equal(validateMessageRequest(cancel), null)
})

test('only the matching tab, frame, document and lookup can cancel an in-flight fetch', async t => {
  const network = Promise.withResolvers()
  t.after(() => network.resolve(jsonResponse({})))
  const fetch = t.mock.method(globalThis, 'fetch', () => network.promise)
  const send = backgroundChannel()
  const pending = send(inline)
  const incomplete = [
    {...owner, tab: undefined},
    {...owner, frameId: undefined},
    {...owner, documentId: undefined}
  ]
  const others = [
    send(inline, {...owner, tab: {id: 9}}),
    send(inline, {...owner, frameId: 1}),
    send(inline, {...owner, documentId: 'doc-2'}),
    send({...inline, requestId: 2}),
    send(dictionaryRequest()),
    ...incomplete.map(sender => send(inline, sender))
  ]
  await flush()
  const signals = fetch.mock.calls.map(call => call.arguments[1].signal)
  const ignored = incomplete.map(sender => send(cancel, sender))
  const duplicate = send(inline)
  const first = send(cancel)
  const second = send(cancel)
  await flush()
  assert.equal(signals[0].aborted, true)
  assert.equal(fetch.mock.callCount(), 1 + others.length)
  assert.equal(duplicate[0].error.code, MESSAGE_ERROR_CODES.INVALID_REQUEST)
  assert.deepEqual(first, [createSuccessResponse(true)])
  assert.deepEqual(second, [createSuccessResponse(false)])
  for (const replies of ignored) assert.deepEqual(replies, [createSuccessResponse(false)])
  // The transport has ignored the abort and has not settled yet.
  assert.equal(pending[0].error.code, MESSAGE_ERROR_CODES.ABORTED)
  network.resolve(jsonResponse({word: 'hello'}))
  await flush()
  assert.equal(pending.length, 1)
  for (const replies of others) assert.deepEqual(replies, [createSuccessResponse({word: 'hello'})])
  const late = send({...cancel, requestId: 2})
  await flush()
  assert.deepEqual(late, [createSuccessResponse(false)])
  assert.ok(signals.slice(1).every(signal => !signal.aborted))
})

test('only the original worker can abort a JSON read and clear its deadline', async t => {
  const scheduled = t.mock.method(globalThis, 'setTimeout')
  const cleared = t.mock.method(globalThis, 'clearTimeout')
  const body = Promise.withResolvers()
  t.after(() => body.resolve({}))
  const read = t.mock.fn(() => body.promise)
  const fetch = t.mock.method(globalThis, 'fetch', (_url, {signal}) => {
    signal.addEventListener('abort', () => body.reject(signal.reason), {once: true})
    return jsonResponse(null, {json: read})
  })
  const send = backgroundChannel()
  const result = send(inline)
  await flush()
  assert.equal(read.mock.callCount(), 1)
  const restarted = backgroundChannel()
  const stale = restarted(cancel)
  await flush()
  const {signal} = fetch.mock.calls[0].arguments[1]
  assert.equal(signal.aborted, false)
  assert.deepEqual(stale, [createSuccessResponse(false)])
  send(cancel)
  await flush()
  assert.equal(signal.aborted, true)
  assert.equal(result.length, 1)
  assert.equal(result[0].error.code, MESSAGE_ERROR_CODES.ABORTED)
  assert.equal(scheduled.mock.callCount(), 1)
  assert.equal(cleared.mock.calls[0].arguments[0], scheduled.mock.calls[0].result)
})

test('a timed-out inline request is released before a late cancellation', async t => {
  const timer = t.mock.method(globalThis, 'setTimeout', () => ({}))
  const fetch = t.mock.method(globalThis, 'fetch', () => new Promise(() => {}))
  const send = backgroundChannel()
  const result = send(inline)
  await flush()
  const [expire, delay] = timer.mock.calls[0].arguments
  assert.equal(delay, DEFAULT_MESSAGE_TIMEOUT_MS)
  expire()
  await flush()
  const late = send(cancel)
  await flush()
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
  assert.equal(result.length, 1)
  assert.equal(result[0].error.code, MESSAGE_ERROR_CODES.TIMEOUT)
  assert.deepEqual(late, [createSuccessResponse(false)])
})

test('cancelling as the body resolves releases the lookup and permits reuse after settlement', async () => {
  const body = Promise.withResolvers()
  const pendingDictionaries = new Map()
  const send = request => handleBackgroundMessage(request, {
    sender: owner,
    pendingDictionaries,
    fetchFn: () => jsonResponse(null, {json: () => body.promise})
  })
  const result = send(inline)
  await flush()
  assert.equal(pendingDictionaries.size, 1)
  body.resolve({word: 'hello'})
  assert.deepEqual(await send(cancel), createSuccessResponse(true))
  assert.equal((await result).error.code, MESSAGE_ERROR_CODES.ABORTED)
  assert.equal(pendingDictionaries.size, 0)
  assert.deepEqual(await send(inline), createSuccessResponse({word: 'hello'}))
  assert.equal(pendingDictionaries.size, 0)
  assert.deepEqual(await send(cancel), createSuccessResponse(false))
})

test('serializes recent-search writes across concurrent extension contexts', async () => {
  const storage = createRecentStorage()
  const [first, second] = await Promise.all([
    handleBackgroundMessage(createRecentSearchRequest({term: 'first'}), {storage}),
    handleBackgroundMessage(createRecentSearchRequest({term: 'second'}), {storage})
  ])

  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.deepEqual(
    storage.local.items[RECENT_SEARCH_STORAGE.key].sort(),
    ['first', 'second']
  )
  assert.equal(storage.local.setCalls.length, 2)
})

test('clears stored recent searches when the opt-in setting changes off', async () => {
  const storage = createRecentStorage({
    local: new AsyncStorageArea({[RECENT_SEARCH_STORAGE.key]: ['stored']})
  })
  const runtime = {onMessage: {addListener() {}}}
  registerBackgroundListener(runtime, () => createSuccessResponse([]), storage)

  storage.setRecentSearchEnabled(false)
  await new Promise(resolve => setImmediate(() => setImmediate(resolve)))

  assert.equal(RECENT_SEARCH_STORAGE.key in storage.local.items, false)
})

test('does not write a queued recent search after the opt-in setting changes off', async () => {
  const local = new DeferredRecentStorageArea()
  const storage = createRecentStorage({local})
  const pending = handleBackgroundMessage(
    createRecentSearchRequest({term: 'stale'}),
    {storage}
  )

  await new Promise(resolve => setImmediate(() => setImmediate(resolve)))
  storage.setRecentSearchEnabled(false)
  local.resolveNextGet()

  const response = await pending
  assert.deepEqual(response, {ok: true, data: []})
  assert.equal(local.setCalls.length, 0)
  assert.equal(RECENT_SEARCH_STORAGE.key in local.items, false)
})

test('keeps a queued recent search when an unrelated setting changes', async () => {
  const local = new DeferredRecentStorageArea()
  const storage = createRecentStorage({local})
  const pending = handleBackgroundMessage(
    createRecentSearchRequest({term: 'stale'}),
    {storage}
  )

  await new Promise(resolve => setImmediate(() => setImmediate(resolve)))
  storage.setPopupFontSize(12)
  local.resolveNextGet()

  const response = await pending
  assert.deepEqual(response, {ok: true, data: ['stale']})
  assert.deepEqual(local.items[RECENT_SEARCH_STORAGE.key], ['stale'])
  assert.equal(local.setCalls.length, 1)
})

test('returns a shared success response for dictionary and translation requests', async () => {
  const dictionaryData = {searchResultMap: {searchResultListMap: {WORD: {items: []}}}}
  const translationData = {translations: [{text: '안녕'}]}
  const calls = []

  const dictionaryResponse = await handleBackgroundMessage(dictionaryRequest(), {
    fetchFn: async (url, options) => {
      calls.push({url, options})
      return jsonResponse(dictionaryData)
    }
  })
  const translationResponse = await handleBackgroundMessage(translationRequest(), {
    fetchFn: async (url, options) => {
      calls.push({url, options})
      return jsonResponse(translationData)
    }
  })

  assert.deepEqual(dictionaryResponse, {ok: true, data: dictionaryData})
  assert.deepEqual(translationResponse, {ok: true, data: translationData})
  assert.deepEqual(calls[0].options, {method: 'GET', signal: calls[0].options.signal})
  assert.equal(calls[1].options.method, 'POST')
  assert.equal(calls[1].options.headers.Authorization, 'DeepL-Auth-Key test-key')
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    text: ['hello'],
    target_lang: 'ko'
  })
})

test('routes provider-backed translation messages through the selected adapter', async () => {
  const provider = getProviderPreset('gemini')
  const response = await handleBackgroundMessage({
    action: MESSAGE_ACTIONS.TRANSLATION,
    provider,
    key: 'gemini-secret',
    data: {text: ['hello'], targetLanguage: 'ko'}
  }, {
    fetchFn: async (_url, options) => {
      assert.equal(options.headers['x-goog-api-key'], 'gemini-secret')
      return jsonResponse({
        candidates: [{content: {parts: [{text: '안녕하세요'}]}}]
      })
    }
  })

  assert.deepEqual(response, {
    ok: true,
    data: {candidates: [{content: {parts: [{text: '안녕하세요'}]}}]}
  })
})

test('turns HTTP, network, timeout, and malformed responses into explicit errors', async () => {
  const httpError = await handleBackgroundMessage(dictionaryRequest(), {
    fetchFn: async () => jsonResponse({message: 'unauthorized'}, {ok: false, status: 401})
  })
  assert.equal(httpError.ok, false)
  assert.equal(httpError.error.code, MESSAGE_ERROR_CODES.HTTP_ERROR)
  assert.equal(httpError.error.status, 401)

  const invalidJson = await handleBackgroundMessage(dictionaryRequest(), {
    fetchFn: async () => ({ok: true, status: 200, json: async () => { throw new Error('bad json') }})
  })
  assert.equal(invalidJson.error.code, MESSAGE_ERROR_CODES.INVALID_RESPONSE)

  const invalidTranslation = await handleBackgroundMessage(translationRequest(), {
    fetchFn: async () => jsonResponse({translations: []})
  })
  assert.equal(invalidTranslation.error.code, MESSAGE_ERROR_CODES.INVALID_RESPONSE)

  const networkError = await handleBackgroundMessage(dictionaryRequest(), {
    fetchFn: async () => { throw new Error('offline') }
  })
  assert.equal(networkError.error.code, MESSAGE_ERROR_CODES.NETWORK_ERROR)

  const timeout = await handleBackgroundMessage(dictionaryRequest(), {
    fetchFn: () => new Promise(() => {}),
    timeoutMs: 5
  })
  assert.equal(timeout.error.code, MESSAGE_ERROR_CODES.TIMEOUT)

  const bodyTimeout = await handleBackgroundMessage(dictionaryRequest(), {
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: () => new Promise(() => {})
    }),
    timeoutMs: 5
  })
  assert.equal(bodyTimeout.error.code, MESSAGE_ERROR_CODES.TIMEOUT)
})

test('runtime sender handles lastError, invalid responses, timeout, and duplicate delivery', async () => {
  const request = dictionaryRequest()
  const success = createSuccessResponse({searchResultMap: {}})

  const duplicate = await sendRuntimeMessage({
    sendMessage(_request, callback) {
      callback(success)
      callback(createErrorResponse(MESSAGE_ERROR_CODES.NETWORK_ERROR, 'late'))
    }
  }, request, {timeoutMs: 20})
  assert.deepEqual(duplicate, success)

  const lastError = await sendRuntimeMessage({
    lastError: {message: 'The message port closed.'},
    sendMessage(_request, callback) {
      callback(undefined)
    }
  }, request, {timeoutMs: 20})
  assert.equal(lastError.error.code, MESSAGE_ERROR_CODES.RUNTIME_ERROR)
  assert.equal(lastError.error.message, 'The message port closed.')

  const invalid = await sendRuntimeMessage({
    sendMessage(_request, callback) {
      callback({searchResultMap: {}})
    }
  }, request, {timeoutMs: 20})
  assert.equal(invalid.error.code, MESSAGE_ERROR_CODES.INVALID_RESPONSE)

  const timeout = await sendRuntimeMessage({
    sendMessage() {}
  }, request, {timeoutMs: 5})
  assert.equal(timeout.error.code, MESSAGE_ERROR_CODES.TIMEOUT)

  const promiseResponse = await sendRuntimeMessage({
    sendMessage() {
      return Promise.resolve(success)
    }
  }, request, {timeoutMs: 20})
  assert.deepEqual(promiseResponse, success)
})

test('aborting the local runtime wait ignores late delivery and skips pre-cancelled sends', async () => {
  const controller = new AbortController()
  const callbacks = []
  const runtime = {sendMessage(_request, done) { callbacks.push(done) }}
  const send = () => sendRuntimeMessage(runtime, dictionaryRequest(), {signal: controller.signal})

  const pending = send()
  controller.abort()
  callbacks[0](createSuccessResponse({}))
  assert.equal((await pending).error.code, MESSAGE_ERROR_CODES.ABORTED)
  assert.equal((await send()).error.code, MESSAGE_ERROR_CODES.ABORTED)
  assert.equal(callbacks.length, 1)
})

test('only a dispatched, pending inline lookup sends a best-effort cancellation', async () => {
  const sent = []
  const runtime = {
    sendMessage(request) {
      sent.push(request)
      if (request.action === MESSAGE_ACTIONS.CANCEL_DICTIONARY) throw new Error('Worker unavailable')
    }
  }
  const controller = new AbortController()
  const send = request => sendRuntimeMessage(runtime, request, {signal: controller.signal})
  const translation = translationRequest()
  const pending = [send(translation), send(inline)]
  controller.abort()
  pending.push(send(inline))
  for (const response of await Promise.all(pending)) {
    assert.equal(response.error.code, MESSAGE_ERROR_CODES.ABORTED)
  }
  assert.deepEqual(sent, [translation, inline, cancel])
})

test('respondOnce and failure reporting prevent duplicate or silent handling', () => {
  const sent = []
  const respond = respondOnce(response => sent.push(response))
  assert.equal(respond(createSuccessResponse('first')), true)
  assert.equal(respond(createSuccessResponse('second')), false)
  assert.deepEqual(sent, [createSuccessResponse('first')])

  const errors = []
  const failed = createErrorResponse(MESSAGE_ERROR_CODES.TIMEOUT, 'timed out')
  assert.equal(reportMessageFailure('lookup', failed, {error: message => errors.push(message)}), true)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /TIMEOUT/)
  assert.equal(reportMessageFailure('lookup', createSuccessResponse('ok'), {
    error: () => { throw new Error('success should not be logged') }
  }), false)
  assert.equal(isMessageResponse(failed), true)
  assert.equal(DEFAULT_MESSAGE_TIMEOUT_MS > 0, true)
})

test('background listener keeps the channel open and sends one response', async () => {
  let listener
  const runtime = {
    onMessage: {
      addListener(value) {
        listener = value
      }
    }
  }
  const response = createSuccessResponse({value: 1})
  registerBackgroundListener(runtime, async () => response)

  const sent = []
  assert.equal(listener(dictionaryRequest(), {}, value => sent.push(value)), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(sent, [response])

  const failedRuntime = {
    onMessage: {
      addListener(value) {
        listener = value
      }
    }
  }
  registerBackgroundListener(failedRuntime, async () => {
    throw new Error('unexpected')
  })

  const failures = []
  assert.equal(listener(dictionaryRequest(), {}, value => failures.push(value)), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(failures.length, 1)
  assert.equal(failures[0].error.code, MESSAGE_ERROR_CODES.INTERNAL_ERROR)
})
