<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

// The desktop pet is an Electron window, not a route: the shell exposes a bridge
// only when the page runs inside it.
const desktopAvailable = computed(() => typeof window !== 'undefined' && !!(window as any).okayDesktop?.openCompanion)
function openPet() {
  const host = (window as any).okayDesktop
  if (!host?.openCompanion) return
  void host.openCompanion()
}
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useWizardStore } from './stores/wizard'
import { useLifeStore } from './stores/life'
import { useChatStore } from './stores/chat'
import { useUIPatchesStore } from './stores/uiPatches'
import SetupWizard from './components/SetupWizard.vue'
import GlobalAgentInbox from './components/GlobalAgentInbox.vue'
import ComputerUsePip from './components/ComputerUsePip.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import ContextMenu from './components/ContextMenu.vue'
import AppSelect from './components/AppSelect.vue'
import LifeApprovalDialog from './components/LifeApprovalDialog.vue'
import MinecraftConsentDialog from './components/MinecraftConsentDialog.vue'
import NavIcon from './components/NavIcon.vue'
import ToastHost from './components/ToastHost.vue'
import { setLanguage, getLanguage, LOCALES } from './i18n'
import { authRequired, submitLogin, cancelLogin, pinRequired, submitPin, cancelPin, verifyPin, pinConfigured, pinSetupRequired, setPin, pinGuard, pinUnlocked, pinPages, pinEnabled, pageRequiresPin, requirePagePin } from './auth'
import PinInput from './components/PinInput.vue'

const { t } = useI18n()
const wizard = useWizardStore()
const life = useLifeStore()
const chat = useChatStore()
const ui = useUIPatchesStore()
const route = useRoute()

const isPetRoute = computed(() => route.name === 'pet')

// The pet's transparent-page CSS is keyed on `html.pet-mode`. Toggling it from the
// router (not from the page's lifecycle) is what guarantees it is gone the moment
// you leave the pet: a missed unmount left the whole app with padding 0 and
// overflow hidden, which collapsed the settings page.
watch(isPetRoute, (on) => {
  document.documentElement.classList.toggle('pet-mode', on)
}, { immediate: true })

// Some embedded WebViews never dispatch transitionend (fetch/JS fine, CSS
// transitions visibly run). Vue's mode="out-in" waits for that event, so
// navigation would stall forever. Probe once: toggle a real transition and
// see whether the end event arrives; if not, hand Vue explicit durations so
// phases close on a timer. Real browsers keep the animation.
const routeTransitionDuration = ref<number | undefined>(undefined)
// setTimeout, not requestAnimationFrame: the affected WebView also never
// schedules rAF callbacks, and the probe must run there too.
if (typeof window !== 'undefined') {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;left:-99px;top:-99px;width:1px;height:1px;opacity:0.999;transition:opacity 30ms linear;pointer-events:none'
  document.body.appendChild(probe)
  let fired = false
  probe.addEventListener('transitionend', () => { fired = true }, { once: true })
  setTimeout(() => {
    probe.style.opacity = '1'
    setTimeout(() => {
      routeTransitionDuration.value = fired ? undefined : 0
      probe.remove()
    }, 120)
  }, 30)
}
const router = useRouter()
const lang = computed(() => getLanguage())

// Which build is this window talking to?
//
// A release says its tag. A local build says its commit, because "0.1.4" on a
// tree with uncommitted work is a claim that cannot be checked and is usually
// wrong. The label comes from Core rather than the bundle, so the number on
// screen always describes the process that is serving it.
const build = ref<{ version: string; number: string; source: string } | null>(null)
onMounted(() => {
  void fetch('/health', { signal: AbortSignal.timeout(4000) })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (!data?.version) return
      build.value = {
        version: String(data.version),
        number: String(data.version_number || ''),
        source: String(data.version_source || ''),
      }
    })
    .catch(() => { })
})
// The number is the label; the commit rides along after it on a local build.
// Showing only the commit answered "which build is this?" but never "which
// version?" — and the version is what a person quotes in a bug report.
const buildLabel = computed(() => {
  const b = build.value
  if (!b) return ''
  if (b.source === 'tag') return b.version
  return b.number || b.version
})
const buildCommit = computed(() => (build.value?.source === 'commit' ? build.value.version : ''))
const buildHint = computed(() => {
  if (!build.value) return ''
  if (build.value.source === 'tag') return t('status.releaseBuild')
  // The commit is what identifies a local build, and a narrow header drops it from
  // the badge; keep it in the tooltip so it is never only 7 characters of memory.
  if (build.value.source === 'commit') return `${t('status.localBuild')} ${build.value.version}`
  return ''
})

