<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useConfirm } from '../composables/confirm'
import { buildDaySeries, labelStep } from '../composables/usageSeries'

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
const loading = ref(true)
const error = ref('')
const clearMsg = ref('')
let timer: number | undefined

const PALETTE = ['#5944c6', '#9b405e', '#27633e', '#8a5a00', '#1a6fb4', '#7b4bb7', '#0d8a5f', '#b5473c']

/**
 * Whether the numbers may still be at their start values.
 *
 * `#app :is(.card, …)` in theme.css already gives every card a `surface-arrive` entrance
 * with `animation-delay: calc(var(--i) * 45ms)`, but nothing in the app ever set `--i`, so
 * every card arrived at once. This page is the first producer: the four sections below
 * carry `--i` and the page now cascades instead of blinking in.
 */
const ready = ref(false)
let entered = false

const reducedMotion =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false

/**
 * Animate a number from its previous value to the next one.
 *
 * A usage page that jumps from 0 to 13,139,494 tells you nothing about the size of the
 * number; counting up does, and it is the only motion here that carries information rather
 * than decorating the arrival.
 */
function countUp(source: () => number, duration = 780) {
  const shown = ref(reducedMotion ? Number(source()) || 0 : 0)
  let frame = 0
  const run = (target: number) => {
    cancelAnimationFrame(frame)
    if (reducedMotion) {
      shown.value = target
      return
    }
    const from = shown.value
    const start = performance.now()
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / duration)
      // Ease-out cubic: fast at the start, settling on the exact value.
      shown.value = from + (target - from) * (1 - Math.pow(1 - progress, 3))
      if (progress < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }
  watch(() => Number(source()) || 0, run, { immediate: true })
  onUnmounted(() => cancelAnimationFrame(frame))
  return shown
}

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
  const rows = Object.entries(by)
    .map(([model, b], i) => ({ model, ...b, color: PALETTE[i % PALETTE.length] }))
    .sort((a, b) => (b.total || 0) - (a.total || 0))
  const max = Math.max(1, ...rows.map((row) => Number(row.total) || 0))
  return rows.map((row) => ({
    ...row,
    pct: Math.max(1, Math.round(((Number(row.total) || 0) / max) * 100)),
  }))
})

/** 14 days on a phone, 30 on a desktop: 30 columns at 9px each is a barcode, not a chart. */
const narrow = ref(false)
let media: MediaQueryList | undefined
function onMedia(event: MediaQueryListEvent) {
  narrow.value = event.matches
}
const windowDays = computed(() => (narrow.value ? 14 : 30))

const series = computed(() => buildDaySeries(usage.value?.by_day, windowDays.value, new Date()))
const chartDays = computed(() => series.value.points)
const axisStep = computed(() => labelStep(chartDays.value.length))
const maxDay = computed(() => Math.max(1, ...chartDays.value.map((row) => Number(row.total) || 0)))
const peak = computed(() => {
  const best = chartDays.value.reduce<{ day: string; total: number } | null>(
    (acc, row) => (!row.gap && (!acc || row.total > acc.total) ? { day: row.day, total: row.total } : acc),
    null,
  )
  return best && best.total > 0 ? best : null
})
const rangeLabel = computed(() =>
  series.value.first ? `${dayLabel(series.value.first)} – ${dayLabel(series.value.last)}` : '',
)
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
  if (Number.isFinite(reported) && reported > 0) return Math.min(1, reported)
  const prompt = promptTokens.value
  return prompt > 0 ? Math.min(1, cachedTokens.value / prompt) : 0
})
const avgPerRequest = computed(() => {
  const count = Number(usage.value?.request_count || 0)
  return count ? Math.round(total.value / count) : 0
})
const hasData = computed(() => total.value > 0 || modelRows.value.length > 0)

/**
 * The prompt/completion split, as two bars that add up to 100%.
 *
 * Percentages are derived from their own sum rather than from `total_tokens`: if Core's total
 * ever drifts (a failed turn, a hand-edited record) the bars would otherwise not fill the
 * track, which reads as a third, unlabelled slice.
 */
