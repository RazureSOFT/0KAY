<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { apiGet, apiPost, ApiError } from '../api'
import { installTapTrigger, startWobble, WobbleTune, WOBBLE_TRACK, type Wobble } from '../wobble'

const { t } = useI18n()
/**
 * What this build is.
 *
 * Empty until /health answers, so the page never shows a version it has not
 * verified. A hard-coded default here is worse than a blank: it looks like a
 * fact, it goes stale the first time the version changes, and it hides the one
 * thing the field exists to tell you.
 */
const currentVersion = ref('')
/** "tag" for a release, "commit" for a build from a working tree. */
const versionSource = ref('')

/**
 * The About page icon is a hidden switch.
 *
 * Ten taps in quick succession starts the wobble and its tune. Nothing on screen
 * says so: a secret that announces itself is a feature, and the point is that
 * someone finds it. Escape, or pressing it again, stops it.
 */
const iconRef = ref<HTMLImageElement | null>(null)
const tune = new WobbleTune(WOBBLE_TRACK)
let wobble: Wobble | null = null
let disposeTaps: (() => void) | null = null

function toggleWobble(): void {
  if (wobble?.running) {
    wobble.stop()
    wobble = null
    tune.stop()
    return
  }
  wobble = startWobble(document)
  tune.start()
}

onMounted(() => {
  if (iconRef.value) disposeTaps = installTapTrigger(iconRef.value, toggleWobble)
})
onUnmounted(() => {
  disposeTaps?.()
  wobble?.stop()
  tune.stop()
})

type Contributor = { login: string; avatar_url?: string; html_url?: string; contributions?: number }
const contributors = ref<Contributor[]>([])
const contributorsError = ref('')

const PLATFORM_REPO = 'https://github.com/RazureSOFT/0KAY'
const TEAM_URL = 'https://github.com/RazureSOFT'
const DEVELOPER = { login: 'razureink', url: 'https://github.com/razureink', avatar: 'https://github.com/razureink.png' }
const avatarOf = (login: string, size = 96) => `https://github.com/${login}.png?size=${size}`

const aboutLoading = ref(false)
type PlatformCheck = {
  /** The release this build belongs to. What the feed can be compared against. */
  current: string
  /** What is actually running: a tag for a release, a commit for a working tree. */
  build?: string
  build_source?: string
  latest?: string
  has_update: boolean
  url?: string
  name?: string
  notes?: string
  published_at?: string
  source_available?: boolean
}
const updateResult = ref<PlatformCheck | null>(null)
const updateError = ref('')

type ApplyState = {
  plugin: string
  package: string
  version?: string
  mode?: 'pm' | 'source' | string
  status: 'idle' | 'running' | 'done' | 'failed'
  started?: string
  error?: string
  log?: string
}
const applyState = ref<ApplyState | null>(null)
const applyError = ref('')
let pollTimer: ReturnType<typeof setInterval> | null = null

function isUpdating(plugin: string) {
  return applyState.value?.status === 'running' && applyState.value.plugin === plugin
}

async function applyUpdate(plugin: string, version?: string) {
  if (applyState.value?.status === 'running') return
  applyError.value = ''
  try {
    applyState.value = await apiPost<ApplyState>('/api/plugins/pm/update', { plugin, version: version || '' })
    startPolling()
  } catch (error: unknown) {
    applyError.value = error instanceof Error ? error.message : String(error)
  }
}

async function refreshApply() {
  try {
    applyState.value = await apiGet<ApplyState>('/api/plugins/pm/status')
  } catch {
    return
  }
  if (applyState.value && applyState.value.status !== 'running') {
    stopPolling()
    void checkUpdates()
  }
}

function startPolling() {
  if (pollTimer) return
  pollTimer = setInterval(refreshApply, 2000)
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
}

const applyLabel = computed(() => {
  switch (applyState.value?.status) {
    case 'running': return t('settings.about.updating')
    case 'done': return t('settings.about.updated')
    case 'failed': return t('settings.about.updateFailed')
    default: return ''
  }
})

/**
 * The build, written the way its source deserves.
 *
 * A tag keeps the `v` it was published with; a commit is shown bare, because
 * "v ee4b527" would read as a version number and it is not one. Falls back to
 * the release when /health has not answered yet.
 */
const runningBuild = computed(() => {
  if (versionSource.value === 'tag') {
    const tag = currentVersion.value
    return tag.startsWith('v') ? tag : `v${tag}`
  }
  return currentVersion.value || (updateResult.value?.current ? `v${updateResult.value.current}` : '')
})