const pageTitle = computed(() => {
  const key = route.meta.titleKey as string | undefined
  if (key) return t(key)
  const p = ui.routerPatches.find((r) => r.path === route.path || r.name === route.name)
  if (p) {
    if (p.titleKey) {
      const s = t(p.titleKey)
      if (s && s !== p.titleKey) return s
    }
    return p.title || t('app.title')
  }
  return t('app.title')
})

function navLabel(item: { labelKey?: string; label?: string; id: string }) {
  if (item.labelKey) {
    const s = t(item.labelKey)
    if (s && s !== item.labelKey) return s
  }
  return item.label || item.id
}

/**
 * The glyph for one nav item.
 *
 * Two items in one rail drawing the same glyph are indistinguishable at a
 * glance, and the rail is the only place a page is identified — the label is
 * under the icon and often elided. Three entries ended up on the plugins glyph
 * because each declares its icon independently: two are built in, and a plugin
 * registers its own through a patch the host does not read at build time.
 *
 * So the rule is applied where the icons meet: the first item to claim a glyph
 * keeps it, and a later item that would repeat one falls back to its own id.
 * Adding `skills` and `marketplace` to `NavIcon` gives both a distinct shape to
 * fall back to; an id with no glyph gets the generic mark, which is still
 * distinguishable from the one it was colliding with.
 */
const navIcon = computed(() => {
  const taken = new Set<string>()
  const resolved = new Map<string, string>()
  for (const item of ui.navItems) {
    const preferred = item.icon || item.id
    const name = taken.has(preferred) ? item.id : preferred
    taken.add(name)
    resolved.set(item.id, name)
  }
  return (item: { id: string }) => resolved.get(item.id) || item.id
})

function navBadge(item: { badgeFrom?: string; badge?: number | string | null; id: string }): number | string | null {
  if (item.badgeFrom?.startsWith('life.')) {
    const key = item.badgeFrom.slice(5) as keyof typeof life
    const v = (life as any)[key]
    if (v !== undefined && v !== null && v !== '' && v !== 0) return v as number | string
  }
  if (item.badgeFrom?.startsWith('chat.')) {
    const key = item.badgeFrom.slice(5) as keyof typeof chat
    const v = (chat as any)[key]
    if (v !== undefined && v !== null && v !== '' && v !== 0) return v as number | string
  }
  if (item.badge != null && item.badge !== '') return item.badge
  return null
}

function onNav(item: { to?: string; href?: string; external?: boolean }) {
  if (item.href || item.external) {
    if (item.href) window.open(item.href, '_blank', 'noopener')
    return
  }
  if (item.to) router.push(item.to)
}

function isActive(item: { id: string; to?: string }) {
  if (item.to) {
    if (item.to === '/') return route.path === '/' || route.name === 'chat'
    return route.path === item.to || route.name === item.id
  }
  return route.name === item.id
}

watch(
  () => [
    route.path,
    pinConfigured.value,
    pinEnabled.value,
    pinPages.value.join('\u0000'),
    pinUnlocked.value,
  ],
  () => {
    if (pinUnlocked.value || pinRequired.value) return
    if (!wizard.isCompleted || pinSetupRequired.value || authRequired.value) return
    if (pageRequiresPin(route.path)) requirePagePin()
  },
  { immediate: true },
)

onMounted(() => {
  wizard.loadFromStorage()
  ui.startPolling(15000)
  if (wizard.isCompleted) {
    if (!life.isConnected) life.connect()
    if (!chat.isConnected) chat.connect()
  }
})

onUnmounted(() => {
  ui.stopPolling()
  life.disconnect()
})

function changeLang(code: string) {
  setLanguage(code)
}