const split = computed(() => {
  const prompt = promptTokens.value
  const completion = completionTokens.value
  const sum = prompt + completion
  const promptPct = sum > 0 ? Math.round((prompt / sum) * 100) : 0
  return [
    { key: 'prompt', label: t('usage.promptTokens'), value: prompt, pct: promptPct },
    { key: 'completion', label: t('usage.completionTokens'), value: completion, pct: sum > 0 ? 100 - promptPct : 0 },
  ]
})

const totalShown = countUp(() => total.value)
const avgShown = countUp(() => avgPerRequest.value, 620)
const requestsShown = countUp(() => Number(usage.value?.request_count || 0), 620)
const sessionsShown = countUp(() => Number(usage.value?.session_count || 0), 620)
const cacheShown = countUp(() => cacheHitRatio.value * 100, 900)
const splitPromptShown = countUp(() => split.value[0].pct, 900)
const splitCompletionShown = countUp(() => split.value[1].pct, 900)

function n(v: number | undefined | null) {
  return Number(v || 0).toLocaleString()
}
function compact(v: number | undefined | null) {
  const value = Number(v || 0)
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`
  return String(value)
}
/** Bars grow from the baseline; a day with a bucket but a small value still gets a sliver. */
function barScale(row: { total: number; gap: boolean }) {
  if (row.gap) return 0
  return Math.max(0.012, (Number(row.total) || 0) / maxDay.value)
}
function dayLabel(day: string) {
  const match = /^\d{4}-(\d{2})-(\d{2})/.exec(day)
  return match ? `${Number(match[1])}/${Number(match[2])}` : day.slice(5)
}
function showAxisLabel(index: number) {
  const total = chartDays.value.length
  return index === total - 1 || index % axisStep.value === 0
}

watch(usage, async (snapshot) => {
  if (!snapshot || entered) return
  entered = true
  if (reducedMotion) {
    ready.value = true
    return
  }
  // One frame at scale 0, then the real heights: without the gap between the two, the bars
  // mount at their final size and the transition has nothing to animate.
  await nextTick()
  requestAnimationFrame(() => { ready.value = true })
})

onMounted(() => {
  if (typeof window.matchMedia === 'function') {
    media = window.matchMedia('(max-width: 720px)')
    narrow.value = media.matches
    media.addEventListener('change', onMedia)
  }
  fetchUsage()
  timer = window.setInterval(() => {
    if (document.hidden) return
    fetchUsage(true)
  }, 15000)
})
onUnmounted(() => {
  if (timer) window.clearInterval(timer)
  media?.removeEventListener('change', onMedia)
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
        <button class="btn btn-tonal" :disabled="loading" @click="fetchUsage()">
          <svg class="ico-refresh" :class="{ spin: loading }" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.4-5.7" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
            <path d="M20 4v5h-5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          {{ t('memory.refresh') }}
        </button>
        <button class="btn btn-danger-tonal" :disabled="loading" @click="clearUsage">{{ t('usage.clear') }}</button>
      </div>
    </header>

    <div v-if="error" class="banner err" role="alert">{{ error }}</div>
    <div v-if="clearMsg" class="banner ok" role="status">{{ clearMsg }}</div>

    <div v-if="loading && !usage" class="usage-loading" aria-hidden="true">
      <div class="sk-row">
        <div class="skeleton"></div>
        <div class="skeleton"></div>
      </div>
      <div class="skeleton sk-chart"></div>
      <div class="skeleton sk-table"></div>
    </div>

    <section v-else-if="usage && !hasData" class="card blank" style="--i: 0">
      <span class="blank-ic" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path d="M4 19V9m5 10V5m5 14v-7m5 7V8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
        </svg>
      </span>
      <p>{{ t('usage.empty') }}</p>
    </section>

    <template v-else-if="usage">
      <section class="summary">
        <article class="card sum-main" style="--i: 0">
          <div class="sum-top">
            <div class="sum-head">
              <span class="kpi-label">{{ t('usage.totalTokens') }}</span>
              <span class="sum-avg">{{ n(Math.round(avgShown)) }} {{ t('usage.tokensPerRequest') }}</span>
            </div>
            <b class="huge">{{ n(Math.round(totalShown)) }}</b>
          </div>

          <div class="split">
            <div v-for="(row, i) in split" :key="row.key" class="split-row">
              <span class="split-name"><i class="dot" :class="row.key" aria-hidden="true" />{{ row.label }}</span>
              <span class="split-track">
                <span
                  class="split-fill"
                  :class="row.key"
                  :style="{ width: `${i === 0 ? splitPromptShown : splitCompletionShown}%` }"
                />
              </span>
              <b class="split-val">{{ n(row.value) }}</b>
              <small class="split-pct">{{ i === 0 ? splitPromptShown.toFixed(0) : splitCompletionShown.toFixed(0) }}%</small>
            </div>
          </div>

          <div class="side-stats">
            <div class="side-stat">
              <b>{{ n(Math.round(requestsShown)) }}</b>
              <span>{{ t('usage.requests') }}</span>
            </div>
            <div class="side-stat">
              <b>{{ n(Math.round(sessionsShown)) }}</b>
              <span>{{ t('usage.sessions') }}</span>
            </div>
          </div>

        </article>

        <article class="card sum-side" style="--i: 1">
          <div class="ring-wrap">
            <svg class="ring" viewBox="0 0 42 42" fill="none" aria-hidden="true">
              <circle class="ring-track" cx="21" cy="21" r="15.9" pathLength="100" />
              <circle class="ring-value" cx="21" cy="21" r="15.9" pathLength="100" :stroke-dasharray="`${cacheShown} 100`" />
            </svg>
            <div class="ring-center">
              <b>{{ cacheShown.toFixed(1) }}%</b>
              <span>{{ t('usage.cacheHit') }}</span>
              <small>{{ n(cachedTokens) }}</small>
            </div>
          </div>
        </article>
      </section>

      <section class="card panel" style="--i: 2">
        <div class="panel-head">
          <h2>{{ t('usage.byDay') }}</h2>
          <span class="panel-note">
            <span class="note-range">{{ rangeLabel }}</span>
            <span v-if="peak">{{ t('usage.peak', { label: dayLabel(peak.day), value: compact(peak.total) }) }}</span>
          </span>
        </div>
        <div class="chart">
          <div class="bars">
            <div class="grid" aria-hidden="true">
              <span v-for="g in gridLines" :key="g" :style="{ bottom: `${g * 100}%` }"><i>{{ compact(maxDay * g) }}</i></span>
            </div>
            <div
              v-for="(d, i) in chartDays"
              :key="d.day"
              class="col"
              :class="{ gap: d.gap, peak: peak && d.day === peak.day }"
            >
              <div
                class="col-bar"
                :style="d.gap ? {} : { transform: `scaleY(${ready ? barScale(d) : 0})`, transitionDelay: `${Math.min(i * 14, 240)}ms` }"
              />
              <div class="col-tip" role="tooltip">
                <b>{{ dayLabel(d.day) }}</b>
                <span v-if="d.gap">{{ t('usage.empty') }}</span>
                <template v-else>
                  <span><em>{{ t('usage.totalTokens') }}</em>{{ n(d.total) }}</span>
                  <span><em>{{ t('usage.promptTokens') }}</em>{{ n(d.prompt) }}</span>
                  <span><em>{{ t('usage.completionTokens') }}</em>{{ n(d.completion) }}</span>
                  <span><em>{{ t('usage.requests') }}</em>{{ n(d.count) }}</span>
                </template>
              </div>
            </div>
          </div>
          <div class="axis">
            <span v-for="(d, i) in chartDays" :key="d.day">{{ showAxisLabel(i) ? dayLabel(d.day) : '' }}</span>
          </div>
        </div>
      </section>

      <section class="card panel" style="--i: 3">
        <div class="panel-head">
          <h2>{{ t('usage.byModel') }}</h2>
          <span class="panel-note">{{ t('usage.modelsCount', { n: modelRows.length }) }}</span>
        </div>
        <!-- A table, not a card grid: these are the same six numbers per row, and
             comparing two models should not require scrolling past both cards. -->
        <div class="model-table-wrap">
          <table class="model-table">
            <colgroup>
              <col />
              <col class="c-share hide-xs" />
              <col class="c-num" />
              <col class="c-num hide-sm" />
              <col class="c-num hide-sm" />
              <col class="c-count" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">{{ t('usage.colModel') }}</th>
                <th scope="col" class="num hide-xs">{{ t('usage.colShare') }}</th>
                <th scope="col" class="num">{{ t('usage.tokens') }}</th>
                <th scope="col" class="num hide-sm">{{ t('usage.promptTokens') }}</th>
                <th scope="col" class="num hide-sm">{{ t('usage.completionTokens') }}</th>
                <th scope="col" class="num">{{ t('usage.requestsSuffix') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, i) in modelRows" :key="row.model" :style="{ '--i': i }">
                <td>
                  <span class="model-cell">
                    <i class="row-dot" :style="{ background: row.color }" aria-hidden="true" />
                    <code>{{ row.model }}</code>
                  </span>
                </td>
                <td class="num hide-xs">
                  <span class="share-cell">
                    <span class="share-track">
                      <span
                        class="share-fill"
                        :style="{ width: ready ? `${row.pct}%` : '0%', background: row.color, transitionDelay: `${Math.min(i * 26, 260)}ms` }"
                      />
                    </span>
                    <b>{{ row.pct }}%</b>
                  </span>
                </td>
                <td class="num strong">{{ n(row.total) }}</td>
                <td class="num hide-sm">{{ n(row.prompt) }}</td>
                <td class="num hide-sm">{{ n(row.completion) }}</td>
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
/* `gap` is not declared by the `#app .usage-page .btn` rule in theme.css, so this survives. */
.hero-actions .btn { gap: 8px; }
.ico-refresh { flex-shrink: 0; }
.ico-refresh.spin { animation: spin 900ms linear infinite; }

.banner { padding: 13px 18px; border-radius: var(--md-shape-large-increased); margin-bottom: 14px; font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); }
.banner.err { background: var(--md-error-container); color: var(--md-on-error-container); }
.banner.ok { background: var(--md-success-container); color: var(--md-on-success-container); }

