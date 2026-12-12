<script setup lang="ts">
/**
 * First-party plugin marketplace.
 *
 * This used to ship as an installed UI patch: `core/data/ui/marketplace.patch`
 * inserted a nav item and a `/marketplace` route whose module lived under the
 * external `@razureink/0kay-marketplace` package. That made the page Chinese-only
 * and dependent on whether that package happened to be installed. It is now a
 * built-in page: the route, the nav label and the strings live with the rest of
 * the host, and the installed patch is ignored for this route.
 *
 * Search has two layers, deliberately:
 *  - typing filters the cards already on screen, instantly and offline;
 *  - Enter / Search asks GitHub for more repositories. Unauthenticated GitHub
 *    allows about 60 requests an hour, so it must not fire per keystroke.
 */
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { filterMarketPlugins, normalizeRepo, type MarketPluginLike } from '../marketplace'
import ProgressIndicator from '@md/ProgressIndicator.vue'

interface MarketPlugin extends MarketPluginLike {
  avatar: string
  stars: number
  url: string
  branch: string
  loadingManifest?: boolean
  installing?: boolean
  installed?: boolean
  removable?: boolean
  /** Package name as recorded by 0kay-pm (used to uninstall). */
  entryName?: string
  error?: string
}

interface InstalledEntry {
  name: string
  source?: string
  repository?: string
}

const { t } = useI18n()

const TOPIC = '0kay-plugin'
const PER_PAGE = 12
const MAX_RESULTS = 1000

const plugins = ref<MarketPlugin[]>([])
const loading = ref(false)
const error = ref('')
const query = ref('')
const remoteQuery = ref('')
const copied = ref('')
const page = ref(1)
const total = ref(0)
const installing = ref('')
const notice = ref('')
const installedByName = ref<Map<string, InstalledEntry>>(new Map())
const installedByRepo = ref<Map<string, InstalledEntry>>(new Map())

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / PER_PAGE)))
const canPrev = computed(() => page.value > 1)
const canNext = computed(() => page.value < totalPages.value)

/**
 * Local results shown on screen.
 *
 * If the current query is the one the last remote search used, the results are
 * already filtered by GitHub and must pass through: GitHub also matches words in
 * a README that this local filter cannot see. Once the user edits the query, the
 * local filter takes over immediately.
 */
const filteredPlugins = computed(() => {
  const current = query.value.trim().toLowerCase()
  if (!current) return plugins.value
  if (current === remoteQuery.value.trim().toLowerCase()) return plugins.value
  return filterMarketPlugins(plugins.value, query.value)
})

/** True while the query narrows only the current page, before GitHub is asked. */
const localFiltering = computed(() => {
  const current = query.value.trim().toLowerCase()
  return !!current && current !== remoteQuery.value.trim().toLowerCase()
})

const resultCount = computed(() => filteredPlugins.value.length)

/** Best-effort identity of a card for matching against installed packages. */
function installTarget(item: MarketPlugin) {
  return item.manifest?.name || item.full_name
}

function installCommand(item: MarketPlugin) {
  return `0kay-pm install ${item.full_name}`
}

