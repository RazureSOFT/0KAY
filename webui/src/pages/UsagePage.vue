<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useConfirm } from '../composables/confirm'

const { t } = useI18n()
const { confirm } = useConfirm()

interface UsageBucket {
  prompt: number
  completion: number
  total: number
  count: number
}

interface UsageSnapshot {
  total_prompt_tokens?: number
  total_completion_tokens?: number
  total_tokens?: number
  /** Core already aggregates these; the page simply never showed them. */
  total_cached_tokens?: number
  cache_hit_ratio?: number
  request_count?: number
  session_count?: number
  by_model?: Record<string, UsageBucket>
  by_day?: Record<string, UsageBucket>
  recent?: any[]
}

const usage = ref<UsageSnapshot | null>(null)
const loading = ref(false)
const error = ref('')
const clearMsg = ref('')
let timer: number | undefined

const PALETTE = ['#5944c6', '#9b405e', '#27633e', '#8a5a00', '#1a6fb4', '#7b4bb7', '#0d8a5f', '#b5473c']

async function fetchUsage(background = false) {
  if (!background) {
    loading.value = true
    error.value = ''
  }
  try {
    const res = await fetch('/api/usage')
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    usage.value = await res.json()
  } catch (e: any) {
    if (!background) error.value = e?.message || t('usage.loadFailed')
  } finally {
    loading.value = false
  }
}