function onWizardComplete() {
  wizard.loadFromStorage()
  if (!life.isConnected) life.connect()
  if (!chat.isConnected) chat.connect()
  router.replace('/')
}

const authToken = ref('')
const authBusy = ref(false)
const authError = ref('')
const authInvalid = ref(false)
const useTokenInput = ref(false)

function resetAuth() {
  authError.value = ''
  authInvalid.value = false
  authToken.value = ''
  useTokenInput.value = false
}

function toggleAuthMode() {
  useTokenInput.value = !useTokenInput.value
  authToken.value = ''
  authError.value = ''
  authInvalid.value = false
}

async function onAuthSubmit() {
  if (authBusy.value) return
  const credential = authToken.value.trim()
  if (!credential) { authError.value = t('auth.failed'); authInvalid.value = true; return }
  authBusy.value = true
  authError.value = ''
  authInvalid.value = false
  try {
    await submitLogin(credential)
    authToken.value = ''
    if (wizard.isCompleted) {
      if (!life.isConnected) life.connect()
      if (!chat.isConnected) chat.connect()
    }
  } catch (e: any) {
    authError.value = e?.message || t('auth.failed')
    authInvalid.value = true
    authToken.value = ''
  } finally {
    authBusy.value = false
  }
}

const pinGate = computed(() => pinConfigured.value && pinEnabled.value)

function onAuthCancel() {
  if (pinGate.value) return
  resetAuth()
  cancelLogin()
}

const pinInput = ref('')
const pinError = ref('')
const pinInvalid = ref(false)

async function onPinSubmit() {
  const pin = pinInput.value.trim()
  if (pin.length !== 6) return
  pinError.value = ''
  pinInvalid.value = false
  const ok = await verifyPin(pin)
  if (!ok) {
    pinError.value = t('auth.pinWrong')
    pinInvalid.value = true
    pinInput.value = ''
    setTimeout(() => { pinInvalid.value = false }, 400)
    return
  }
  submitPin(pin)
  pinInput.value = ''
}

function onPinCancel() {
  pinError.value = ''
  pinInvalid.value = false
  pinInput.value = ''
  cancelPin()
}

const setupPin = ref('')
const setupConfirm = ref('')
const setupError = ref('')
const setupBusy = ref(false)
const setupInvalid = ref(false)

async function onSetupSubmit() {
  if (setupBusy.value) return
  const pin = setupPin.value
  if (pin.length !== 6 || setupConfirm.value.length !== 6) return
  if (pin !== setupConfirm.value) {
    setupError.value = t('wizard.pinMismatch')
    setupInvalid.value = true
    setupConfirm.value = ''
    setTimeout(() => { setupInvalid.value = false }, 400)
    return
  }
  setupBusy.value = true
  setupError.value = ''
  try {
    await setPin(pin)
    setupPin.value = ''
    setupConfirm.value = ''
  } catch (e: any) {
    setupError.value = e?.message || t('auth.failed')
    setupInvalid.value = true
  } finally {
    setupBusy.value = false
  }
}
</script>

