<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useSettingsSectionsStore } from '../stores/settingsSections'
import { useUIPatchesStore } from '../stores/uiPatches'
import { useConfirm } from '../composables/confirm'
import { useFocusTrap } from '../composables/focusTrap'
import { toast } from '../composables/toast'
import MarkdownContent from '../components/MarkdownContent.vue'

const { t } = useI18n()
const router = useRouter()
const sections = useSettingsSectionsStore()
const uiPatches = useUIPatchesStore()
const { confirm } = useConfirm()

interface RuntimePlugin {
  plugin_id: string
  name: string
  version: string
  type: string
  capabilities: string[]
  status: string
  health?: string
  /** installed | starting | healthy | degraded | stopped | failed */
  lifecycle?: string
  needs_attention?: boolean
  heartbeat_age_seconds?: number
  active_tasks: number
  disabled?: boolean
  builtin?: boolean
  permissions?: PluginPermissions
}

interface PluginPermissions {
  api_requires?: string[]
  api_exposes?: string[]
  egress?: string[]
}

interface InstalledEntry {
  name: string
  repository?: string
  source?: string
}

interface PluginRow {
  key: string
  id: string
  name: string
  packageName: string
  version: string
  type: string
  capabilities: string[]
  status: string
  /** healthy | degraded | stale | unhealthy | disabled | unknown */
  health?: string
  /** installed | starting | healthy | degraded | stopped | failed */
  lifecycle?: string
  needs_attention?: boolean
  active_tasks: number
  disabled?: boolean
  runtime: boolean
  installedSource: 'platform' | 'pm' | ''
  repository?: string
  builtin?: boolean
  permissions?: PluginPermissions
}

const plugins = ref<PluginRow[]>([])
const loading = ref(false)
const error = ref('')
const notice = ref('')
const toggling = ref<string>('')
const reconnecting = ref('')
const uninstalling = ref<string>('')
let timer: ReturnType<typeof setInterval> | null = null

const detail = ref<PluginRow | null>(null)
const detailDialog = ref<HTMLElement | null>(null)
const detailCloseBtn = ref<HTMLButtonElement | null>(null)
const { onKeydown: onDialogKeydown } = useFocusTrap(
  () => !!detail.value,
  detailDialog,
  detailCloseBtn,
)
const readme = ref('')
const readmeLoading = ref(false)
const readmeError = ref('')
const readmeCache = new Map<string, string>()
let readmeToken = 0

const healthyCount = computed(() => plugins.value.filter((p) => p.runtime && isHealthy(p)).length)
const disabledCount = computed(() => plugins.value.filter((p) => p.runtime && p.disabled).length)
const removableCount = computed(() => plugins.value.filter((p) => p.installedSource === 'pm').length)

function shortName(pkg: string) {
  const part = pkg.includes('/') ? pkg.split('/').pop() || pkg : pkg
  return part.replace(/^0kay-/, '') || pkg
}

function repoUrl(p: PluginRow) {
  return p.repository ? p.repository.replace(/\.git$/, '') : ''
}

function repoSlug(p: PluginRow) {
  const m = /github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?$/.exec(p.repository || '')
  return m ? `${m[1]}/${m[2]}` : ''
}

const README_FILES = [
  'README.md',
  'readme.md',
  'README.MD',
  'Readme.md',
  'README.markdown',
  'README.rst',
  'README.txt',
  'README',
]

async function loadReadme(p: PluginRow) {
  const slug = repoSlug(p)
  if (!slug) {
    readmeError.value = t('plugins.noRepo')
    return
  }
  const cached = readmeCache.get(slug)
  if (cached !== undefined) {
    readme.value = cached
    return
  }
  const token = ++readmeToken
  readmeLoading.value = true
  readmeError.value = ''
  readme.value = ''
  try {
    let text = ''
    for (const file of README_FILES) {
      const res = await fetch(`https://raw.githubusercontent.com/${slug}/HEAD/${file}`)
      if (token !== readmeToken) return
      if (res.ok) {
        text = await res.text()
        break
      }
      if (res.status !== 404) throw new Error(`README HTTP ${res.status}`)
    }
    if (token !== readmeToken) return
    if (!text.trim()) throw new Error(t('plugins.readmeNotFound'))
    readmeCache.set(slug, text)
    readme.value = text
  } catch (e: any) {
    if (token === readmeToken) readmeError.value = e?.message || String(e)
  } finally {
    if (token === readmeToken) readmeLoading.value = false
  }
}

function openDetail(p: PluginRow) {
  detail.value = p
  void loadReadme(p)
}

function closeDetail() {
  detail.value = null
  readme.value = ''
  readmeError.value = ''
}