/* Card surface, radius, shadow and entrance come from `#app :is(.card, …)` in theme.css.
   Only the padding and the row layout belong to this page. */
.card { border: 1px solid color-mix(in srgb, var(--md-outline-variant) 60%, transparent); padding: clamp(18px, 2vw, 26px); }

.summary { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: var(--space-lg); margin-bottom: var(--space-lg); }

.sum-main { display: flex; flex-direction: column; justify-content: space-between; gap: 20px; }
.sum-top { display: flex; flex-direction: column; gap: 4px; }
.sum-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.sum-avg { font-size: var(--font-size-sm); color: var(--md-on-surface-variant); font-variant-numeric: tabular-nums; }
.kpi-label { font-size: var(--font-size-sm); font-weight: var(--md-type-weight-bold); letter-spacing: .08em; text-transform: uppercase; color: var(--md-on-surface-variant); }
.huge { font-size: clamp(30px, 3.6vw, 40px); font-weight: var(--md-type-weight-bold); letter-spacing: -.03em; line-height: 1.02; font-variant-numeric: tabular-nums; }

.split { display: flex; flex-direction: column; gap: 12px; margin-top: auto; }
.split-row { display: grid; grid-template-columns: minmax(64px, 92px) minmax(0, 1fr) minmax(72px, auto) 44px; align-items: center; gap: 12px; }
.split-name { display: inline-flex; align-items: center; gap: 8px; font-size: var(--font-size-base); color: var(--md-on-surface-variant); }
.split-track { height: 10px; border-radius: var(--md-shape-full); background: color-mix(in srgb, var(--md-on-surface) 8%, transparent); overflow: hidden; }
.split-fill { display: block; height: 100%; border-radius: inherit; }
.split-fill.prompt { background: linear-gradient(90deg, var(--md-primary), color-mix(in srgb, var(--md-primary) 62%, var(--md-tertiary))); }
.split-fill.completion { background: linear-gradient(90deg, color-mix(in srgb, var(--md-tertiary) 70%, var(--md-primary)), var(--md-tertiary)); }
.split-val { font-size: var(--font-size-base); font-weight: var(--md-type-weight-bold); text-align: right; font-variant-numeric: tabular-nums; }
.split-pct { font-size: var(--font-size-sm); text-align: right; color: var(--md-on-surface-variant); font-variant-numeric: tabular-nums; }