async function fetchManifest(full: string, branch: string) {
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${full}/${branch}/manifest.json`)
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

async function enrich() {
  const queue = [...plugins.value]
  const workers = Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const item = queue.shift()
      if (!item) break
      item.loadingManifest = true
      const manifest = await fetchManifest(item.full_name, item.branch)
      if (manifest) {
        item.manifest = { name: manifest.name, version: manifest.version, description: manifest.description }
      }
      item.loadingManifest = false
    }
  })
  await Promise.all(workers)
}

async function markInstalled() {
  try {
    const res = await fetch('/api/plugins/installed')
    if (!res.ok) return
    const data = await res.json()
    const byName = new Map<string, InstalledEntry>()
    const byRepo = new Map<string, InstalledEntry>()
    for (const entry of Array.isArray(data?.installed) ? data.installed : []) {
      if (!entry?.name) continue
      byName.set(entry.name, entry)
      if (entry.repository) byRepo.set(normalizeRepo(entry.repository), entry)
    }
    // Older Core returns only names.
    for (const name of Array.isArray(data?.packages) ? data.packages : []) {
      if (!byName.has(name)) byName.set(name, { name })
    }
    installedByName.value = byName
    installedByRepo.value = byRepo
    for (const item of plugins.value) {
      const entry = byName.get(installTarget(item)) || byRepo.get(normalizeRepo(item.url))
      if (!entry) continue
      item.installed = true
      item.entryName = entry.name
      // Only plugins installed by 0kay-pm can be uninstalled.
      item.removable = entry.source === 'pm'
    }
  } catch { /* older Core without the endpoint */ }
}

async function load(targetPage = 1) {
  loading.value = true
  error.value = ''
  copied.value = ''
  notice.value = ''
  const q = query.value.trim()
  const search = `topic:${TOPIC}` + (q ? ` ${q}` : '')
  try {
    const res = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(search)}&sort=stars&order=desc&per_page=${PER_PAGE}&page=${targetPage}`,
      { headers: { Accept: 'application/vnd.github+json' } },
    )
    if (!res.ok) throw new Error(t('marketplace.githubError', { status: res.status }))
    const data = await res.json()
    total.value = Math.min(data.total_count || 0, MAX_RESULTS)
    page.value = targetPage
    remoteQuery.value = q
    plugins.value = (data.items || []).map((repo: any) => ({
      full_name: repo.full_name,
      name: repo.name,
      owner: repo.owner?.login || '',
      avatar: repo.owner?.avatar_url || '',
      description: repo.description || '',
      stars: repo.stargazers_count || 0,
      url: repo.html_url,
      branch: repo.default_branch || 'main',
      topics: repo.topics || [],
    }))
    await enrich()
    await markInstalled()
  } catch (e: any) {
    error.value = e?.message || String(e)
  } finally {
    loading.value = false
  }
}

function goto(target: number) {
  if (loading.value || target < 1 || target > totalPages.value) return
  load(target)
}

function clearQuery() {
  query.value = ''
  remoteQuery.value = ''
}

async function copyCommand(item: MarketPlugin) {
  try {
    await navigator.clipboard.writeText(installCommand(item))
    copied.value = item.full_name
    setTimeout(() => { if (copied.value === item.full_name) copied.value = '' }, 1500)
  } catch { /* clipboard unavailable */ }
}

async function waitForOp(onDone: () => void) {
  for (let i = 0; i < 400; i++) {
    await new Promise((r) => setTimeout(r, 1500))
    const res = await fetch('/api/plugins/install/status')
    if (!res.ok) continue
    const state = await res.json()
    if (state.status === 'done') {
      onDone()
      await fetch('/api/ui/patches', { method: 'POST' })
      setTimeout(() => location.reload(), 1200)
      return
    }
    if (state.status === 'failed') throw new Error(state.error || t('marketplace.installFailed'))
  }
  throw new Error(t('marketplace.timeout'))
}

async function sendOp(endpoint: string, item: MarketPlugin, pkg: string, onDone: () => void) {
  item.error = ''
  item.installing = true
  installing.value = item.full_name
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ package: pkg }),
    })
    if (res.status === 404) {
      notice.value = t('marketplace.coreUnsupported')
      return
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || t('marketplace.httpError', { status: res.status }))
    await waitForOp(onDone)
  } catch (e: any) {
    item.error = e?.message || String(e)
  } finally {
    item.installing = false
    installing.value = ''
  }
}

function installPlugin(item: MarketPlugin) {
  if (installing.value || item.installed) return
  notice.value = ''
  // owner/repo installs regardless of the manifest's scope.
  return sendOp('/api/plugins/install', item, item.full_name, () => {
    item.installed = true
    item.entryName = item.manifest?.name || item.full_name
    notice.value = t('marketplace.installedNotice', { name: item.full_name })
  })
}

