import {
  checkTrigger,
  createInteractionController,
  getDictionaryQuery,
  getSelectionText,
  isDeniedSite
} from './content-interaction.mjs'
import {createContentSettingsLifecycle} from './content-settings.mjs'
import {createInlinePopupDataClient} from './content-data.mjs'
import {createPopupAnchor} from './content-position.mjs'
import {createPopupController, findPopupModal, POPUP_STATES} from './content-popup.mjs'
import {resolvePopupState} from './popup-state.mjs'
import {
  createPopupRequestCoordinator,
  isAbortError,
  POPUP_REQUEST_STATUSES
} from './content-request.mjs'
import {createChromeTranslatorRuntime} from './chrome-translator.mjs'
import {SETTINGS_V2_DEFAULTS} from './settings-v2.mjs'
import {
  createRecentSearchRequest,
  MESSAGE_ERROR_CODES,
  reportMessageFailure,
  sendRuntimeMessage
} from './messaging.mjs'
import {
  DEFAULT_OPTIONS,
  STORAGE_DEFAULTS
} from './settings.mjs'
import {
  CHROME_TRANSLATOR_PROVIDER_ID,
  getProviderPreset
} from './translation-provider.mjs'
import {
  normalizeRecentSearchTerm
} from './recent-search.mjs'

export {DEFAULT_OPTIONS, STORAGE_DEFAULTS}

const popupWidth = 360
let popupColor = SETTINGS_V2_DEFAULTS.popup.backgroundColor
let popupFontColor = DEFAULT_OPTIONS.POPUP_FONT_COLOR
let popupFontsize = DEFAULT_OPTIONS.POPUP_FONT_SIZE

let activeInteractionController = null
let storageLifecycle = null
let chromeTranslatorRuntime = null
let activeTranslationProviderId = ''
let interactionConfigurationRevision = 0
let popupController = null
let popupRequestCoordinator = null
let popupDataClient = null
let activeRecentSearchEnabled = false
let activeRecentSearchStateRevision = 0

function getPopupController() {
  if (!popupController) {
    popupController = createPopupController({
      document,
      window,
      options: {
        width: popupWidth,
        backgroundColor: popupColor,
        fontColor: popupFontColor,
        fontSizePt: popupFontsize
      }
    })
  }

  return popupController
}

function getPopupRequestCoordinator() {
  if (!popupRequestCoordinator) {
    popupRequestCoordinator = createPopupRequestCoordinator()
  }

  return popupRequestCoordinator
}

function getPopupDataClient() {
  if (!popupDataClient) {
    popupDataClient = createInlinePopupDataClient({
      runtime: chrome.runtime,
      getChromeTranslatorRuntime
    })
  }

  return popupDataClient
}

function getChromeTranslatorRuntime() {
  if (!chromeTranslatorRuntime) {
    chromeTranslatorRuntime = createChromeTranslatorRuntime()
  }
  return chromeTranslatorRuntime
}

function isCurrentLookup(requestId) {
  return popupRequestCoordinator.isCurrent(requestId) && popupController.checkSource()
}

function trackInlineRecentSearch(query, requestId) {
  const term = normalizeRecentSearchTerm(query)
  if (!activeRecentSearchEnabled || !term) {
    return
  }

  const settingsRevision = activeRecentSearchStateRevision
  void Promise.resolve().then(() => {
    if (!activeRecentSearchEnabled ||
        settingsRevision !== activeRecentSearchStateRevision ||
        !isCurrentLookup(requestId)) {
      return
    }

    return sendRuntimeMessage(
      globalThis.chrome?.runtime,
      createRecentSearchRequest({term})
    )
  })
}

function prepareChromeTranslatorRuntime() {
  return getChromeTranslatorRuntime()
}

function reportPopupError(scope, error) {
  if (isAbortError(error)) {
    return
  }

  if (error?.response) {
    reportMessageFailure(scope, error.response)
    return
  }

  reportMessageFailure(scope, {
    ok: false,
    error: {
      code: error?.code || MESSAGE_ERROR_CODES.RUNTIME_ERROR,
      message: error?.message || 'The popup request failed.'
    }
  })
}

function renderRequestResult(type, result) {
  if (!isCurrentLookup(result.requestId)) {
    return
  }

  const resolved = resolvePopupState(type, result)
  if (!resolved) {
    return
  }

  if (resolved.state === POPUP_STATES.ERROR) {
    reportPopupError(type === 'translation' ? 'translation' : 'dictionary lookup', result.error)
  }

  return popupController.update(resolved.state, resolved.data)
}