const statusKind = computed<'ok' | 'warn' | 'none'>(() => {
  if (!updateResult.value) return 'none'
  if (updateResult.value.has_update) return 'warn'
  return updateResult.value.latest ? 'ok' : 'none'
})

async function checkUpdates() {
  aboutLoading.value = true
  updateError.value = ''
  try {
    const result = await apiGet<PlatformCheck>('/api/plugins/pm/check')
    // Deliberately does NOT touch currentVersion. This endpoint reports the
    // release a bundle was cut from ("0.1.4"); the page's job is to say which
    // build is running, which for a working tree is a commit. Letting this
    // overwrite it is how the About page came to claim "v0.1.4" on a tree that
    // had not been 0.1.4 for two releases.
    updateResult.value = result
    // Only a fallback: /health is authoritative. This covers the case where
    // health was slow and the page would otherwise stay blank.
    if (!currentVersion.value && result?.build) {
      currentVersion.value = String(result.build)
      versionSource.value = String(result.build_source || '')
    }
  } catch (error: unknown) {
    updateError.value = error instanceof ApiError && error.status === 404
      ? t('settings.about.unsupported')
      : error instanceof Error ? error.message : String(error)
  } finally {
    aboutLoading.value = false
  }
}

async function fetchContributors() {
  try {
    const headers = { Accept: 'application/vnd.github+json' }
    const [listRes, commitsRes] = await Promise.all([
      fetch('https://api.github.com/repos/RazureSOFT/0KAY/contributors?per_page=100', { headers }),
      fetch('https://api.github.com/repos/RazureSOFT/0KAY/commits?sha=main&per_page=100', { headers }),
    ])
    if (!listRes.ok) throw new Error(`HTTP ${listRes.status}`)
    const byLogin = new Map<string, Contributor>()
    const listed = await listRes.json()
    for (const c of Array.isArray(listed) ? listed : []) {
      if (c?.login) byLogin.set(c.login, c)
    }
    if (commitsRes.ok) {
      const commits = await commitsRes.json()
      for (const item of Array.isArray(commits) ? commits : []) {
        const author = item?.author
        if (!author?.login || author.login.endsWith('[bot]')) continue
        if (byLogin.has(author.login)) continue
        byLogin.set(author.login, {
          login: author.login,
          avatar_url: author.avatar_url,
          html_url: author.html_url,
          contributions: 0,
        })
      }
    }
    contributors.value = [...byLogin.values()].sort(
      (a, b) => (b.contributions || 0) - (a.contributions || 0) || a.login.localeCompare(b.login),
    )
  } catch (error: unknown) {
    contributorsError.value = error instanceof Error ? error.message : String(error)
    contributors.value = []
  }
}

/**
 * Ask Core what it is running.
 *
 * The version belongs to the process serving the page, not to the bundle: a
 * release reports its tag, a local build reports its commit, and either can
 * change without the frontend being rebuilt. The About page is where someone
 * looks to report a bug, so it has to say which build they are on.
 */
async function loadBuildIdentity(): Promise<void> {
  try {
    const health = await apiGet<{ version?: string; version_source?: string }>('/health')
    if (health?.version) currentVersion.value = String(health.version)
    if (health?.version_source) versionSource.value = String(health.version_source)
  } catch {
    // An unreachable Core leaves the field empty; checkUpdates may still fill it.
  }
}

onMounted(() => {
  void loadBuildIdentity()
  void checkUpdates()
  void fetchContributors()
  void apiGet<ApplyState>('/api/plugins/pm/status')
    .then((state: ApplyState | null) => {
      applyState.value = state
      if (state?.status === 'running') startPolling()
    })
    .catch(() => { })
})

onUnmounted(stopPolling)
</script>