function uninstallPlugin(item: MarketPlugin) {
  if (installing.value || !item.installed) return
  const pkg = item.entryName || item.full_name
  if (!window.confirm(t('marketplace.confirmUninstall', { name: pkg }))) return
  notice.value = ''
  return sendOp('/api/plugins/uninstall', item, pkg, () => {
    item.installed = false
    item.removable = false
    item.entryName = undefined
    notice.value = t('marketplace.uninstalledNotice', { name: pkg })
  })
}

onMounted(() => load(1))
</script>

<template>
  <div class="mp">
    <header class="mp-hero">
      <div class="mp-intro">
        <p class="mp-eyebrow">{{ t('marketplace.eyebrow') }}</p>
        <h1 class="mp-title">{{ t('marketplace.title') }}</h1>
        <p class="mp-sub">{{ t('marketplace.subtitle') }} <code>{{ TOPIC }}</code>{{ t('marketplace.subtitleAfter') }}</p>
      </div>

      <div class="mp-actions">
        <label class="mp-search-wrap">
          <span class="mp-search-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
              <circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.8" />
              <path d="m16 16 4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </span>
          <input
            v-model="query"
            class="mp-search"
            type="search"
            :placeholder="t('marketplace.searchPlaceholder')"
            :aria-label="t('marketplace.searchPlaceholder')"
            @keyup.enter="load(1)"
            @keydown.esc="clearQuery"
          />
          <button
            v-if="query"
            type="button"
            class="mp-clear"
            :aria-label="t('marketplace.clear')"
            @click="clearQuery"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true">
              <path d="m7 7 10 10m0-10L7 17" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
            </svg>
          </button>
        </label>
        <button class="mp-btn" :disabled="loading" @click="load(1)">
          {{ loading ? t('marketplace.searching') : t('marketplace.search') }}
        </button>
        <button class="mp-btn tonal" :disabled="loading" @click="load(page)">{{ t('marketplace.refresh') }}</button>
      </div>
    </header>

    <div class="mp-meta">
      <p class="mp-hint">{{ t('marketplace.searchHint') }}</p>
      <p v-if="plugins.length" class="mp-count">{{ t('marketplace.results', { count: resultCount }) }}</p>
    </div>

    <p v-if="error" class="mp-alert" role="alert">{{ error }}</p>
    <p v-if="notice" class="mp-notice">{{ notice }}</p>

    <div v-if="loading && !plugins.length" class="mp-empty" role="status">
      <p>{{ t('marketplace.loading') }}</p>
      <!-- No percentage is known while GitHub is answering; the Expressive
           indicator still communicates that work is happening. -->
      <ProgressIndicator shape="wavy" :thickness="4" :label="t('marketplace.loading')" />
    </div>
    <div v-else-if="!plugins.length" class="mp-empty">{{ t('marketplace.empty') }}</div>
    <div v-else-if="!filteredPlugins.length" class="mp-empty">
      <p>{{ t('marketplace.noResults', { query }) }}</p>
      <p class="mp-empty-hint">{{ t('marketplace.noResultsHint') }}</p>
      <button class="mp-btn" :disabled="loading" @click="load(1)">{{ t('marketplace.searchGithub') }}</button>
    </div>

    <ul v-else class="mp-grid">
      <li v-for="(item, i) in filteredPlugins" :key="item.full_name" class="mp-card" :style="{ animationDelay: `${Math.min(i, 12) * 55}ms` }">
        <div class="mp-head">
          <img v-if="item.avatar" class="mp-avatar" :src="item.avatar" :alt="item.owner" loading="lazy" @error="item.avatar = ''" />
          <span v-else class="mp-avatar mp-avatar-fallback" aria-hidden="true">{{ (item.owner || item.name || '?').slice(0, 1).toUpperCase() }}</span>
          <div class="mp-card-title">
            <a :href="item.url" target="_blank" rel="noopener noreferrer">{{ item.full_name }}</a>
            <span class="mp-owner">
              {{ item.manifest?.name || item.name }}
              <template v-if="item.manifest?.version"> · v{{ item.manifest.version }}</template>
            </span>
          </div>
          <span class="mp-stars" :title="t('marketplace.starCount', { count: item.stars })">
            ★ {{ item.stars }}
          </span>
        </div>

        <p class="mp-desc">{{ item.manifest?.description || item.description || t('marketplace.descriptionEmpty') }}</p>

        <div v-if="item.topics.length" class="mp-chips">
          <span v-for="topic in item.topics.slice(0, 6)" :key="topic" class="mp-chip">{{ topic }}</span>
          <span v-if="item.topics.length > 6" class="mp-chip muted">+{{ item.topics.length - 6 }}</span>
        </div>

        <p v-if="item.error" class="mp-err">{{ item.error }}</p>

        <div class="mp-foot">
          <button
            v-if="!item.installed"
            class="mp-btn small install"
            :disabled="!!installing"
            @click="installPlugin(item)"
          >{{ item.installing ? t('marketplace.installing') : t('marketplace.install') }}</button>
          <button
            v-else-if="item.removable"
            class="mp-btn small danger"
            :disabled="!!installing"
            @click="uninstallPlugin(item)"
          >{{ item.installing ? t('marketplace.uninstalling') : t('marketplace.uninstall') }}</button>
          <span v-else class="mp-installed">{{ t('marketplace.installed') }}</span>
          <button class="mp-btn small tonal" @click="copyCommand(item)">
            {{ copied === item.full_name ? t('marketplace.copied') : t('marketplace.copy') }}
          </button>
          <a class="mp-btn small tonal" :href="item.url" target="_blank" rel="noopener noreferrer">{{ t('marketplace.open') }}</a>
        </div>
      </li>
    </ul>

    <nav v-if="plugins.length && !error && !localFiltering" class="mp-pager">
      <button class="mp-btn small tonal" :disabled="!canPrev || loading" @click="goto(page - 1)">{{ t('marketplace.prev') }}</button>
      <span class="mp-page">{{ t('marketplace.pageOf', { page, total: totalPages }) }} · {{ t('marketplace.totalResults', { total }) }}</span>
      <button class="mp-btn small tonal" :disabled="!canNext || loading" @click="goto(page + 1)">{{ t('marketplace.next') }}</button>
    </nav>

    <p class="mp-note">
      {{ t('marketplace.noteBefore') }} <code>/api/plugins/install</code> {{ t('marketplace.noteAfter') }}
    </p>
  </div>