async function clearUsage() {
  const ok = await confirm({
    title: t('usage.clear'),
    message: t('usage.clearConfirm'),
    confirmLabel: t('usage.clear'),
    danger: true,
  })
  if (!ok) return
  error.value = ''
  clearMsg.value = ''
  try {
    const res = await fetch('/api/usage', { method: 'DELETE' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    clearMsg.value = t('usage.cleared')
    await fetchUsage()
    setTimeout(() => { clearMsg.value = '' }, 2000)
  } catch (e: any) {
    error.value = e?.message || t('usage.loadFailed')
  }
}

const modelRows = computed(() => {
  const by = usage.value?.by_model || {}
  return Object.entries(by)
    .map(([model, b], i) => ({ model, ...b, color: PALETTE[i % PALETTE.length] }))
    .sort((a, b) => (b.total || 0) - (a.total || 0))
})

const dayRows = computed(() => {
  const by = usage.value?.by_day || {}
  return Object.entries(by)
    .map(([day, b]) => ({ day, ...b }))
    .sort((a, b) => (a.day < b.day ? 1 : -1))
    .slice(0, 14)
})

const chartDays = computed(() => [...dayRows.value].reverse())
const maxDay = computed(() => Math.max(1, ...chartDays.value.map((r) => r.total || 0)))
const maxModel = computed(() => Math.max(1, ...modelRows.value.map((r) => r.total || 0)))
const peakDay = computed(() => chartDays.value.reduce((best, r) => (r.total > (best?.total || 0) ? r : best), chartDays.value[0] || null))
const gridLines = [0.25, 0.5, 0.75, 1]

const total = computed(() => Number(usage.value?.total_tokens || 0))
const promptTokens = computed(() => Number(usage.value?.total_prompt_tokens || 0))
const completionTokens = computed(() => Number(usage.value?.total_completion_tokens || 0))
/**
 * Cache hit rate over the prompt tokens.
 *
 * The number that matters for cost: a prompt token served from the cache is billed at a
 * fraction of a fresh one, so "1.2M prompt tokens" and "1.2M prompt tokens, 86% cached" are
 * very different bills. Core aggregates this; the page had no row for it, so the figure was
 * computed and thrown away.
 */
const cachedTokens = computed(() => Number(usage.value?.total_cached_tokens || 0))
const cacheHitRatio = computed(() => {
  const reported = Number(usage.value?.cache_hit_ratio)
  if (Number.isFinite(reported) && reported > 0) return reported
  const prompt = promptTokens.value
  return prompt > 0 ? cachedTokens.value / prompt : 0
})
const cacheShare = computed(() => (cacheHitRatio.value * 100).toFixed(1))
const promptShare = computed(() => (total.value ? Math.round((promptTokens.value / total.value) * 100) : 0))
const completionShare = computed(() => (total.value ? 100 - promptShare.value : 0))
const avgPerRequest = computed(() => {
  const c = Number(usage.value?.request_count || 0)
  return c ? Math.round(total.value / c) : 0
})

function n(v: number | undefined | null) {
  return Number(v || 0).toLocaleString()
}
function compact(v: number | undefined | null) {
  const value = Number(v || 0)
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`
  return String(value)
}
function barHeight(v: number) {
  return `${Math.max(3, Math.round((Number(v || 0) / maxDay.value) * 100))}%`
}
function share(v: number) {
  return `${Math.max(3, Math.round((Number(v || 0) / maxModel.value) * 100))}%`
}
function dayLabel(day: string) {
  const d = new Date(day)
  return Number.isNaN(d.getTime()) ? day.slice(5) : `${d.getMonth() + 1}/${d.getDate()}`
}

onMounted(() => {
  fetchUsage()
  timer = window.setInterval(() => {
    if (document.hidden) return
    fetchUsage(true)
  }, 15000)
})
onUnmounted(() => {
  if (timer) window.clearInterval(timer)
})
</script>

<template>
  <div class="usage-page">
    <header class="hero page-hero">
      <div class="hero-copy">
        <p class="eyebrow page-eyebrow">0KAY · USAGE</p>
        <h1>{{ t('usage.title') }}</h1>
        <p class="subtitle">{{ t('usage.subtitle') }}</p>
      </div>
      <div class="hero-actions">
        <button class="btn btn-tonal" :disabled="loading" @click="fetchUsage()">{{ t('memory.refresh') }}</button>
        <button class="btn btn-danger-tonal" :disabled="loading" @click="clearUsage">{{ t('usage.clear') }}</button>
      </div>
    </header>

    <div v-if="error" class="banner err" role="alert">{{ error }}</div>
    <div v-if="clearMsg" class="banner ok" role="status">{{ clearMsg }}</div>

        <div v-if="loading && !usage" class="usage-loading" aria-hidden="true">
      <div class="skeleton sk-donut"></div>
      <div class="skeleton sk-card"></div>
      <div class="skeleton sk-card"></div>
    </div>

    <template v-else>
        <section class="overview">
      <article class="card donut-card">
        <div class="donut">
          <svg viewBox="0 0 42 42" aria-hidden="true" fill="none" stroke-width="5">
            <circle class="donut-track" cx="21" cy="21" r="15.9" pathLength="100" />
            <circle class="donut-prompt" cx="21" cy="21" r="15.9" pathLength="100"
              :stroke-dasharray="`${promptShare} 100`" />
            <circle class="donut-completion" cx="21" cy="21" r="15.9" pathLength="100"
              :stroke-dasharray="`${completionShare} 100`" :stroke-dashoffset="-promptShare" />
          </svg>
          <div class="donut-center">
            <b>{{ compact(total) }}</b>
            <span>{{ t('usage.totalTokens') }}</span>
          </div>
        </div>
      </article>

      <article class="card total-card">
        <div class="total-head">
          <span class="stat-ic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7Z" stroke="currentColor" stroke-width="1.8"/><path d="M8 9h8M8 13h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>
          <div>
            <span class="stat-label">{{ t('usage.totalTokens') }}</span>
            <b class="big">{{ n(total) }}</b>
          </div>
        </div>
        <div class="compose" role="img" :aria-label="t('usage.composeAria', { prompt: promptShare, completion: completionShare })">
          <span class="share-fill prompt" :style="{ width: `${promptShare}%` }"></span>
          <span class="share-fill completion" :style="{ width: `${completionShare}%` }"></span>
        </div>
        <div class="legend">
          <span class="lg"><i class="dot prompt"></i>{{ t('usage.promptTokens') }}<b>{{ n(promptTokens) }}</b><small>{{ promptShare }}%</small></span>
          <span class="lg"><i class="dot completion"></i>{{ t('usage.completionTokens') }}<b>{{ n(completionTokens) }}</b><small>{{ completionShare }}%</small></span>
        </div>
      </article>

      <div class="mini-stack">
        <article class="mini">
          <span class="mini-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 4V6Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg></span>
          <div><b>{{ n(usage?.session_count) }}</b><span>{{ t('usage.sessions') }}</span></div>
        </article>
        <article class="mini">
          <span class="mini-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg></span>
          <div><b>{{ n(usage?.request_count) }}</b><span>{{ t('usage.requests') }}</span></div>
        </article>
        <article class="mini">
          <span class="mini-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 3v18M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>
          <div><b>{{ n(avgPerRequest) }}</b><span>{{ t('usage.tokensPerRequest') }}</span></div>
        </article>
        <article class="mini cache-mini">
          <span class="mini-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M4 7c0-2 4-3 8-3s8 1 8 3-4 3-8 3-8-1-8-3Zm0 0v10c0 2 4 3 8 3s8-1 8-3V7" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg></span>
          <div>
            <b>{{ cacheShare }}%</b>
            <span>{{ t('usage.cacheHit') }}</span>
            <i>{{ n(cachedTokens) }}</i>
          </div>
        </article>
      </div>
    </section>

        <section class="panel">
      <div class="panel-head">
        <h2>{{ t('usage.byDay') }}</h2>
        <span v-if="peakDay" class="panel-note">{{ t('usage.peak', { label: dayLabel(peakDay.day), value: compact(peakDay.total) }) }}</span>
      </div>
      <div v-if="chartDays.length === 0" class="empty">{{ t('usage.empty') }}</div>
      <div v-else class="chart">
        <div class="bars">
          <div class="grid" aria-hidden="true">
            <span v-for="g in gridLines" :key="g" :style="{ bottom: `${g * 100}%` }"><i>{{ compact(maxDay * g) }}</i></span>
          </div>
          <div v-for="d in chartDays" :key="d.day" class="col"
            :title="`${d.day} · ${t('usage.totalTokens')} ${n(d.total)} · ${t('usage.promptTokens')} ${n(d.prompt)} · ${t('usage.completionTokens')} ${n(d.completion)} · #${n(d.count)}`">
            <div class="col-bar" :style="{ transform: `scaleY(${barHeight(d.total)})` }"></div>
          </div>
        </div>
        <div class="axis">
          <span v-for="d in chartDays" :key="d.day">{{ dayLabel(d.day) }}</span>
        </div>
      </div>
    </section>

        <section class="panel">
      <div class="panel-head">
        <h2>{{ t('usage.byModel') }}</h2>
        <span class="panel-note">{{ t('usage.modelsCount', { n: modelRows.length }) }}</span>
      </div>
      <div v-if="modelRows.length === 0" class="empty">{{ t('usage.empty') }}</div>
      <!-- A table, not a card grid: these are the same six numbers per row, and
           comparing two models should not require scrolling past both cards. -->
      <div v-else class="model-table-wrap">
        <table class="model-table">
          <thead>
            <tr>
              <th scope="col">{{ t('usage.colModel') }}</th>
              <th scope="col" class="num">{{ t('usage.colShare') }}</th>
              <th scope="col" class="num">{{ t('usage.tokens') }}</th>
              <th scope="col" class="num">{{ t('usage.promptTokens') }}</th>
              <th scope="col" class="num">{{ t('usage.completionTokens') }}</th>
              <th scope="col" class="num">{{ t('usage.requestsSuffix') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in modelRows" :key="row.model">
              <td class="cell-model">
                <span class="row-dot" :style="{ background: row.color }" aria-hidden="true" />
                <code>{{ row.model }}</code>
              </td>
              <td class="num">
                <span class="share-cell">
                  <span class="share-track"><span class="share-fill" :style="{ width: share(row.total), background: row.color }" /></span>
                  <b>{{ share(row.total) }}</b>
                </span>
              </td>
              <td class="num"><b>{{ n(row.total) }}</b></td>
              <td class="num">{{ n(row.prompt) }}</td>
              <td class="num">{{ n(row.completion) }}</td>
              <td class="num">{{ n(row.count) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    </template>
  </div>
</template>

<style scoped>

.usage-page {
  height: 100%;
  overflow-y: auto;
  padding: clamp(22px, 3vw, 44px);
  background:
    radial-gradient(1100px 560px at 105% -12%, color-mix(in srgb, var(--md-primary) 10%, transparent), transparent 62%),
    var(--md-surface);
  color: var(--md-on-surface);
}

.hero { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--space-lg); margin-bottom: clamp(18px, 2.4vw, 28px); flex-wrap: wrap; }
/* eyebrow/h1/subtitle text styles come from theme.css (.page-eyebrow / .page-hero). */
.hero-actions { display: flex; gap: 10px; flex-wrap: wrap; }

.banner { padding: 13px 18px; border-radius: var(--md-shape-large-increased); margin-bottom: 14px; font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); }
.banner.err { background: var(--md-error-container); color: var(--md-on-error-container); }
.banner.ok { background: var(--md-success-container); color: var(--md-on-success-container); }

  
  /* page-level .btn sizing lives in theme.css (#app .usage-page .btn). */

.overview { display: grid; grid-template-columns: minmax(min(220px, 100%), 0.9fr) minmax(min(280px, 100%), 1.5fr) minmax(min(200px, 100%), 1fr); gap: var(--space-lg); margin-bottom: var(--space-xl); }
.card {
  background: var(--md-surface-container-lowest, #ffffff);
  border: 1px solid color-mix(in srgb, var(--md-outline-variant) 70%, transparent);
  border-radius: var(--md-shape-xl-increased); padding: 24px; box-shadow: var(--shadow-1);
  animation: up var(--duration-long) var(--ease-spring) both;
}
.donut-card { display: grid; place-items: center; }
.donut { position: relative; width: min(190px, 100%); aspect-ratio: 1; }
.donut svg { width: 100%; height: 100%; transform: rotate(-90deg); }
.donut circle { fill: none; stroke-width: 5; }
.donut-track { stroke: var(--md-surface-container-high); }
.donut-prompt { stroke: var(--md-primary); stroke-linecap: round; transition: stroke-dasharray var(--duration-long) var(--ease-spring); }
.donut-completion { stroke: var(--md-tertiary); stroke-linecap: round; transition: stroke-dasharray var(--duration-long) var(--ease-spring), stroke-dashoffset var(--duration-long) var(--ease-spring); }
.donut-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; text-align: center; }
.donut-center b { font-size: 32px; font-weight: var(--md-type-weight-bold); letter-spacing: -.02em; }
.donut-center span { font-size: 12px; font-weight: var(--md-type-weight-medium); letter-spacing: .05em; text-transform: uppercase; color: var(--md-on-surface-variant); }

.total-card { display: flex; flex-direction: column; gap: 18px; }
.total-head { display: flex; align-items: center; gap: 16px; }
.stat-ic { width: 46px; height: 46px; flex-shrink: 0; border-radius: var(--md-shape-large-increased) var(--md-shape-large-increased) var(--md-shape-large-increased) var(--md-shape-small); display: grid; place-items: center; background: var(--md-primary-container); color: var(--md-on-primary-container); }
.stat-label { font-size: 12px; font-weight: var(--md-type-weight-bold); letter-spacing: .05em; text-transform: uppercase; color: var(--md-on-surface-variant); }
.big { display: block; font-size: clamp(30px, 3.4vw, 42px); font-weight: var(--md-type-weight-bold); letter-spacing: -.03em; line-height: 1.05; }
.compose { display: flex; height: 18px; border-radius: var(--md-shape-full); overflow: hidden; background: var(--md-surface-container-high); }
/* Not `.seg`: that name is a segmented button in the global settings.css and its
   `min-height: 42px` reached these fills through the cascade, so both were drawn 42px tall
   inside an 18px bar with `overflow: hidden` and the bar appeared cut in half.
   `display: block` is explicit because a span is inline, where width and height do not apply. */
.share-fill { display: block; height: 100%; transition: width var(--duration-long) var(--ease-spring); }
.share-fill.prompt { background: linear-gradient(90deg, var(--md-primary), color-mix(in srgb, var(--md-primary) 70%, var(--md-tertiary))); }
.share-fill.completion { background: linear-gradient(90deg, color-mix(in srgb, var(--md-tertiary) 80%, var(--md-primary)), var(--md-tertiary)); }
.legend { display: flex; gap: 20px; flex-wrap: wrap; }
.lg { display: inline-flex; align-items: center; gap: 8px; font-size: var(--font-size-base); color: var(--md-on-surface-variant); }
.lg b { color: var(--md-on-surface); font-weight: var(--md-type-weight-bold); }
.lg small { color: var(--md-on-surface-variant); font-weight: var(--md-type-weight-bold); }
.dot { width: 10px; height: 10px; border-radius: var(--md-shape-full); }
.dot.prompt { background: var(--md-primary); }
.dot.completion { background: var(--md-tertiary); }

.mini-stack { display: grid; grid-template-rows: repeat(3, 1fr); gap: var(--space-lg); }
.mini {
  display: flex; align-items: center; gap: 14px; padding: 18px 20px; border-radius: var(--md-shape-xl);
  background: var(--md-surface-container-low); border: 1px solid color-mix(in srgb, var(--md-outline-variant) 50%, transparent);
  box-shadow: var(--shadow-1); animation: up var(--duration-long) var(--ease-spring) both;
  transition: transform var(--duration-medium) var(--ease-out), box-shadow var(--duration-medium) var(--ease-out);
}
@media (hover: hover) and (pointer: fine) {
  .mini:hover { transform: translateY(-3px); box-shadow: var(--shadow-2); }
}
.mini-ic { width: 40px; height: 40px; flex-shrink: 0; border-radius: var(--md-shape-large) var(--md-shape-large) var(--md-shape-large) var(--md-shape-small); display: grid; place-items: center; background: var(--md-secondary-container); color: var(--md-on-secondary-container); }
.mini b { display: block; font-size: 24px; font-weight: var(--md-type-weight-bold); letter-spacing: -.02em; line-height: 1.1; }
.mini span { font-size: 12px; color: var(--md-on-surface-variant); font-weight: var(--md-type-weight-medium); }
/* The absolute count under the percentage. Without this it renders inline and reads as
   "缓存命中858,496" — the label and a number welded together. */
.mini i { display: block; margin-top: 2px; font-style: normal; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--md-on-surface-variant); opacity: .75; }

.panel {
  background: var(--md-surface-container-lowest, #ffffff);
  border: 1px solid color-mix(in srgb, var(--md-outline-variant) 70%, transparent);
  border-radius: var(--md-shape-xl-increased); padding: clamp(20px, 2.2vw, 28px); margin-bottom: var(--space-lg); box-shadow: var(--shadow-1);
  animation: up var(--duration-long) var(--ease-spring) both;
}
.panel-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; }
.panel-head h2 { font-size: var(--font-size-md); font-weight: var(--md-type-weight-bold); letter-spacing: -.01em; margin: 0; }
.panel-note { font-size: var(--font-size-base); color: var(--md-on-surface-variant); font-weight: var(--md-type-weight-medium); }

.chart { display: flex; flex-direction: column; height: 264px; padding-left: 42px; }
.bars { position: relative; flex: 1; display: flex; align-items: flex-end; gap: 6px; }
.grid { position: absolute; inset: 0; }
.grid span { position: absolute; left: 0; right: 0; border-top: 1px dashed color-mix(in srgb, var(--md-outline-variant) 70%, transparent); }
.grid span i { position: absolute; left: -42px; top: -8px; width: 36px; text-align: right; font-size: 11px; font-style: normal; color: var(--md-on-surface-variant); }
.col { flex: 1; min-width: 0; height: 100%; display: flex; justify-content: center; align-items: flex-end; }
.col-bar {
  width: 100%; max-width: 44px; height: 100%; transform-origin: bottom; border-radius: var(--md-shape-medium) var(--md-shape-medium) var(--md-shape-xs) var(--md-shape-xs);
  background: linear-gradient(180deg, var(--md-primary), color-mix(in srgb, var(--md-primary) 40%, var(--md-surface)));
  transition: transform var(--duration-long) var(--ease-spring), filter var(--duration-short) var(--ease-out);
}
.col:hover .col-bar { filter: brightness(1.1) saturate(1.1); }
.axis { display: flex; gap: 6px; height: 22px; padding-top: 6px; }
.axis span { flex: 1; min-width: 0; text-align: center; font-size: 11px; color: var(--md-on-surface-variant); white-space: nowrap; }

.model-table-wrap { overflow-x: auto; border-radius: var(--md-shape-large-increased); border: 1px solid color-mix(in srgb, var(--md-outline-variant) 45%, transparent); }
.model-table { width: 100%; border-collapse: collapse; font-size: var(--font-size-base); }
.model-table th, .model-table td { padding: 10px 14px; text-align: left; white-space: nowrap; }
.model-table thead th {
  position: sticky; top: 0; z-index: 1;
  font: var(--md-type-weight-bold) 11px/1 var(--font-family); letter-spacing: .05em; text-transform: uppercase;
  color: var(--md-on-surface-variant);
  background: var(--md-surface-container);
  border-bottom: 1px solid var(--md-outline-variant);
}
.model-table tbody tr { border-bottom: 1px solid color-mix(in srgb, var(--md-outline-variant) 40%, transparent); }
.model-table tbody tr:last-child { border-bottom: none; }
@media (hover: hover) and (pointer: fine) {
  .model-table tbody tr:hover { background: color-mix(in srgb, var(--md-primary) 6%, transparent); }
}
.model-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.cell-model { display: flex; align-items: center; gap: 9px; min-width: 180px; }
.cell-model code { font: var(--md-type-weight-bold) 12px/1.35 ui-monospace, monospace; overflow-wrap: anywhere; white-space: normal; }
.row-dot { width: 9px; height: 9px; border-radius: var(--md-shape-xs); flex-shrink: 0; }
.share-cell { display: inline-flex; align-items: center; gap: 8px; justify-content: flex-end; width: 100%; }
.share-cell b { font-variant-numeric: tabular-nums; min-width: 38px; text-align: right; }
.share-track { width: 72px; height: 6px; border-radius: var(--md-shape-full); background: var(--md-surface-container-high); overflow: hidden; }
.share-fill { display: block; height: 100%; border-radius: var(--md-shape-full); transition: width var(--duration-long) var(--ease-spring); }
.empty { padding: var(--space-xl); text-align: center; color: var(--md-on-surface-variant); background: var(--md-surface-container); border-radius: var(--md-shape-large-increased); }

.usage-loading { display: grid; grid-template-columns: minmax(220px, 0.9fr) 1.5fr 1fr; gap: var(--space-lg); margin-bottom: var(--space-xl); }
.skeleton {
  border-radius: var(--md-shape-xl-increased); background: var(--md-surface-container-low); min-height: 180px;
  animation: sk-shimmer 1.4s ease-in-out infinite;
}
.sk-donut { min-height: 220px; }
@keyframes sk-shimmer { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }
@media (max-width: 980px) {
  .usage-loading { grid-template-columns: 1fr 1fr; }
}
@media (max-width: 640px) {
  .usage-loading { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  .skeleton { animation: none; opacity: .7; }
}

@keyframes up { from { opacity: 0; transform: translateY(16px) scale(.985); } to { opacity: 1; transform: none; } }

@media (max-width: 980px) {
  .overview { grid-template-columns: 1fr 1fr; }
  .mini-stack { grid-column: 1 / -1; grid-template-rows: none; grid-template-columns: repeat(3, 1fr); }
}
@media (max-width: 640px) {
  .overview { grid-template-columns: 1fr; }
  .mini-stack { grid-template-columns: 1fr; }
  .chart { height: 200px; padding-left: 34px; }
  .grid span i { left: -34px; width: 28px; }
  .axis span { font-size: 11px; }
}

@media (max-width: 560px) {
  .axis span { font-size: var(--font-size-xs); }
  .axis span:nth-child(even) { visibility: hidden; }
}
</style>