<template>
  <ToastHost />
  <!-- Global, mounted once at the root: it installs the window-level listener that
       replaces Chromium's menu, so it has to exist on every route — the wizard and
       every page, including ones a plugin adds later.
       Not on the pet route: that window already has its own right-click menu
       (hide / click-through / close, built in the desktop shell), and this
       listener is capture-phase, so both would open at once. -->
  <ContextMenu v-if="!isPetRoute" />
  <Teleport to="body">
        <Transition name="auth">
    <div
      v-if="pinSetupRequired && !authRequired"
      class="auth-scrim"
      role="dialog"
      aria-modal="true"
      :aria-label="t('auth.setupTitle')"
    >
      <form class="auth-dialog" @submit.prevent="onSetupSubmit">
        <span class="auth-mark" role="img" aria-label="0kay"></span>
        <h2>{{ t('auth.setupTitle') }}</h2>
        <p class="auth-hint">{{ t('auth.setupHint') }}</p>
        <label class="auth-label">{{ t('auth.pinNew') }}</label>
        <PinInput v-model="setupPin" :invalid="setupInvalid" autofocus />
        <label class="auth-label">{{ t('auth.pinConfirm') }}</label>
        <PinInput v-model="setupConfirm" :invalid="setupInvalid" error-id="setup-pin-error" @complete="onSetupSubmit" />
        <p v-if="setupError" id="setup-pin-error" role="alert" class="auth-error">{{ setupError }}</p>
        <footer class="auth-actions">
          <button type="submit" class="auth-primary" :disabled="setupBusy">{{ t('auth.savePin') }}</button>
        </footer>
      </form>
    </div>
    </Transition>

    <Transition name="auth">
    <div
      v-if="authRequired"
      class="auth-scrim"
      role="dialog"
      aria-modal="true"
      :aria-label="t('auth.title')"
    >
      <form class="auth-dialog" @submit.prevent="onAuthSubmit">
        <span class="auth-mark" role="img" aria-label="0kay"></span>
        <h2>{{ t('auth.title') }}</h2>
        <p class="auth-hint">{{ t('auth.hint') }}</p>
        <PinInput
          v-if="pinConfigured && !useTokenInput"
          v-model="authToken"
          :invalid="authInvalid"
          error-id="auth-pin-error"
          autofocus
          @complete="onAuthSubmit"
        />
        <input
          v-else
          v-model="authToken"
          type="password"
          class="auth-input"
          :placeholder="t('auth.token')"
          autocomplete="current-password"
        />
        <p v-if="authError" id="auth-pin-error" role="alert" class="auth-error">{{ authError }}</p>
        <footer class="auth-actions">
          <button type="button" class="auth-secondary" @click="pinConfigured && toggleAuthMode()">
            {{ pinConfigured && !useTokenInput ? t('auth.useToken') : t('auth.usePin') }}
          </button>
          <button v-if="!pinGate" type="button" class="auth-secondary" @click="onAuthCancel">{{ t('auth.cancel') }}</button>
          <button v-if="!pinConfigured || useTokenInput" type="submit" class="auth-primary" :disabled="authBusy">{{ t('auth.submit') }}</button>
        </footer>
      </form>
    </div>
    </Transition>

    <Transition name="auth">
    <div
      v-if="pinRequired"
      class="auth-scrim"
      role="dialog"
      aria-modal="true"
      :aria-label="t('auth.pinTitle')"
    >
      <form class="auth-dialog" @submit.prevent="onPinSubmit">
        <span class="auth-mark" role="img" aria-label="0kay"></span>
        <h2>{{ t('auth.pinTitle') }}</h2>
        <p class="auth-hint">{{ t('auth.pinHint') }}</p>
        <PinInput v-model="pinInput" :invalid="pinInvalid" error-id="pin-error" autofocus @complete="onPinSubmit" />
        <p v-if="pinError" id="pin-error" role="alert" class="auth-error">{{ pinError }}</p>
        <p v-if="pinGuard" class="auth-hint">{{ t('auth.pinGuardHint') }}</p>
        <footer class="auth-actions">
          <button v-if="!pinGuard" type="button" class="auth-secondary" @click="onPinCancel">{{ t('auth.cancel') }}</button>
        </footer>
      </form>
    </div>
    </Transition>
  </Teleport>

  <Transition name="shell" mode="out-in">
    <!-- The desktop pet renders on its own: no shell, no header, no nav, and no
         page background, so the Electron window can be transparent. -->
    <RouterView v-if="isPetRoute" key="pet" />

    <SetupWizard
      v-else-if="!wizard.isCompleted"
      key="wizard"
      @complete="onWizardComplete"
    />

    <div v-else key="shell" class="app-shell">
    <GlobalAgentInbox />
    <ComputerUsePip />
    <ConfirmDialog />
    <LifeApprovalDialog />