</template>

<style scoped>
.mp {
  --code-font: ui-monospace, 'Cascadia Code', 'JetBrains Mono', Consolas, 'SFMono-Regular', Menlo, monospace;
  box-sizing: border-box;
  flex: 1;
  min-height: 0;
  width: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: clamp(20px, 2.6vw, 36px) max(clamp(20px, 2.6vw, 36px), calc((100% - 1100px) / 2));
}

.mp-hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-lg);
  flex-wrap: wrap;
  margin-bottom: var(--space-lg);
}
.mp-intro { flex: 1 1 300px; min-width: 0; }
.mp-eyebrow {
  margin: 0 0 6px;
  font: var(--md-type-label-small-emphasized-font);
  letter-spacing: 0.18em;
  color: var(--md-primary);
}
.mp-title {
  margin: 0;
  /* Display Medium emphasized — the one editorial moment on this screen. */
  font-size: 45px;
  line-height: 52px;
  font-weight: var(--md-type-weight-medium);
  letter-spacing: 0;
}
.mp-sub {
  margin: 8px 0 0;
  color: var(--md-on-surface-variant);
  font: var(--md-type-body-large-font);
  letter-spacing: var(--md-type-body-large-tracking);
}
.mp-sub code, .mp-note code {
  font-family: var(--code-font);
  background: var(--md-surface-container-high);
  padding: 2px 6px;
  border-radius: var(--md-shape-small);
}