<template>
  <div class="content-card about">
        <header class="identity">
      <img ref="iconRef" class="app-icon secret-mark" src="/okay-logo.svg" alt="" aria-hidden="true" />
      <div class="app-id">
        <h2>
          0KAY
          <span v-if="currentVersion" class="ver-badge" :title="versionSource === 'tag' ? t('status.releaseBuild') : t('status.localBuild')">
            <template v-if="versionSource === 'tag'">v{{ currentVersion }}</template>
            <template v-else>{{ currentVersion }}</template>
          </span>
        </h2>
        <p class="app-desc">{{ t('settings.about.description') }}</p>
      </div>
      <div class="identity-actions">
        <a class="btn btn-tonal sm" :href="PLATFORM_REPO" target="_blank" rel="noopener noreferrer">{{ t('settings.about.repository') }} ↗</a>
        <a class="btn btn-tonal sm" :href="`${PLATFORM_REPO}/releases`" target="_blank" rel="noopener noreferrer">Releases ↗</a>
      </div>
    </header>

        <section class="section">
      <div class="section-head">
        <h3 class="section-title">0KAY</h3>
        <button class="btn btn-tonal sm" :disabled="aboutLoading" @click="checkUpdates">
          {{ t(aboutLoading ? 'settings.about.checking' : 'settings.about.check') }}
        </button>
      </div>
      <p v-if="updateError" class="alert" role="alert">{{ updateError }}</p>
      <div v-else class="us-hero" :class="statusKind">
        <div class="us-hero-icon" aria-hidden="true">
          <svg v-if="statusKind === 'ok'" width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4 10-11" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <svg v-else-if="statusKind === 'warn'" width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M12 4v11M12 19.5v.5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
          <svg v-else width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M6 12h12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
        </div>
        <div class="us-hero-text">
          <b>{{ t(statusKind === 'warn' ? 'settings.about.available' : (statusKind === 'ok' ? 'settings.about.latest' : 'settings.about.noRelease')) }}</b>
          <span v-if="updateResult?.latest">
            {{ runningBuild }} → <em>v{{ updateResult.latest }}</em>
          </span>
          <span v-else>0KAY {{ runningBuild }}</span>
        </div>
        <div class="us-hero-actions">
          <button v-if="updateResult?.has_update" class="btn btn-primary sm" :disabled="isUpdating('core')" @click="applyUpdate('core', updateResult.latest)">
            {{ isUpdating('core') ? t('settings.about.updating') : t('settings.about.updateNow') }}
          </button>
          <button v-if="updateResult?.source_available !== false" class="btn btn-tonal sm" :disabled="isUpdating('core')" :title="t('settings.about.betaHint')" @click="applyUpdate('core')">
            {{ isUpdating('core') ? t('settings.about.updating') : t('settings.about.beta') }}
          </button>
          <a v-if="updateResult?.url" class="btn btn-ghost sm" :href="updateResult.url" target="_blank" rel="noopener noreferrer">Release ↗</a>
        </div>
      </div>

      <div v-if="updateResult?.notes" class="us-notes">
        <p class="us-notes-title">{{ t('settings.about.whatsNew') }}</p>
        <pre class="us-notes-body">{{ updateResult.notes }}</pre>
      </div>

      <p v-if="applyError" class="alert" role="alert">{{ applyError }}</p>
      <div v-if="applyState && applyState.status !== 'idle'" class="us-apply-banner" :class="applyState.status">
        <div class="us-apply-head">
          <span class="us-spinner" aria-hidden="true"></span>
          <b>{{ applyState.package }}<span v-if="applyState.version">@{{ applyState.version }}</span><span v-else> · main</span></b>
          <span v-if="applyState.mode === 'source'" class="us-chip-tag">{{ t('settings.about.sourceMode') }}</span>
          <span class="us-apply-label">{{ applyLabel }}</span>
        </div>
        <p v-if="applyState.error" class="us-apply-error">{{ applyState.error }}</p>
        <pre v-if="applyState.log" class="us-apply-log">{{ applyState.log }}</pre>
      </div>
    </section>

        <section class="section">
      <h3 class="section-title">{{ t('settings.about.developerTitle') }} &amp; {{ t('settings.about.teamTitle') }}</h3>
      <div class="credits">
        <a class="person" :href="DEVELOPER.url" target="_blank" rel="noopener noreferrer">
          <img :src="DEVELOPER.avatar" :alt="DEVELOPER.login" loading="lazy" />
          <div class="person-info">
            <span class="name">{{ DEVELOPER.login }}</span>
            <span class="role">{{ t('settings.about.developerTitle') }}</span>
          </div>
          <span class="go">↗</span>
        </a>
        <a class="person" :href="TEAM_URL" target="_blank" rel="noopener noreferrer">
          <img :src="avatarOf('RazureSOFT')" alt="RazureSOFT" loading="lazy" />
          <div class="person-info">
            <span class="name">RazureSOFT</span>
            <span class="role">{{ t('settings.about.teamTitle') }}</span>
          </div>
          <span class="go">↗</span>
        </a>
      </div>

      <div class="section-head contributors-head">
        <h3 class="section-title">{{ t('settings.about.contributorsTitle') }}</h3>
        <span class="muted">{{ t('settings.about.contributorsFrom') }}</span>
      </div>
      <div v-if="contributors.length" class="contribs">
        <a
          v-for="person in contributors"
          :key="person.login"
          class="contrib"
          :href="person.html_url || `https://github.com/${person.login}`"
          target="_blank"
          rel="noopener noreferrer"
        >
          <img :src="person.avatar_url || avatarOf(person.login, 64)" :alt="person.login" loading="lazy" />
          <span class="login">{{ person.login }}</span>
          <span v-if="person.contributions" class="count">{{ person.contributions }}</span>
        </a>
      </div>
      <p v-else class="muted">
        <a class="repo-link" :href="DEVELOPER.url" target="_blank" rel="noopener noreferrer">razureink ↗</a>
      </p>
    </section>

    <footer class="foot">
      <span class="status-chip">MIT</span>
      <span>© 2026 RazureSOFT</span>
      <a class="repo-link" :href="`${PLATFORM_REPO}/blob/main/LICENSE`" target="_blank" rel="noopener noreferrer">LICENSE ↗</a>
    </footer>
  </div>