.dot { width: 10px; height: 10px; flex-shrink: 0; border-radius: var(--md-shape-full); }
.dot.prompt { background: var(--md-primary); }
.dot.completion { background: var(--md-tertiary); }

.sum-side { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; }
.ring-wrap { position: relative; width: min(190px, 70%); aspect-ratio: 1; }
.ring { width: 100%; height: 100%; transform: rotate(-90deg); }
.ring circle { fill: none; stroke-width: 5.2; }
.ring-track { stroke: color-mix(in srgb, var(--md-on-surface) 8%, transparent); }
.ring-value { stroke: var(--md-primary); stroke-linecap: round; }
.ring-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; text-align: center; }
.ring-center b { font-size: var(--font-size-lg); font-weight: var(--md-type-weight-bold); letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.ring-center span { font-size: var(--font-size-sm); color: var(--md-on-surface-variant); }
.ring-center small { font-size: var(--font-size-xs); color: var(--md-on-surface-variant); opacity: .8; font-variant-numeric: tabular-nums; }

.side-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%; }
/* Number left, label right: as a column these two tiles were 250px wide with one short word
   in the corner, which reads as an empty box rather than a figure. */
.side-stat { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; padding: 12px 16px; border-radius: var(--md-shape-large); background: color-mix(in srgb, var(--md-primary) 7%, transparent); }
.side-stat b { font-size: var(--font-size-lg); font-weight: var(--md-type-weight-bold); letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.side-stat span { font-size: var(--font-size-sm); color: var(--md-on-surface-variant); }

.panel { margin-bottom: var(--space-lg); }
.panel-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 18px; flex-wrap: wrap; }
.panel-head h2 { font-size: var(--font-size-md); font-weight: var(--md-type-weight-bold); letter-spacing: -.01em; margin: 0; }
.panel-note { display: inline-flex; align-items: baseline; gap: 10px; font-size: var(--font-size-sm); color: var(--md-on-surface-variant); font-variant-numeric: tabular-nums; }
.note-range { color: var(--md-on-surface-variant); opacity: .85; }