.mp-actions {
  display: flex;
  /* A 360px basis plus a minimum search field pushed the refresh button past
     the right edge at 1080px. The row takes what is left, not a quarter of it. */
  flex: 0 1 auto;
  gap: var(--space-sm);
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
}
.mp-search-wrap {
  position: relative;
  display: flex;
  flex: 1 1 220px;
  align-items: center;
  min-width: 200px;
}
.mp-search-icon {
  position: absolute;
  left: 16px;
  display: grid;
  place-items: center;
  color: var(--md-on-surface-variant);
  pointer-events: none;
}
.mp-search {
  width: 100%;
  min-height: 56px;
  padding: 0 44px 0 48px;
  border: 1px solid transparent;
  border-radius: var(--md-shape-expressive-tile);
  background: var(--md-surface-container-high);
  color: var(--md-on-surface);
  font: var(--md-type-body-large-font);
  letter-spacing: var(--md-type-body-large-tracking);
  outline: none;
  transition: border-radius var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    border-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),
    box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);
}
.mp-search::placeholder { color: var(--md-on-surface-variant); }
.mp-search:focus {
  border-radius: var(--md-shape-full);
  border-color: var(--md-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--md-primary) 14%, transparent);
}
.mp-clear {
  position: absolute;
  right: 8px;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--md-shape-full);
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
}
.mp-clear:hover { background: color-mix(in srgb, var(--md-on-surface) 8%, transparent); }

.mp-btn {
  position: relative;
  min-height: 48px;
  padding: 0 20px;
  border: 0;
  border-radius: var(--md-shape-full);
  background: var(--md-primary);
  color: var(--md-on-primary);
  font: var(--md-type-label-large-emphasized-font);
  letter-spacing: var(--md-type-label-large-emphasized-tracking);
  cursor: pointer;
  transition: filter var(--duration-short) var(--ease-out), transform var(--md-spring-expressive-fast-spatial-dur) var(--md-spring-soft);
}
.mp-btn:hover:not(:disabled) { filter: brightness(1.05); }
.mp-btn:active:not(:disabled) { transform: scale(.97); }
.mp-btn:disabled { opacity: .55; cursor: default; }
.mp-btn.tonal { background: var(--md-secondary-container); color: var(--md-on-secondary-container); }
.mp-btn.small {
  min-height: 40px;
  padding: 0 14px;
  font: var(--md-type-label-medium-font);
  letter-spacing: var(--md-type-label-medium-tracking);
}
.mp-btn.small::after {
  content: '';
  position: absolute;
  inset-block: -4px;
  inset-inline: 0;
}
.mp-btn.small.install { background: var(--md-primary); color: var(--md-on-primary); }
.mp-btn.small.danger { background: var(--md-error-container); color: var(--md-on-error-container); }

.mp-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-sm);
  flex-wrap: wrap;
  margin: 0 2px var(--space-sm);
}
.mp-hint { margin: 0; color: var(--md-on-surface-variant); font: var(--md-type-label-small-font); }
.mp-count { margin: 0; color: var(--md-on-surface-variant); font: var(--md-type-label-medium-font); font-variant-numeric: tabular-nums; }

.mp-installed { font: var(--md-type-label-large-font); color: var(--md-primary); }
.mp-alert {
  margin: 0 0 var(--space-md);
  padding: 12px 16px;
  border-radius: var(--md-shape-large);
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font: var(--md-type-body-small-font);
}
.mp-notice {
  margin: 0 0 var(--space-md);
  padding: 12px 16px;
  border-radius: var(--md-shape-large);
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font: var(--md-type-body-small-font);
}
.mp-err { margin: 0; color: var(--md-error); font: var(--md-type-body-small-font); }
.mp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-sm);
  padding: 44px 24px;
  text-align: center;
  color: var(--md-on-surface-variant);
  background: var(--md-surface-container-low);
  border: 1px dashed var(--md-outline-variant);
  border-radius: var(--md-shape-xl);
  font: var(--md-type-body-medium-font);
}
.mp-empty p { margin: 0; }
.mp-empty .md-progress { width: min(220px, 100%); margin-top: 6px; }
.mp-empty-hint { font: var(--md-type-body-small-font); opacity: .85; }