</template>

<style scoped>
.about { display: flex; flex-direction: column; gap: 26px; }

.identity { display: flex; align-items: center; gap: 16px; }
.app-icon {
  flex: none;
  width: 56px;
  height: 56px;
  /* The icon is a tap target for the hidden effect, so its own position is the
     anchor for the count hint. It does not look clickable on purpose. */
  position: relative;
  cursor: default;
  
  filter: drop-shadow(0 6px 16px color-mix(in srgb, var(--md-primary) 25%, transparent));
}
.app-id { flex: 1; min-width: 0; }
.app-id h2 { margin: 0; display: flex; align-items: center; gap: 10px; font-size: 22px; font-weight: var(--md-type-weight-bold); letter-spacing: -0.3px; }
.ver-badge { font-size: 12px; font-weight: var(--md-type-weight-medium); padding: 3px 10px; border-radius: var(--md-shape-full); background: var(--md-secondary-container); color: var(--md-on-secondary-container); }
.app-desc { margin: 4px 0 0; font-size: 14px; color: var(--md-on-surface-variant); }
.identity-actions { display: flex; gap: 8px; flex-wrap: wrap; }

.section { display: flex; flex-direction: column; gap: 14px; }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.section-title { display: flex; align-items: center; gap: 8px; margin: 0; font-size: var(--font-size-md); font-weight: var(--md-type-weight-medium); color: var(--md-on-surface); }
.section-title::before { content: ''; width: 4px; height: 16px; border-radius: var(--md-shape-xs); background: var(--md-primary); }