function isHealthy(p: PluginRow) {
  if (!p.runtime || p.disabled) return false
  return p.status.includes('HEALTHY') || p.status === 'HEALTHY'
}

async function fetchPlugins(background = false) {
  if (!background) {
    loading.value = true
    error.value = ''
  }
  try {
    const [rtRes, instRes] = await Promise.all([fetch('/api/plugins'), fetch('/api/plugins/pm/installed')])
    const runtime: RuntimePlugin[] = rtRes.ok ? await rtRes.json() : []
    const instData = instRes.ok ? await instRes.json() : {}
    const installed: InstalledEntry[] = Array.isArray(instData) ? instData : instData.installed || []

    const runtimeList = Array.isArray(runtime) ? runtime : []
    const byBase = new Map<string, RuntimePlugin>()
    for (const p of runtimeList) byBase.set(p.name, p)

    const rows: PluginRow[] = []
    const seen = new Set<string>()
    for (const entry of installed) {
      const pkg = entry.name
      const base = shortName(pkg)
      const rt = byBase.get(base)
      if (rt) seen.add(base)
      rows.push({
        key: pkg,
        id: rt?.plugin_id || pkg,
        name: rt?.name || shortName(pkg),
        packageName: pkg,
        version: rt?.version || '',
        type: rt?.type || '',
        capabilities: rt?.capabilities || [],
        status: rt?.status || '',
        health: rt?.health || '',
        lifecycle: rt?.lifecycle || '',
        needs_attention: rt?.needs_attention,
        active_tasks: rt?.active_tasks || 0,
        disabled: rt?.disabled,
        runtime: !!rt,
        installedSource: entry.source === 'pm' ? 'pm' : 'platform',
        repository: entry.repository,
        builtin: rt?.builtin,
        permissions: rt?.permissions,
      })
    }
    for (const p of runtimeList) {
      if (seen.has(p.name)) continue
      rows.push({
        key: p.name,
        id: p.plugin_id,
        name: p.name,
        packageName: p.name,
        version: p.version,
        type: p.type,
        capabilities: p.capabilities || [],
        status: p.status,
        health: p.health || '',
        lifecycle: p.lifecycle || '',
        needs_attention: p.needs_attention,
        active_tasks: p.active_tasks,
        disabled: p.disabled,
        runtime: true,
        installedSource: '',
        builtin: p.builtin,
        permissions: p.permissions,
      })
    }
    rows.sort((a, b) => Number(b.runtime) - Number(a.runtime) || a.name.localeCompare(b.name))
    plugins.value = rows
    if (detail.value) {
      const next = rows.find((r) => r.key === detail.value?.key) || null
      detail.value = next
      if (!next) {
        readme.value = ''
        readmeError.value = ''
      }
    }
  } catch (e: any) {
    if (!background) error.value = e.message || t('plugins.actionFailed')
  } finally {
    loading.value = false
  }
}