.mp-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
  gap: var(--space-lg);
}
.mp-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border: 1px solid color-mix(in srgb, var(--md-outline-variant) 70%, transparent);
  border-radius: var(--md-shape-expressive-card);
  background: var(--md-surface-container-low);
  animation: mp-card-in var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce) both;
  transition: transform var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    border-radius var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),
    border-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);
}
@keyframes mp-card-in {
  from { opacity: 0; transform: translateY(24px) scale(.9); border-radius: var(--md-shape-full); }
  to { opacity: 1; transform: none; border-radius: var(--md-shape-expressive-card); }
}
@media (hover: hover) and (pointer: fine) {
  .mp-card:hover {
    transform: translateY(-5px) scale(1.01);
    border-radius: var(--md-shape-xl);
    box-shadow: var(--md-elevation-2);
    border-color: color-mix(in srgb, var(--md-primary) 35%, var(--md-outline-variant));
  }
}
.mp-head { display: flex; align-items: center; gap: 12px; }
.mp-avatar {
  width: 40px;
  height: 40px;
  border-radius: var(--md-shape-large);
  flex: none;
}
.mp-avatar-fallback {
  display: grid;
  place-items: center;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font: var(--md-type-title-small-emphasized-font);
  letter-spacing: var(--md-type-title-small-emphasized-tracking);
}
.mp-card-title { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.mp-card-title a {
  color: var(--md-on-surface);
  font: var(--md-type-title-small-emphasized-font);
  letter-spacing: var(--md-type-title-small-emphasized-tracking);
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mp-card-title a:hover { color: var(--md-primary); text-decoration: underline; }
.mp-owner {
  color: var(--md-on-surface-variant);
  font: var(--md-type-label-small-font);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mp-stars {
  flex: none;
  font: var(--md-type-label-medium-emphasized-font);
  color: var(--md-primary);
  background: color-mix(in srgb, var(--md-primary) 12%, transparent);
  border-radius: var(--md-shape-full);
  padding: 4px 10px;
}
.mp-desc {
  margin: 0;
  color: var(--md-on-surface-variant);
  font: var(--md-type-body-medium-font);
  letter-spacing: var(--md-type-body-medium-tracking);
  line-height: 1.6;
  flex: 1;
  /* One eight-line description used to set the height of its whole row. */
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
/* A card with twenty topics grew twice as tall as its neighbour. */
.mp-chips { display: flex; flex-wrap: wrap; gap: 6px; max-height: 44px; overflow: hidden; }
.mp-chip {
  font: var(--md-type-label-small-font);
  padding: 3px 10px;
  border-radius: var(--md-shape-full);
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}
.mp-chip.muted { background: var(--md-surface-container-high); color: var(--md-on-surface-variant); }
.mp-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mp-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  margin-top: 26px;
  flex-wrap: wrap;
}
.mp-page { color: var(--md-on-surface-variant); font: var(--md-type-label-medium-font); font-variant-numeric: tabular-nums; }
.mp-note {
  margin: 26px 0 0;
  color: var(--md-on-surface-variant);
  font: var(--md-type-label-small-font);
  line-height: 1.6;
}

@media (max-width: 720px) {
  .mp-hero { align-items: stretch; }
  .mp-actions { flex-basis: 100%; justify-content: stretch; }
  .mp-search-wrap { flex: 1 1 100%; }
  .mp-actions .mp-btn { flex: 0 0 auto; }
}
@media (prefers-reduced-motion: reduce) {
  .mp-card, .mp-btn { transition: none; }
  .mp-card:hover, .mp-btn:active:not(:disabled) { transform: none; }
}
</style>