<MinecraftConsentDialog />
    <header class="app-header">
      <div class="brand">
        <span class="brand-mark" role="img" aria-label="0kay"></span>
        <span class="page-title">{{ pageTitle }}</span>
        <span v-if="buildLabel" class="build-badge" :class="build?.source" :title="buildHint">
          {{ buildLabel }}<span v-if="buildCommit" class="build-commit">{{ buildCommit }}</span>
        </span>
      </div>

      <div class="header-actions">
        <span
          class="conn-dot"
          :class="{ on: life.isConnected }"
          role="img"
          :aria-label="life.isConnected ? t('status.connected') : t('status.disconnected')"
          :title="life.isConnected ? t('status.connected') : t('status.disconnected')"
        ></span>
        <AppSelect
          class="lang-select"
          :model-value="lang"
          :options="LOCALES.map(option => ({ value: option.code, label: option.label }))"
          :aria-label="t('app.switchLang')"
          @update:model-value="changeLang"
        />
        <button
          v-if="desktopAvailable"
          class="icon-btn"
          :title="t('app.openPet')"
          :aria-label="t('app.openPet')"
          @click="openPet"
        >
          <!-- Desktop only: the pet is a frameless Electron window, so a browser
               tab has nothing to put her in. -->
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3.5" y="4.5" width="17" height="12" rx="2.5" stroke="currentColor" stroke-width="1.7"/>
            <path d="M9 20h6M12 16.5V20" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
          </svg>
        </button>
        <button
          class="icon-btn settings-btn"
          :class="{ active: route.name === 'settings' }"
          :title="t('nav.settings')"
          :aria-label="t('nav.settings')"
          @click="router.push('/settings')"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="2"/>
            <path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
    </header>

    <div class="app-body">
            <nav class="nav-rail" aria-label="main">
        <component
          :is="item.to && !item.external && !item.href ? 'router-link' : 'button'"
          v-for="item in ui.navItems"
          :key="item.id"
          :to="item.to && !item.external && !item.href ? item.to : undefined"
          :class="['nav-item', { active: isActive(item) }]"
          :title="navLabel(item)"
          :aria-current="isActive(item) ? 'page' : undefined"
          @click="!(item.to && !item.external && !item.href) && onNav(item)"
        >
          <span class="nav-icon">
            <NavIcon :name="navIcon(item)" />
          </span>
          <span class="nav-label">{{ navLabel(item) }}</span>
          <span v-if="navBadge(item) != null" class="badge">{{ navBadge(item) }}</span>
        </component>
      </nav>

      <main class="app-main">
        <RouterView v-slot="{ Component }">
          <Transition name="route" mode="out-in" :duration="routeTransitionDuration">
            <div :key="route.path" class="route-view"><component :is="Component" /></div>
          </Transition>
        </RouterView>
      </main>
    </div>
  </div>
  </Transition>
</template>

<style scoped>

.app-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.app-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  z-index: 10;
  
  user-select: none;
}

.brand {
  display: flex;
  min-width: 0;
  user-select: none;
}

.page-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.header-actions {
  display: flex;
  align-items: center;
}

.conn-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--md-shape-full);
  background: var(--md-outline);
  margin-right: 4px;
  transition: background-color var(--duration-medium, 220ms) var(--ease-out, ease-out),
    box-shadow var(--duration-medium, 220ms) var(--ease-out, ease-out);
}
.conn-dot.on {
  background: var(--md-success);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--md-success) 20%, transparent);
}

.icon-btn {
  padding: 0 12px;
  border: none;
  color: var(--md-on-surface-variant);
  font-weight: var(--md-type-weight-medium);
  font-size: var(--font-size-base);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background var(--transition-fast);
}
.icon-btn:hover {
  background: color-mix(in srgb, var(--md-on-surface) 8%, transparent);
}

.lang-select {
  width: 148px;
  flex-shrink: 0;
}
#app .lang-select :deep(.app-select-trigger) {
  min-height: 48px;
  border-radius: var(--md-shape-large-increased);
  background-color: var(--md-surface-container-lowest);
  padding: 0 10px 0 14px;
  font-size: var(--font-size-base);
  font-weight: var(--md-type-weight-medium);
}
#app .lang-select :deep(.app-select-chevron) {
  width: 22px;
  height: 22px;
}

.app-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.nav-rail {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  
  user-select: none;
}

.nav-item {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  color: var(--md-on-surface-variant);
  text-decoration: none;
  font-weight: var(--md-type-weight-medium);
  background: transparent;
  border: none;
  cursor: pointer;
  font-family: inherit;
}