async function togglePlugin(p: PluginRow) {
  const enable = !!p.disabled
  toggling.value = p.name || p.id
  try {
    const res = await fetch(`/api/plugins/${encodeURIComponent(p.name || p.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: enable }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    await Promise.all([fetchPlugins(), sections.fetchSections(), uiPatches.fetchPatches()])
  } catch (e: any) {
    error.value = e.message || t('plugins.actionFailed')
    toast(e.message || t('plugins.actionFailed'), 'error')
  } finally {
    toggling.value = ''
  }
}

// Reconnect is the recovery path that does not need a stack restart: it drops
// the cached connection and lets the plugin re-announce itself.
async function reconnectPlugin(p: PluginRow) {
  const name = p.name || p.id
  reconnecting.value = name
  try {
    const res = await fetch(`/api/plugins/${encodeURIComponent(name)}/reconnect`, { method: 'POST' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json().catch(() => ({}) as any)
    await fetchPlugins()
    toast(t('plugins.reconnected', { n: Number(data?.connections_closed) || 0 }))
  } catch (e: any) {
    error.value = e.message || t('plugins.actionFailed')
    toast(e.message || t('plugins.actionFailed'), 'error')
  } finally {
    reconnecting.value = ''
  }
}
async function waitForOp() {
  for (let i = 0; i < 180; i++) {
    await new Promise((r) => setTimeout(r, 1000))
    const res = await fetch('/api/plugins/pm/status')
    if (!res.ok) continue
    const state = await res.json()
    if (state.status === 'done') return
    if (state.status === 'error') throw new Error(state.error || t('plugins.actionFailed'))
  }
  throw new Error(t('plugins.timeout'))
}

async function uninstall(p: PluginRow) {
  const pkg = p.packageName
  const ok = await confirm({
    title: t('plugins.uninstallTitle'),
    message: t('plugins.uninstallConfirm', { pkg }),
    confirmLabel: t('plugins.uninstall'),
    danger: true,
  })
  if (!ok) return
  notice.value = ''
  uninstalling.value = pkg
  try {
    const res = await fetch('/api/plugins/pm/uninstall', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ package: pkg }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.error || `HTTP ${res.status}`)
    }
    await waitForOp()
    notice.value = t('plugins.uninstalled', { pkg })
    await Promise.all([fetchPlugins(), sections.fetchSections()])
  } catch (e: any) {
    error.value = e.message || t('plugins.actionFailed')
    toast(e.message || t('plugins.actionFailed'), 'error')
  } finally {
    uninstalling.value = ''
  }
}

function sectionFor(p: PluginRow) {
  return sections.sections.find(
    (s) => s.id === p.name || s.plugin_name === p.name || s.plugin_id === p.id
  )
}

function openSettings(p: PluginRow) {
  const sec = sectionFor(p)
  router.push({ path: '/settings', query: sec ? { tab: sec.id } : {} })
}

function statusLabel(p: PluginRow) {
  if (p.disabled) return t('plugins.disabled')
  if (p.runtime) {
    // `lifecycle` is Core's own one-word phase (installed/starting/healthy/
    // degraded/stopped/failed); `health` is the finer detail behind it. Prefer
    // the phase so the badge says the same thing as the API.
    switch (p.lifecycle) {
      case 'degraded': return t('plugins.healthDegraded')
      case 'failed': return t('plugins.healthStale')
      case 'starting': return t('plugins.phaseStarting')
      case 'installed': return t('plugins.phaseInstalled')
      case 'healthy': return t('agents.healthy')
    }
    if (p.health === 'degraded') return t('plugins.healthDegraded')
    if (p.health === 'stale') return t('plugins.healthStale')
    return isHealthy(p) ? t('agents.healthy') : p.status
  }
  return p.installedSource === 'pm' ? t('plugins.installedLabel') : t('plugins.platformComponent')
}

function sourceLabel(p: PluginRow) {
  if (p.runtime) return t('plugins.runtime')
  return p.installedSource === 'pm' ? t('plugins.thirdParty') : t('plugins.platform')
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && detail.value) closeDetail()
}

onMounted(() => {
  fetchPlugins()
  sections.fetchSections()
  window.addEventListener('keydown', onKeydown)
  timer = setInterval(() => {
    if (document.hidden) return
    if (!uninstalling.value && !toggling.value && !detail.value) fetchPlugins(true)
  }, 5000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="plugins-page">
    <header class="pp-hero page-hero">
      <div class="pp-hero-copy">
        <p class="pp-eyebrow page-eyebrow">0KAY · PLUGINS</p>
        <h1>{{ t('plugins.title') }}</h1>
        <p class="subtitle">{{ t('plugins.subtitle') }}</p>
      </div>
      <button class="btn btn-tonal" @click="fetchPlugins()" :disabled="loading">
        {{ loading ? t('agents.refreshing') : t('agents.refresh') }}
      </button>
    </header>

    <Transition name="banner">
    <div v-if="error" class="error-banner" role="alert">{{ error }}</div>
    </Transition>
    <Transition name="banner">
    <div v-if="notice" class="notice-banner" role="status">{{ notice }}</div>
    </Transition>

    <section class="pp-stats" v-if="plugins.length">
      <div class="pp-stat tone-primary"><b>{{ plugins.length }}</b><span>{{ t('plugins.total') }}</span></div>
      <div class="pp-stat tone-success"><b>{{ healthyCount }}</b><span>{{ t('plugins.healthy') }}</span></div>
      <div class="pp-stat tone-muted"><b>{{ disabledCount }}</b><span>{{ t('plugins.disabled') }}</span></div>
      <div class="pp-stat tone-tertiary"><b>{{ removableCount }}</b><span>{{ t('plugins.removable') }}</span></div>
    </section>

    <div class="plugin-grid">
      <article
        v-for="(p, i) in plugins"
        :key="p.key"
        class="plugin-card"
        :class="{ healthy: isHealthy(p), disabled: p.runtime && p.disabled }"
        :style="{ animationDelay: `${Math.min(i, 12) * 40}ms` }"
        role="button"
        tabindex="0"
        :title="t('plugins.viewDetails', { name: p.name })"
        @click="openDetail(p)"
        @keydown.enter.prevent="openDetail(p)"
        @keydown.space.prevent="openDetail(p)"
      >
        <div class="plugin-top">
          <div class="plugin-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M8 4v4M16 4v4M4 10h16M7 14h4v6H7v-6zM13 14h4v3h-4v-3z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>
          <div class="plugin-titles">
            <h2>{{ p.name }}<span class="source-badge" :class="p.runtime ? 'rt' : p.installedSource">{{ sourceLabel(p) }}</span></h2>
            <span class="plugin-id">{{ p.packageName }}</span>
          </div>
          <span class="status-chip" :class="{ ok: isHealthy(p), off: p.runtime && p.disabled }">
            <span class="status-dot"></span>{{ statusLabel(p) }}
          </span>
        </div>

        <dl class="plugin-meta">
          <div>
            <dt>{{ t('agents.version') }}</dt>
            <dd :title="p.version || '—'">{{ p.version || '—' }}</dd>
          </div>
          <div>
            <dt>{{ t('agents.tasks') }}</dt>
            <dd>{{ p.runtime ? p.active_tasks : '—' }}</dd>
          </div>
          <div>
            <dt>{{ t('plugins.type') }}</dt>
            <dd :title="p.runtime ? (p.type || '—') : sourceLabel(p)">{{ p.runtime ? (p.type || '—') : sourceLabel(p) }}</dd>
          </div>
        </dl>

        <div class="caps">
          <span v-for="c in p.capabilities" :key="c" class="cap-chip" :title="c">{{ c }}</span>
          <span v-if="!p.capabilities?.length" class="cap-chip muted">—</span>
        </div>

        <div class="card-actions" @click.stop>
          <label
            v-if="p.runtime"
            class="plugin-switch"
            :class="{ on: !p.disabled, busy: toggling === p.name }"
            :title="p.disabled ? t('plugins.enable') : t('plugins.disable')"
          >
            <input
              type="checkbox"
              :checked="!p.disabled"
              :disabled="toggling === p.name"
              @change="togglePlugin(p)"
            />
            <span class="plugin-switch-slider"></span>
            <span class="plugin-switch-label">
              {{ p.disabled ? t('plugins.enable') : t('plugins.disable') }}
            </span>
          </label>
          <button
            v-if="p.installedSource === 'pm'"
            class="btn btn-danger-tonal"
            :disabled="uninstalling === p.packageName"
            @click="uninstall(p)"
          >
            {{ uninstalling === p.packageName ? t('plugins.uninstalling') : t('plugins.uninstall') }}
          </button>
          <button
            v-if="sectionFor(p)"
            class="btn btn-tonal"
            @click="openSettings(p)"
          >
            {{ t('plugins.configure') }}
          </button>
          <router-link
            v-else-if="p.name === 'agent'"
            class="btn btn-tonal"
            to="/settings?tab=agent"
          >
            {{ t('plugins.configure') }}
          </router-link>
          <a
            v-if="repoUrl(p)"
            class="btn btn-tonal"
            :href="repoUrl(p)"
            target="_blank"
            rel="noopener noreferrer"
          >{{ t('plugins.repo') }}</a>
        </div>
      </article>

      <div v-if="loading && plugins.length === 0" class="plugin-grid" aria-hidden="true">
        <div v-for="n in 4" :key="n" class="plugin-card plugin-skeleton"></div>
      </div>

      <div v-if="plugins.length === 0 && !loading" class="empty-state">
        <p>{{ t('plugins.empty') }}</p>
        <p class="hint">{{ t('plugins.emptyHint') }}</p>
      </div>
    </div>

    <Teleport to="body">
      <Transition name="pd">
      <div v-if="detail" class="pd-scrim" @click.self="closeDetail">
        <section ref="detailDialog" class="pd-dialog" role="dialog" aria-modal="true" :aria-label="t('plugins.detailsLabel', { name: detail.name })" tabindex="-1" @keydown="onDialogKeydown">
          <header class="pd-head">
            <div class="pd-titles">
              <h2>
                {{ detail.name }}
                <span class="source-badge" :class="detail.runtime ? 'rt' : detail.installedSource">{{ sourceLabel(detail) }}</span>
              </h2>
              <span class="pd-pkg">{{ detail.packageName }}</span>
            </div>
            <button ref="detailCloseBtn" class="pd-close" type="button" :aria-label="t('common.close')" @click="closeDetail">×</button>
          </header>

          <div class="pd-meta">
            <span v-if="detail.version" class="pd-chip">v{{ detail.version }}</span>
            <span v-if="detail.type" class="pd-chip">{{ detail.type }}</span>
            <span class="pd-chip" :class="{ ok: isHealthy(detail) }">{{ statusLabel(detail) }}</span>
            <a
              v-if="repoUrl(detail)"
              class="pd-repo"
              :href="repoUrl(detail)"
              target="_blank"
              rel="noopener noreferrer"
            >{{ repoSlug(detail) }}</a>
          </div>

          <div class="pd-body">
            <div v-if="detail.builtin" class="pd-perms builtin">
              {{ t('plugins.builtinFullPerms') }}
            </div>
            <div v-else-if="detail.permissions" class="pd-perms">
              <div v-if="detail.permissions.api_requires?.length">
                <h4>{{ t('plugins.callsCore') }}</h4>
                <ul><li v-for="x in detail.permissions.api_requires" :key="x">{{ x }}</li></ul>
              </div>
              <div v-if="detail.permissions.api_exposes?.length">
                <h4>{{ t('plugins.exposes') }}</h4>
                <ul><li v-for="x in detail.permissions.api_exposes" :key="x">{{ x }}</li></ul>
              </div>
              <div v-if="detail.permissions.egress?.length">
                <h4>{{ t('plugins.egress') }}</h4>
                <ul><li v-for="x in detail.permissions.egress" :key="x">{{ x }}</li></ul>
              </div>
              <p
                v-if="!detail.permissions.api_requires?.length && !detail.permissions.api_exposes?.length && !detail.permissions.egress?.length"
                class="pd-hint"
              >{{ t('plugins.noExtraPerms') }}</p>
            </div>
            <p v-if="readmeLoading" class="pd-hint">{{ t('plugins.loadingReadme') }}</p>
            <p v-else-if="readmeError" class="pd-hint err">{{ readmeError }}</p>
            <MarkdownContent v-else-if="readme" :content="readme" />
            <p v-else class="pd-hint">{{ t('plugins.noReadme') }}</p>
          </div>

          <footer class="pd-foot">
            <a
              v-if="repoUrl(detail)"
              class="btn btn-tonal"
              :href="repoUrl(detail)"
              target="_blank"
              rel="noopener noreferrer"
            >{{ t('plugins.openRepo') }}</a>
            <button
              v-if="detail.runtime"
              class="btn btn-tonal"
              type="button"
              :disabled="toggling === detail.name"
              @click="togglePlugin(detail)"
            >{{ detail.disabled ? t('plugins.enable') : t('plugins.disable') }}</button>
            <button
              v-if="detail.runtime && !detail.disabled"
              class="btn btn-tonal"
              type="button"
              :disabled="reconnecting === (detail.name || detail.id)"
              :title="t('plugins.reconnectHint')"
              @click="reconnectPlugin(detail)"
            >{{ t('plugins.reconnect') }}</button>
            <button
              v-if="detail.installedSource === 'pm'"
              class="btn btn-danger-tonal"
              type="button"
              :disabled="uninstalling === detail.packageName"
              @click="uninstall(detail)"
            >{{ uninstalling === detail.packageName ? t('plugins.uninstalling') : t('plugins.uninstall') }}</button>
            <button class="btn btn-tonal" type="button" @click="closeDetail">{{ t('settings.close') }}</button>
          </footer>
        </section>
      </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>

.plugins-page {
  height: 100%;
  overflow-y: auto;
  padding: clamp(22px, 3vw, 44px);
  background:
    radial-gradient(1100px 560px at 105% -12%, color-mix(in srgb, var(--md-primary) 10%, transparent), transparent 62%),
    var(--md-surface);
  color: var(--md-on-surface);
}

.pp-hero {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--space-lg);
  margin-bottom: clamp(18px, 2.4vw, 28px);
  flex-wrap: wrap;
}
/* The shell's .page-hero h1 is now 14px. This page keeps the expressive
   display title, so the override has to carry #app to outrank the shell. */
/* Display Medium emphasized: 45/52, weight 500. One editorial moment per screen. */
#app .plugins-page .pp-hero h1 { font-size: 45px; line-height: 52px; font-weight: var(--md-type-weight-medium); letter-spacing: 0; }
#app .plugins-page .pp-hero .subtitle { font-size: 16px; line-height: 1.6; margin-top: 8px; }

.error-banner { padding: 14px 18px; border-radius: var(--md-shape-large-increased); background: var(--md-error-container); color: var(--md-on-error-container); margin-bottom: var(--space-lg); }
.notice-banner { padding: 14px 18px; border-radius: var(--md-shape-large-increased); background: var(--md-secondary-container); color: var(--md-on-secondary-container); margin-bottom: var(--space-lg); }
.banner-enter-active { transition: opacity var(--duration-medium) var(--ease-emphasized-decel), transform var(--duration-medium) var(--ease-emphasized-decel); }
.banner-leave-active { transition: opacity var(--duration-short) var(--ease-emphasized-accel); }
.banner-enter-from, .banner-leave-to { opacity: 0; transform: translateY(-6px); }

.pp-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px; margin-bottom: 26px; }
/* Differentiated corners — one square corner creates visual tension against
   the otherwise round silhouette, the Expressive shape tactic. The entrance
   runs on the spatial spring and morphs from a circle into the final shape. */
.pp-stat {
  border-radius: var(--md-shape-expressive-tile);
  padding: 20px 22px;
  display: flex; flex-direction: column; gap: 4px;
  box-shadow: var(--shadow-1);
  animation: pp-tile-in var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce) both;
}
.pp-stat:nth-child(2) { animation-delay: 60ms; }
.pp-stat:nth-child(3) { animation-delay: 120ms; }
.pp-stat:nth-child(4) { animation-delay: 180ms; }
@keyframes pp-tile-in {
  from { opacity: 0; transform: scale(.82) translateY(14px); border-radius: var(--md-shape-full); }
  to { opacity: 1; transform: none; border-radius: var(--md-shape-expressive-tile); }
}
.pp-stat b { font-size: 32px; font-weight: var(--md-type-weight-bold); letter-spacing: -.02em; line-height: 1.1; }
.pp-stat span { font-size: 12px; font-weight: var(--md-type-weight-medium); letter-spacing: .04em; opacity: .85; }
/* Four different tonal containers: primary / success / neutral / tertiary.
   Colour is still doing a job here — it separates four unlike counts, not
   four states of one count. */
.tone-primary { background: var(--md-primary-container); color: var(--md-on-primary-container); }
.tone-success { background: var(--md-success-container); color: var(--md-on-success-container); }
.tone-tertiary { background: var(--md-tertiary-container); color: var(--md-on-tertiary-container); }
.tone-muted { background: var(--md-surface-container-high); color: var(--md-on-surface-variant); }

/* min() keeps the track from exceeding the viewport on narrow screens — a
   bare 312px minimum overflows below ~356px viewports. */
.plugin-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(312px, 100%), 1fr)); gap: var(--space-lg); }

.plugin-skeleton { min-height: 168px; animation: plugin-sk 1.2s ease-in-out infinite; }
@keyframes plugin-sk { 0%, 100% { opacity: .55; } 50% { opacity: .85; } }
@media (prefers-reduced-motion: reduce) { .plugin-skeleton { animation: none; opacity: .7; } }

#app .plugins-page .plugin-card {
  position: relative;
  border-radius: var(--md-shape-expressive-card);
  border: 1px solid color-mix(in srgb, var(--md-outline-variant) 50%, transparent);
  background: var(--md-surface-container-low);
  padding: 22px;
  box-shadow: var(--shadow-1);
  display: flex;
  flex-direction: column;
  gap: 16px;
  animation: pp-card-in var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce) both;
  cursor: pointer;
  /* Spatial spring for position and corner radius; effects spring for colour. */
  transition: transform var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    border-radius var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),
    border-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);
}
@keyframes pp-card-in {
  from { opacity: 0; transform: translateY(20px) scale(.92); border-radius: var(--md-shape-full); }
  to { opacity: 1; transform: none; border-radius: var(--md-shape-expressive-card); }
}
@media (hover: hover) and (pointer: fine) {
  /* The corner morphs from differentiated to fully round on hover: shape is
     reacting to interaction, which is the Expressive use of shape. */
  #app .plugins-page .plugin-card:hover {
    transform: translateY(-5px) scale(1.01);
    border-radius: var(--md-shape-xl);
    box-shadow: var(--shadow-2);
    border-color: color-mix(in srgb, var(--md-primary) 30%, var(--md-outline-variant));
  }
}
#app .plugins-page .plugin-card.healthy::before {
  content: ''; position: absolute; left: 0; top: 22px; bottom: 22px; width: 4px; border-radius: var(--md-shape-full); background: var(--md-success);
}
#app .plugins-page .plugin-card.disabled { opacity: .62; }

.plugin-top { display: flex; align-items: center; gap: 14px; }
.plugin-icon {
  width: 56px; height: 56px; flex-shrink: 0;
  border-radius: var(--md-shape-expressive-icon);
  background: var(--md-primary-container); color: var(--md-on-primary-container);
  display: flex; align-items: center; justify-content: center;
  transition: border-radius var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce), transform var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce);
}
#app .plugins-page .plugin-card:hover .plugin-icon { border-radius: var(--md-shape-full); transform: rotate(-8deg); }
.plugin-titles { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.plugin-titles h2 { font-size: var(--font-size-md); font-weight: var(--md-type-weight-bold); letter-spacing: -.01em; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.plugin-id { font-size: 12px; color: var(--md-on-surface-variant); font-family: ui-monospace, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source-badge { font-size: 11px; font-weight: var(--md-type-weight-bold); padding: 2px 8px; border-radius: var(--md-shape-full); background: var(--md-surface-container-highest); color: var(--md-on-surface-variant); }
.source-badge.rt { background: var(--md-primary-container); color: var(--md-on-primary-container); }
.source-badge.pm { background: var(--md-secondary-container); color: var(--md-on-secondary-container); }

.status-chip {
  display: inline-flex; align-items: center; gap: 6px;
  height: 30px; padding: 0 12px; border-radius: var(--md-shape-full);
  font-size: 12px; font-weight: var(--md-type-weight-bold); flex-shrink: 0;
  background: var(--md-surface-container-highest); color: var(--md-on-surface-variant);
}
.status-chip .status-dot { width: 7px; height: 7px; border-radius: var(--md-shape-full); background: currentColor; }
.status-chip.ok { background: var(--md-success-container); color: var(--md-on-success-container); }
.status-chip.off { background: var(--md-surface-container-highest); color: var(--md-on-surface-variant); }

.plugin-meta { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin: 0; }
.plugin-meta div { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.plugin-meta dt { font-size: 12px; font-weight: var(--md-type-weight-bold); letter-spacing: .06em; text-transform: uppercase; color: var(--md-on-surface-variant); }
/* A plugin type is one token: `PLUGIN_TYPE_SERVICE` was broken into
   "PLUGIN_TYPE_SERVI" / "CE" by overflow-wrap: anywhere. Truncate with the
   full value in the title instead. */
.plugin-meta dd { font-size: 14px; font-weight: var(--md-type-weight-medium); color: var(--md-on-surface); font-family: ui-monospace, monospace; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.caps { display: flex; flex-wrap: wrap; gap: 6px; }
/* One capability is a 48-character executor id: without a ceiling the chip
   grew past the card edge. Keep the expressive pill, cap its width. */
.cap-chip { max-width: 100%; height: 26px; padding: 0 12px; border-radius: var(--md-shape-full); background: var(--md-secondary-container); color: var(--md-on-secondary-container); font-size: 12px; font-weight: var(--md-type-weight-medium); display: inline-flex; align-items: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cap-chip.muted { background: var(--md-surface-container-high); color: var(--md-on-surface-variant); }

.card-actions { display: flex; gap: var(--space-sm); margin-top: auto; align-items: center; flex-wrap: wrap; }

.plugin-switch { display: inline-flex; align-items: center; gap: 10px; min-height: 48px; cursor: pointer; user-select: none; font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); color: var(--md-on-surface-variant); }
.plugin-switch input { position: absolute; opacity: 0; width: 0; height: 0; pointer-events: none; }
.plugin-switch-slider {
  width: 50px; height: 30px; flex-shrink: 0;
  background: var(--md-surface-container-highest);
  border: 2px solid var(--md-outline); border-radius: var(--md-shape-full); position: relative;
  transition: background-color var(--duration-medium) var(--ease-out), border-color var(--duration-medium) var(--ease-out);
}
.plugin-switch-slider::after {
  content: ''; position: absolute; top: 50%; left: 4px; width: 18px; height: 18px;
  background: var(--md-outline); border-radius: var(--md-shape-full);
  transform: translateY(-50%) translateX(0) scale(1);
  transition: transform var(--duration-medium) var(--ease-spring-soft), background-color var(--duration-medium) var(--ease-out);
}
.plugin-switch input:focus-visible + .plugin-switch-slider { outline: 3px solid var(--md-primary); outline-offset: 2px; }
.plugin-switch.on .plugin-switch-slider { background: var(--md-primary); border-color: var(--md-primary); }
.plugin-switch.on .plugin-switch-slider::after { transform: translateY(-50%) translateX(20px) scale(1.12); background: var(--md-on-primary); }
.plugin-switch.busy { opacity: .6; cursor: wait; }
.plugin-switch-label { white-space: nowrap; }

  
  /* page-level .btn sizing lives in theme.css (#app .plugins-page .btn). */

.empty-state { grid-column: 1 / -1; padding: var(--space-xxl); text-align: center; background: var(--md-surface-container); border-radius: var(--md-shape-xl-increased); color: var(--md-on-surface-variant); }
.empty-state p { margin: 0; font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); color: var(--md-on-surface); }
.empty-state .hint { font-size: var(--font-size-base); margin-top: 8px; font-weight: var(--md-type-weight-regular); opacity: .8; }

.pd-scrim {
  position: fixed; inset: 0; z-index: var(--z-modal);
  background: var(--md-scrim); backdrop-filter: blur(6px);
  display: grid; place-items: center; padding: 20px;
}
.pd-dialog {
  width: min(760px, 100%); max-height: min(86vh, 900px);
  display: flex; flex-direction: column;
  background: var(--md-surface-container-high);
  color: var(--md-on-surface);
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--md-shape-xl); padding: 26px;
  box-shadow: 0 24px 70px #18132d33;
}
.pd-enter-active { transition: opacity var(--duration-medium) var(--ease-out); }
.pd-leave-active { transition: opacity var(--duration-short) var(--ease-emphasized-accel); }
.pd-enter-from, .pd-leave-to { opacity: 0; }
.pd-enter-active .pd-dialog { transition: opacity var(--duration-long) var(--ease-emphasized-decel), transform var(--duration-long) var(--ease-emphasized-decel); }
.pd-leave-active .pd-dialog { transition: opacity var(--duration-short) var(--ease-emphasized-accel), transform var(--duration-short) var(--ease-emphasized-accel); }
.pd-enter-from .pd-dialog, .pd-leave-to .pd-dialog { opacity: 0; transform: translateY(12px) scale(0.97); }
.pd-head { display: flex; align-items: flex-start; gap: 16px; }
.pd-titles { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.pd-titles h2 { margin: 0; font-size: 24px; font-weight: var(--md-type-weight-bold); letter-spacing: -.02em; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.pd-pkg { font-size: var(--font-size-base); color: var(--md-on-surface-variant); font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.pd-close { border: 0; background: transparent; color: var(--md-on-surface-variant); font-size: 28px; line-height: 1; width: 44px; height: 44px; border-radius: var(--md-shape-full); cursor: pointer; flex-shrink: 0; }
.pd-close:hover { background: var(--md-surface-container-highest); }
.pd-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 16px 0; }
.pd-chip { height: 28px; padding: 0 12px; border-radius: var(--md-shape-full); display: inline-flex; align-items: center; font-size: 12px; font-weight: var(--md-type-weight-medium); background: var(--md-surface-container-highest); color: var(--md-on-surface-variant); }
.pd-chip.ok { background: var(--md-success-container); color: var(--md-on-success-container); }
.pd-repo { font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); color: var(--md-primary); text-decoration: underline; overflow-wrap: anywhere; }
.pd-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 16px; margin: 0 -4px; border-radius: var(--md-shape-large); background: var(--md-surface-container-low); }
.pd-perms { display: flex; flex-direction: column; gap: 10px; margin-bottom: 14px; padding: 14px 16px; border-radius: var(--md-shape-large); background: var(--md-surface-container-low); }
.pd-perms.builtin { color: var(--md-on-surface-variant); font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); }
.pd-perms h4 { margin: 0 0 4px; font-size: 12px; font-weight: var(--md-type-weight-bold); letter-spacing: .05em; text-transform: uppercase; color: var(--md-primary); }
.pd-perms ul { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 2px; }
.pd-perms li { font-size: var(--font-size-sm); font-family: ui-monospace, monospace; color: var(--md-on-surface); overflow-wrap: anywhere; }
.pd-hint { margin: 0; padding: 24px; text-align: center; color: var(--md-on-surface-variant); font-size: 14px; }
.pd-hint.err { color: var(--md-error); }
.pd-foot { display: flex; justify-content: flex-end; gap: 12px; margin-top: 20px; flex-wrap: wrap; }
/* The shell now scales every .btn to the console's 30px (1,1,0). This page is
   expressive: its controls stay pill-sized, and the dialog can be teleported
   outside .plugins-page, so that one is prefixed with #app alone. */
#app .plugins-page :is(.btn, .btn-tonal, .btn-danger-tonal) {
  min-height: 40px;
  padding-inline: 16px;
  border-radius: var(--md-shape-full);
  font-size: 14px;
}
#app .pd-foot .btn { min-height: 46px; padding-inline: 22px; border: 1px solid transparent; border-radius: var(--md-shape-full); font-weight: var(--md-type-weight-bold); font-size: 14px; display: inline-flex; align-items: center; text-decoration: none; cursor: pointer; }
#app .pd-foot .btn:disabled { opacity: .6; cursor: not-allowed; }
@media (prefers-reduced-motion: reduce) {
  .pd-enter-active, .pd-leave-active,
  .pd-enter-active .pd-dialog, .pd-leave-active .pd-dialog { transition: none; }
  .pd-enter-from .pd-dialog, .pd-leave-to .pd-dialog { transform: none; }
}
</style>