.chart { display: flex; flex-direction: column; height: 282px; padding-left: 46px; }
.bars { position: relative; flex: 1; display: flex; align-items: flex-end; gap: 4px; }
.grid { position: absolute; inset: 0; pointer-events: none; }
.grid span { position: absolute; left: 0; right: 0; border-top: 1px dashed color-mix(in srgb, var(--md-outline-variant) 65%, transparent); }
.grid span i { position: absolute; left: -46px; top: -8px; width: 40px; text-align: right; font-size: var(--font-size-xs); font-style: normal; color: var(--md-on-surface-variant); font-variant-numeric: tabular-nums; }

.col { position: relative; flex: 1; min-width: 0; height: 100%; display: flex; justify-content: center; align-items: flex-end; }
.col-bar {
  width: 100%; max-width: 38px; height: 100%; transform-origin: bottom;
  border-radius: var(--md-shape-small) var(--md-shape-small) var(--md-shape-xs) var(--md-shape-xs);
  background: linear-gradient(180deg, var(--md-primary), color-mix(in srgb, var(--md-primary) 30%, transparent));
  transition: transform 640ms var(--ease-emphasized-decel), filter var(--duration-short) var(--ease-out);
}
/* A day with no bucket gets a dot in the outline colour, not a purple sliver: the previous
   `Math.max(3px, …)` made "nothing ran" and "almost nothing ran" the same picture. The dot is
   narrow on purpose — at full column width thirty of them join into one dashed rule across the
   whole chart, which reads as a second axis. */