.nav-item:hover {
  background: color-mix(in srgb, var(--md-on-surface) 6%, transparent);
}

.nav-icon {
  display: flex;
  position: relative;
  z-index: 1;
}

.badge {
  position: absolute;
  top: 6px;
  right: 14px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--radius-full);
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-size: 11px;
  font-weight: var(--md-type-weight-bold);
  display: flex;
  align-items: center;
  justify-content: center;
}

.app-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

@media (max-width: 720px) {
  /* Two sources style the phone shell. theme.css owns the id-prefixed version of these rules
     (`#app .app-body`, `#app .nav-rail`, `#app .nav-item`), which outranks a bare class, so
     anything declared in both places is decided there and is not this block's to set.
     `overflow-x: auto` was declared here and lost to theme.css's `overflow: hidden`: the rail
     does not scroll sideways on a phone, and the note that said it did was wrong. What is left
     here is what theme.css does not already say. */
  .app-body {
    flex-direction: column-reverse;
  }
  .nav-rail {
    flex-direction: row;
    justify-content: space-around;
  }
  .nav-item {
    flex: 1;
  }
  .badge { right: calc(50% - 24px); }
  .page-title { display: none; }
}

.auth-scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-auth, 7000);
  display: grid;
  place-items: center;
  padding: 20px;
  background: color-mix(in srgb, var(--md-scrim, #000) 45%, transparent);
  backdrop-filter: blur(6px);
}

.auth-enter-active { transition: opacity var(--duration-medium, 220ms) var(--ease-out, ease-out); }
.auth-leave-active { transition: opacity var(--duration-short, 140ms) var(--ease-emphasized-accel, ease-in); }
.auth-enter-from,
.auth-leave-to { opacity: 0; }
.auth-enter-active .auth-dialog { animation: dialog-arrive var(--duration-long, 360ms) var(--ease-spring, ease-out) both; }

.shell-enter-active { transition: opacity var(--duration-medium, 220ms) var(--ease-out, ease-out); }
.shell-leave-active { transition: opacity var(--duration-short, 140ms) var(--ease-emphasized-accel, ease-in), transform var(--duration-short, 140ms) var(--ease-emphasized-accel, ease-in); }
.shell-enter-from { opacity: 0; }
.shell-leave-to { opacity: 0; transform: scale(0.985); }

.auth-dialog {
  width: min(420px, 100%);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 28px;
  border-radius: var(--md-shape-xl);
  background: var(--md-surface);
  color: var(--md-on-surface);
  box-shadow: var(--shadow-4, 0 22px 60px #30205724);
}

.auth-mark {
  
  display: inline-block;
  width: 28px;
  height: 28px;
  background-color: var(--md-on-surface);
  -webkit-mask: url('/okay-logo-mono.svg') no-repeat center / contain;
  mask: url('/okay-logo-mono.svg') no-repeat center / contain;
}

.auth-dialog h2 {
  margin: 0;
  font-size: 22px;
}

.auth-hint {
  margin: 0;
  font-size: var(--font-size-base);
  color: var(--md-on-surface-variant);
}

.auth-label {
  font-size: 12px;
  font-weight: var(--md-type-weight-medium);
  color: var(--md-on-surface-variant);
}

.auth-dialog :deep(.pin-boxes) { margin-inline: -6px; }

.auth-input {
  width: 100%;
  padding: 12px 14px;
  border-radius: var(--md-shape-large);
  border: 1px solid var(--md-outline-variant);
  background: var(--md-surface-container-low);
  color: inherit;
  font: inherit;
}

.auth-input:focus {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.auth-error {
  margin: 0;
  font-size: var(--font-size-base);
  color: var(--md-error, #b3261e);
}

.auth-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

.auth-actions button {
  min-height: 48px;
  padding: 0 20px;
  border: 0;
  border-radius: var(--radius-full);
  font: inherit;
  font-weight: var(--md-type-weight-medium);
  cursor: pointer;
}

.auth-secondary {
  background: transparent;
  color: var(--md-on-surface-variant);
}

.auth-primary {
  background: var(--md-primary);
  color: var(--md-on-primary);
}

.auth-primary:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