.credits { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.person {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px;
  border-radius: var(--md-shape-large-increased);
  background: var(--md-surface-container-low);
  border: 1px solid var(--md-outline-variant);
  text-decoration: none;
  color: inherit;
  transition: border-color 180ms, background-color 180ms, transform 200ms;
}
.person:hover { border-color: var(--md-primary); background: var(--md-surface-container); transform: translateY(-1px); }
.person img { width: 54px; height: 54px; border-radius: var(--md-shape-full); flex: none; box-shadow: 0 0 0 3px var(--md-surface-container-low), 0 0 0 4px var(--md-outline-variant); }
.person-info { display: flex; flex-direction: column; min-width: 0; }
.person-info .name { font-size: 16px; font-weight: var(--md-type-weight-medium); }
.person-info .role { font-size: var(--font-size-base); color: var(--md-on-surface-variant); }
.person .go { margin-left: auto; color: var(--md-primary); font-weight: var(--md-type-weight-bold); }

.contributors-head { margin-top: 6px; }
.contribs { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 10px; }
.contrib {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 14px 8px;
  border-radius: var(--md-shape-large);
  background: var(--md-surface-container-low);
  border: 1px solid var(--md-outline-variant);
  text-decoration: none;
  color: inherit;
  transition: border-color 180ms, background-color 180ms, transform 200ms;
}
.contrib:hover { border-color: var(--md-primary); background: var(--md-surface-container); transform: translateY(-1px); }
.contrib img { width: 46px; height: 46px; border-radius: var(--md-shape-full); }
.contrib .login { font-size: 12px; font-weight: var(--md-type-weight-medium); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.contrib .count { font-size: 12px; color: var(--md-on-surface-variant); }

.foot { display: flex; align-items: center; gap: 12px; padding-top: 18px; border-top: 1px solid var(--md-outline-variant); font-size: var(--font-size-base); color: var(--md-on-surface-variant); }
.foot .repo-link { margin-left: auto; }

.status-chip { height: 26px; padding: 0 10px; border-radius: var(--md-shape-full); display: inline-flex; align-items: center; font-size: 12px; font-weight: var(--md-type-weight-medium); background: var(--md-surface-container-highest); color: var(--md-on-surface-variant); }
.repo-link { color: var(--md-primary); text-decoration: none; font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); white-space: nowrap; }
.repo-link:hover { text-decoration: underline; }
.muted { color: var(--md-on-surface-variant); font-size: 12px; }

.us-hero {
  display: flex; align-items: center; gap: 14px;
  padding: 16px 18px;
  border-radius: var(--md-shape-large);
  border: 1px solid var(--md-outline-variant);
  background: var(--md-surface-container-low);
}
.us-hero.ok { background: var(--md-success-container); color: var(--md-on-success-container); border-color: transparent; }
.us-hero.warn { background: var(--md-warning-container); color: var(--md-on-warning-container); border-color: transparent; }
.us-hero.none { background: var(--md-surface-container-low); }
.us-hero-icon {
  flex: none; width: 46px; height: 46px; border-radius: var(--md-shape-large);
  display: grid; place-items: center;
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.us-hero-text { flex: 1; min-width: 0; }
.us-hero-text b { display: block; font-size: var(--font-size-base); font-weight: var(--md-type-weight-bold); }
.us-hero-text span { font-size: var(--font-size-base); opacity: 0.85; }
.us-hero-text em { font-style: normal; font-weight: var(--md-type-weight-bold); }
.us-hero-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.us-hero .btn.btn-primary { background: var(--md-primary); color: var(--md-on-primary); }

.us-notes {
  display: flex; flex-direction: column; gap: 8px;
  padding: 14px 16px;
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--md-shape-large);
  background: var(--md-surface-container-lowest);
}
.us-notes-title { margin: 0; font-size: var(--font-size-base); font-weight: var(--md-type-weight-bold); color: var(--md-on-surface); }
.us-notes-body {
  margin: 0; max-height: 320px; overflow: auto;
  font: 12.5px/1.6 ui-monospace, monospace; white-space: pre-wrap;
  color: var(--md-on-surface-variant);
}

.us-apply-banner {
  display: flex; flex-direction: column; gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--md-shape-large);
  background: var(--md-surface-container);
}
.us-apply-banner.done { background: var(--md-success-container); color: var(--md-on-success-container); border-color: transparent; }
.us-apply-banner.failed { background: var(--md-error-container); color: var(--md-on-error-container); border-color: transparent; }
.us-apply-head { display: flex; align-items: center; gap: 10px; font-size: 14px; }
.us-apply-head b { font-weight: var(--md-type-weight-bold); }
.us-apply-label { margin-left: auto; font-size: var(--font-size-base); opacity: 0.85; }
.us-chip-tag {
  height: 22px; padding: 0 9px; border-radius: var(--md-shape-full);
  display: inline-flex; align-items: center;
  font-size: 12px; font-weight: var(--md-type-weight-bold);
  background: var(--md-secondary-container); color: var(--md-on-secondary-container);
}
.us-spinner {
  flex: none; width: 14px; height: 14px; border-radius: var(--md-shape-full);
  border: 2px solid currentColor; border-top-color: transparent; opacity: 0.75;
}
.us-apply-banner.running .us-spinner { animation: us-spin 0.8s linear infinite; }
.us-apply-banner.done .us-spinner,
.us-apply-banner.failed .us-spinner { display: none; }
.us-apply-log,
.us-apply-error { margin: 0; max-height: 220px; overflow: auto; font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; color: inherit; }
@keyframes us-spin { to { transform: rotate(360deg); } }

.alert { color: var(--md-error); }
</style>

<!-- Not scoped: the effect scales <html>, which a scoped selector cannot reach,
     and it has to live in this file so the settings bundle carries it. -->
<style>
/* ---- the wobble ------------------------------------------------------------
   The two custom properties are written by a rAF loop (src/wobble.ts). With no
   loop running they are undefined, so the transform falls back to none. */
html.okay-wobble body {
  transform-origin: 50% 50%;
  transform: scale(var(--okay-wobble-x, 1), var(--okay-wobble-y, 1));
  will-change: transform;
}
@media (prefers-reduced-motion: reduce) {
  html.okay-wobble body { transform: none; }
}
[data-secret-hint]::after {
  content: attr(data-secret-hint);
  position: absolute; right: 2px; bottom: 0;
  font: var(--md-type-weight-bold) 11px/1 ui-monospace, monospace;
  color: var(--md-primary);
  background: var(--md-surface-container-lowest);
  border-radius: var(--md-shape-full); padding: 2px 4px;
  pointer-events: none;
}
</style>