.col.gap .col-bar { width: 5px; height: 5px; border-radius: var(--md-shape-full); background: color-mix(in srgb, var(--md-on-surface-variant) 30%, transparent); }
.col.peak .col-bar { background: linear-gradient(180deg, var(--md-primary), var(--md-tertiary)); }
@media (hover: hover) and (pointer: fine) {
  .col:hover .col-bar { filter: brightness(1.09) saturate(1.12); }
}

.col-tip {
  position: absolute; top: -4px; left: 50%; z-index: 3;
  display: flex; flex-direction: column; gap: 2px;
  min-width: 138px; padding: 10px 12px; border-radius: var(--md-shape-large);
  background: var(--md-inverse-surface); color: var(--md-inverse-on-surface);
  font-size: var(--font-size-xs); line-height: 1.5; font-variant-numeric: tabular-nums;
  opacity: 0; pointer-events: none; transform: translate(-50%, 6px);
  transition: opacity var(--duration-short) var(--ease-out), transform var(--duration-medium) var(--ease-out);
  box-shadow: var(--shadow-2);
}
.col-tip b { font-weight: var(--md-type-weight-bold); margin-bottom: 2px; }
.col-tip span { display: flex; justify-content: space-between; gap: 14px; }
.col-tip em { font-style: normal; opacity: .68; }
.col:hover .col-tip, .col:focus-within .col-tip { opacity: 1; transform: translate(-50%, 0); }

/* The baseline the bars stand on. With the empty days reduced to dots the chart lost the rule
   that told the eye where zero is, so it is drawn here, under the bars and above the labels. */
.axis { display: flex; gap: 4px; height: 22px; padding-top: 6px; border-top: 1px solid color-mix(in srgb, var(--md-outline-variant) 70%, transparent); }
.axis span { flex: 1; min-width: 0; text-align: center; font-size: var(--font-size-xs); color: var(--md-on-surface-variant); white-space: nowrap; font-variant-numeric: tabular-nums; }

.model-table-wrap { overflow-x: auto; border-radius: var(--md-shape-large); border: 1px solid color-mix(in srgb, var(--md-outline-variant) 45%, transparent); }
.model-table { width: 100%; border-collapse: collapse; font-size: var(--font-size-base); }
.model-table col.c-share { width: 190px; }
.model-table col.c-num { width: 118px; }
.model-table col.c-count { width: 96px; }
.model-table th, .model-table td { padding: 10px 14px; text-align: left; white-space: nowrap; }
.model-table thead th {
  font: var(--md-type-weight-bold) 11px/1 var(--font-family); letter-spacing: .06em; text-transform: uppercase;
  color: var(--md-on-surface-variant);
  background: color-mix(in srgb, var(--md-on-surface) 4%, transparent);
  border-bottom: 1px solid var(--md-outline-variant);
}
.model-table tbody tr {
  border-bottom: 1px solid color-mix(in srgb, var(--md-outline-variant) 40%, transparent);
  animation: row-in 420ms var(--ease-emphasized-decel) both;
  animation-delay: calc(var(--i, 0) * 30ms);
  transition: background-color var(--duration-short) var(--ease-out);
}
.model-table tbody tr:last-child { border-bottom: none; }
@media (hover: hover) and (pointer: fine) {
  .model-table tbody tr:hover { background: color-mix(in srgb, var(--md-primary) 6%, transparent); }
}
.model-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.model-table .strong { font-weight: var(--md-type-weight-bold); }
/* A floor, not a preference: `overflow-wrap: anywhere` lets the cell shrink to one character
   per line, which is what a phone-width table does to `deepseek/deepseek-v4.1-flash-1017`
   when the other columns claim fixed widths first. */