function openPopup(event, key = null, type = 'search', source = '') {
  const selection = window.getSelection?.()
  const text = getSelectionText(selection)
  if (!text) {
    return
  }

  const isTranslation = type === 'translate'
  const popupType = isTranslation ? 'translation' : 'dictionary'
  const query = isTranslation ? text : getDictionaryQuery(text)
  if (!query) {
    return
  }

  const controller = getPopupController()
  const coordinator = getPopupRequestCoordinator()
  const mounted = controller.open({
    popupType,
    popupAnchor: createPopupAnchor({selection, event, window, text}),
    popupModal: findPopupModal(event, selection),
    onPopupClose: reason => coordinator.cancel(`Popup closed: ${reason}`)
  })

  if (!mounted) {
    return
  }

  const dataClient = getPopupDataClient()
  const request = isTranslation
    ? ({signal}) => dataClient.translate(query, key, {signal})
    : options => dataClient.lookupDictionary(query, options)

  coordinator.run(request).then(async result => {
    const shown = await renderRequestResult(popupType, result)
    if (shown && !isTranslation &&
        source === 'double-click' &&
        result.status === POPUP_REQUEST_STATUSES.SUCCESS) {
      trackInlineRecentSearch(query, result.requestId)
    }
  })
}

function removePopup() {
  popupRequestCoordinator?.cancel('Popup removed')
  popupController?.close('programmatic', {notify: false})
}

function applyOptions(items) {
  const configurationRevision = ++interactionConfigurationRevision
  const nextItems = items || {}
  const nextRecentSearchEnabled = Boolean(nextItems.recentSearchEnabled)
  if (nextRecentSearchEnabled !== activeRecentSearchEnabled) {
    activeRecentSearchStateRevision += 1
  }
  activeRecentSearchEnabled = nextRecentSearchEnabled
  const nextProviderId = nextItems.translationProviderId || 'deepl-free'
  const nextNeedsChromeRuntime = nextProviderId === CHROME_TRANSLATOR_PROVIDER_ID &&
    Boolean(nextItems.translate)

  if (activeTranslationProviderId === CHROME_TRANSLATOR_PROVIDER_ID &&
      !nextNeedsChromeRuntime) {
    chromeTranslatorRuntime?.destroy()
    chromeTranslatorRuntime = null
  }
  activeTranslationProviderId = nextProviderId

  removePopup()

  popupColor = nextItems.popup_bgcolor || SETTINGS_V2_DEFAULTS.popup.backgroundColor
  popupFontColor = nextItems.popup_fontcolor || DEFAULT_OPTIONS.POPUP_FONT_COLOR
  popupFontsize = nextItems.popup_fontsize || DEFAULT_OPTIONS.POPUP_FONT_SIZE
  popupController?.setOptions({
    backgroundColor: popupColor,
    fontColor: popupFontColor,
    fontSizePt: popupFontsize
  })

  const host = window.location.hostname || window.location.host
  if ((!nextItems.dclick && !nextItems.drag && !nextItems.translate) ||
      isDeniedSite(host, nextItems.safe_urls, nextItems.use_deny_list)) {
    activeInteractionController?.destroy()
    activeInteractionController = null
    return
  }

  const translationRequest = {
    provider: nextItems.translationProvider || getProviderPreset('deepl-free'),
    credential: nextItems.translationCredential || '',
    targetLanguage: nextItems.translationTargetLanguage || 'ko'
  }

  const bindInteractionController = () => {
    if (configurationRevision !== interactionConfigurationRevision) {
      return
    }

    const options = {...nextItems, translationRequest}
    // Keep tracking the current editor through an enabled settings refresh.
    if (activeInteractionController) {
      activeInteractionController.setOptions(options)
      return
    }

    // This content script is injected into every frame (manifest all_frames).
    // Binding to this frame's document keeps selection and events local to the
    // browsing context; events do not bubble across iframe boundaries.
    activeInteractionController = createInteractionController(options, {
      target: document,
      openPopup,
      removePopup,
      checkTrigger
    })
  }

  if (nextNeedsChromeRuntime) {
    // Warm the availability state without gating dictionary interaction on it.
    // Translator availability can wait on browser/network state; delaying the
    // document handlers would make double-click dictionary lookup appear dead.
    // Model downloads still only start from the explicit settings click path.
    try {
      const availability = prepareChromeTranslatorRuntime().refreshAvailability?.()
      availability?.catch?.(() => {})
    } catch (_error) {
      // An unavailable Translator API must not disable dictionary lookup.
    }
  }

  bindInteractionController()
}

export function unregisterEventListener() {
  interactionConfigurationRevision += 1
  storageLifecycle?.stop()
  storageLifecycle = null
  activeInteractionController?.destroy()
  activeInteractionController = null
  popupRequestCoordinator?.cancel('Content script unregistered')
  popupController?.close('unregister', {notify: false})
  chromeTranslatorRuntime?.destroy()
  chromeTranslatorRuntime = null
  activeTranslationProviderId = ''
  activeRecentSearchEnabled = false
  activeRecentSearchStateRevision += 1
}

export function registerEventListener() {
  if (storageLifecycle) {
    return
  }

  const storage = typeof chrome === 'undefined' ? null : chrome.storage
  storageLifecycle = createContentSettingsLifecycle({
    storage,
    onApply: applyOptions
  })
  storageLifecycle.start()
}

export function main() {
  registerEventListener()
}
