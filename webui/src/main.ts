import './rAF-shim'
import { createApp } from 'vue'
import * as VueRuntime from 'vue'
import * as VueI18nRuntime from 'vue-i18n'
import * as VueRouterRuntime from 'vue-router'
import * as PiniaRuntime from 'pinia'
import { createPinia } from 'pinia'
import App from './App.vue'
import router, { registerPatchRoutes } from './router'
import { i18n } from './i18n'
import hostRuntime from './hostRuntime'
import { useWizardStore } from './stores/wizard'
import { useUIPatchesStore } from './stores/uiPatches'
import { applyThemePatches } from './theme'
import { createBootstrapManager } from './bootstrap'
import { buildLocaleBundles, fetchPluginStrings, type PluginStringsResponse } from './pluginStrings'
import './styles/spring-tokens.css'
import './styles/theme.css'
import './styles/settings.css'
import { installInteractionMotion } from './composables/motion'
import { useConfirm } from './composables/confirm'
import { installAuthGate, bootstrapSession } from './auth'

installAuthGate()

const app = createApp(App)
const pinia = createPinia()
app.use(pinia)
app.use(router)
app.use(i18n)

const wizard = useWizardStore(pinia)
wizard.loadFromStorage()

window.__0KAY_VUE__ = VueRuntime
window.__0KAY_VUE_I18N__ = VueI18nRuntime
window.__0KAY_VUE_ROUTER__ = VueRouterRuntime
window.__0KAY_PINIA__ = PiniaRuntime
window.__0KAY_HOST_RUNTIME__ = hostRuntime

window.__0KAY_UI__ = {
  confirm: (options) => useConfirm().confirm(options),
}

window.__0KAY_HOST__ = {
  getPersona: () => ({ ...wizard.persona }),
  setPersona: (patch) => {
    wizard.setPersona(patch || {})
    wizard.saveToStorage()
  },
  saveConfig: () => wizard.saveToStorage(),
}

const ui = useUIPatchesStore(pinia)

const bootstrap = createBootstrapManager(url => import(/* @vite-ignore */ url))

async function installBootstrapModules() {
  await bootstrap.sync(ui.bootstrapItems)
}

const mergedPluginStrings = new Set<string>()
/**
 * One request per plugin, not one per call.
 *
 * `loadPluginStrings` runs again whenever patches are re-applied, and a patch
 * refresh during boot landed a second call while the first was still in flight —
 * every plugin's strings endpoint was requested twice. Plugins without a strings
 * resource answer 404, so a clean boot logged eight failures for four plugins and
 * read like the app was broken. Keeping the promise means the second call joins
 * the first.
 */
const pluginStringsRequests = new Map<string, Promise<PluginStringsResponse | null>>()
function stringsForPlugin(name: string) {
  let request = pluginStringsRequests.get(name)
  if (!request) {
    request = fetchPluginStrings(name)
    pluginStringsRequests.set(name, request)
  }
  return request
}

async function loadPluginStrings() {
  const pending = ui.pluginNames.filter((name) => !mergedPluginStrings.has(name))
  if (!pending.length) return
  const entries = await Promise.all(
    pending.map(async (name) => ({ name, response: await stringsForPlugin(name) })),
  )
  for (const [locale, namespaces] of Object.entries(buildLocaleBundles(entries))) {
    for (const [namespace, messages] of Object.entries(namespaces)) {
      i18n.global.mergeLocaleMessage(locale, { [namespace]: messages })
    }
  }
  for (const name of pending) mergedPluginStrings.add(name)
}

function applyPatchesAndRematch() {
  registerPatchRoutes()
  void installBootstrapModules()
  void loadPluginStrings()
  applyThemePatches(ui.themePatches)
  const cur = router.currentRoute.value
  if (cur.matched.some((r) => r.name === 'catch-all')) {
    const path = cur.fullPath
    void router.replace(path).catch(() => {})
  }
}

ui.fetchPatches().then(applyPatchesAndRematch).catch(() => {
  registerPatchRoutes()
  void installBootstrapModules()
  void loadPluginStrings()
  applyThemePatches(ui.themePatches)
})

// The patch poller refreshes patches.value every 15s even when nothing
// changed; re-running route/theme/string registration on an identical list
// churns the app for nothing, so compare content first.
let lastPatchesJson = ''
ui.$subscribe(() => {
  if (!ui.loaded) return
  const next = JSON.stringify(ui.patches)
  if (next === lastPatchesJson) return
  lastPatchesJson = next
  applyPatchesAndRematch()
}, { detached: true })

// A mount that throws leaves an empty #app with no visible reason: the error
// goes to the console and the window stays blank. That is the hardest failure
// to report from a help thread, so the exception is preserved on the document
// and re-thrown after the console has it.
try {
  app.mount('#app')
} catch (error) {
  ;(window as any).__0KAY_MOUNT_ERROR__ = String((error as any)?.stack || error)
  throw error
}

const splash = document.getElementById('splash')
if (splash) {
  splash.classList.add('splash--done')
  window.setTimeout(() => splash.remove(), 500)
}

void bootstrapSession()
const disposeMotion = installInteractionMotion()
if (import.meta.hot) import.meta.hot.dispose(disposeMotion)