.model-cell { display: inline-flex; align-items: center; gap: 9px; min-width: 150px; }
.model-cell code { font: var(--md-type-weight-bold) 12px/1.35 ui-monospace, monospace; overflow-wrap: anywhere; white-space: normal; }
.row-dot { width: 9px; height: 9px; flex-shrink: 0; border-radius: var(--md-shape-xs); }
.share-cell { display: inline-flex; align-items: center; justify-content: flex-end; gap: 10px; width: 100%; }
.share-cell b { min-width: 40px; text-align: right; font-variant-numeric: tabular-nums; }
.share-track { width: 84px; height: 6px; border-radius: var(--md-shape-full); background: color-mix(in srgb, var(--md-on-surface) 8%, transparent); overflow: hidden; }
.share-fill { display: block; height: 100%; border-radius: inherit; transition: width 640ms var(--ease-emphasized-decel); }

.blank { display: flex; flex-direction: column; align-items: center; gap: 14px; padding: var(--space-xxl); color: var(--md-on-surface-variant); }
.blank p { margin: 0; font-size: var(--font-size-base); }
.blank-ic { width: 52px; height: 52px; display: grid; place-items: center; border-radius: var(--md-shape-large) var(--md-shape-large) var(--md-shape-large) var(--md-shape-small); background: var(--md-primary-container); color: var(--md-on-primary-container); }

/* Same shape as the loaded page — a two-column summary, then the chart, then the table — so the
   content does not jump when it arrives. */
.usage-loading { display: grid; gap: var(--space-lg); }
.sk-row { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: var(--space-lg); }
.sk-row .skeleton { height: 259px; }
/* One step darker than the card surface: at container-low the blocks were the same tone as
   the page and read as empty space rather than as a placeholder. */
.skeleton { border-radius: var(--md-shape-xl); background: var(--md-surface-container); animation: sk-shimmer 1.4s ease-in-out infinite; }
.sk-chart { height: 300px; }
.sk-table { height: 260px; }

@keyframes spin { to { transform: rotate(360deg); } }
@keyframes row-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@keyframes sk-shimmer { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }

/* The summary keeps two columns down to 720px: above that the page content column is wide
   enough for both, and collapsing earlier left a full-width card holding one small ring. */
@media (max-width: 720px) {
  .summary, .sk-row { grid-template-columns: minmax(0, 1fr); }
  .sk-row .skeleton:last-child { display: none; }
  .hide-sm { display: none; }
  .model-table th, .model-table td { padding: 9px 10px; }
  .model-table col.c-num { width: 96px; }
  /* Four columns of six fit 308px; the share cell gives up its track width rather than
     forcing a sideways scroll on the column a reader came for. */
  .model-table col.c-share { width: 128px; }
  .share-track { width: 52px; }
  .share-cell b { min-width: 34px; }
  .chart { height: 224px; padding-left: 38px; }
  .grid span i { left: -38px; width: 32px; }
  .split-row { grid-template-columns: minmax(56px, 80px) minmax(0, 1fr) auto 40px; gap: 8px; }
  .ring-wrap { width: min(260px, 74%); }
}
/* Three columns fit a 390px phone; four do not, and a table whose last column is sliced
   mid-number reads as broken. The share bar is the one column a reader can infer from the
   sort order, so it is the one that goes. */
@media (max-width: 520px) {
  .hide-xs { display: none; }
  .model-table col.c-num { width: 88px; }
  .model-table col.c-count { width: 76px; }
  .model-cell { min-width: 140px; }
  .axis span { font-size: var(--font-size-xs); }
  .col-tip { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .col-bar, .share-fill, .col-tip { transition: none; }
  .model-table tbody tr, .skeleton, .ico-refresh.spin { animation: none; }
}
</style>
