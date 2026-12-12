<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { apiGet, apiPost, apiPut, streamSSE } from '../api'
import { useConfirm } from '../composables/confirm'

interface LogField {
  [key: string]: unknown
}

interface LogRecord {
  time: string
  level: string
  message: string
  fields?: LogField
  trace_id?: string
  span_id?: string
  source?: string
}

interface SpanEvent {
  unix_nano: number
  name: string
  attrs?: Record<string, string>
}

interface SpanRecord {
  trace_id: string
  span_id: string
  parent_id?: string
  name: string
  kind: string
  start_unix_nano: number
  duration_ns: number
  status: string
  error?: string
  attrs?: Record<string, string>
  events?: SpanEvent[]
}

type Tab = 'logs' | 'traces'

const { t } = useI18n()
const { confirm } = useConfirm()

const tab = ref<Tab>('logs')
const logs = ref<LogRecord[]>([])
const spans = ref<SpanRecord[]>([])
const level = ref('INFO')
const query = ref('')
const follow = ref(true)
const connected = ref(false)
const streamError = ref('')
const busy = ref(false)
const pane = ref<HTMLElement | null>(null)

const MAX_ROWS = 1000

let controller: AbortController | null = null

const LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR']

function levelIndex(name: string): number {
  const i = LEVELS.indexOf(String(name).toUpperCase())
  return i === -1 ? 1 : i
}

const levelClass = (name: string) => String(name || '').toLowerCase()

function fmtTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

function fmtDuration(ns: number): string {
  if (!ns || ns < 0) return '\u2014'
  if (ns < 1_000) return `${ns}ns`
  if (ns < 1_000_000) return `${(ns / 1_000).toFixed(0)}\u00B5s`
  if (ns < 1_000_000_000) return `${(ns / 1_000_000).toFixed(1)}ms`
  return `${(ns / 1_000_000_000).toFixed(2)}s`
}

function parse<T>(raw: string | undefined): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function extraFields(rec: LogRecord): Array<[string, unknown]> {
  if (!rec.fields) return []
  return Object.entries(rec.fields).filter(
    ([key]) => key !== 'time' && key !== 'level' && key !== 'msg' && key !== 'component' && key !== 'trace_id' && key !== 'span',
  )
}

const componentOf = (rec: LogRecord) =>
    rec.fields && typeof rec.fields.component === 'string' ? (rec.fields.component as string) : rec.source || '—'

const minLevelIndex = computed(() => levelIndex(level.value))

const filteredLogs = computed(() => {
  const floor = minLevelIndex.value
  const needle = query.value.trim().toLowerCase()
  return logs.value.filter((rec) => {
    if (levelIndex(rec.level) < floor) return false
    if (!needle) return true
    return (
      rec.message.toLowerCase().includes(needle) ||
      (rec.trace_id || '').includes(needle) ||
      componentOf(rec).toLowerCase().includes(needle) ||
      extraFields(rec).some(([, v]) => String(v).toLowerCase().includes(needle))
    )
  })
})

const filteredSpans = computed(() => {
  const needle = query.value.trim().toLowerCase()
  const list = [...spans.value].reverse()
  if (!needle) return list
  return list.filter(
    (s) =>
      s.name.toLowerCase().includes(needle) ||
      s.trace_id.includes(needle) ||
      (s.error || '').toLowerCase().includes(needle) ||
      Object.entries(s.attrs || {}).some(([, v]) => v.toLowerCase().includes(needle)),
  )
})

const errorCount = computed(() => logs.value.filter((r) => levelIndex(r.level) >= levelIndex('ERROR')).length)

interface TraceNode {
  span: SpanRecord
  depth: number
}

const traceTree = computed<TraceNode[]>(() => {
  const byParent = new Map<string, SpanRecord[]>()
  const roots: SpanRecord[] = []
  const ids = new Set(filteredSpans.value.map((s) => s.span_id))
  for (const span of filteredSpans.value) {
    const parent = span.parent_id && ids.has(span.parent_id) ? span.parent_id : ''
    if (!parent) {
      roots.push(span)
      continue
    }
    const bucket = byParent.get(parent)
    if (bucket) bucket.push(span)
    else byParent.set(parent, [span])
  }
  const out: TraceNode[] = []
  const walk = (span: SpanRecord, depth: number) => {
    out.push({ span, depth })
    for (const child of byParent.get(span.span_id) || []) walk(child, depth + 1)
  }
  for (const root of roots.sort((a, b) => a.start_unix_nano - b.start_unix_nano)) walk(root, 0)
  return out
})

const traceTotals = computed(() => {
  const totals = new Map<string, number>()
  for (const span of spans.value) {
    const current = totals.get(span.trace_id) || 0
    const end = span.start_unix_nano + span.duration_ns
    totals.set(span.trace_id, Math.max(current, end) - Math.min(current || end, span.start_unix_nano))
  }
  return totals
})

function pushLog(rec: LogRecord) {
  logs.value.push(rec)
  if (logs.value.length > MAX_ROWS) logs.value.splice(0, logs.value.length - MAX_ROWS)
  scrollToEnd()
}

function pushSpan(span: SpanRecord) {
  const index = spans.value.findIndex((s) => s.span_id === span.span_id)
  if (index !== -1) spans.value.splice(index, 1)
  spans.value.push(span)
  scrollToEnd()
}

function scrollToEnd() {
  if (!follow.value || tab.value !== 'logs') return
  const el = pane.value
  if (!el) return
  el.scrollTop = el.scrollHeight
}

function onPaneScroll() {
  const el = pane.value
  if (!el) return
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  if (atBottom && !follow.value) follow.value = true
}

async function loadSnapshot() {
  busy.value = true
  try {
    const params = new URLSearchParams({ limit: '500', level: level.value })
    if (query.value.trim()) params.set('q', query.value.trim())
    const [logPage, spanPage] = await Promise.all([
      apiGet<{ level: string; logs: LogRecord[] }>(`/api/console/logs?${params}`),
      apiGet<{ spans: SpanRecord[] }>(`/api/console/spans?limit=500`),
    ])
    if (logPage) {
      level.value = logPage.level || level.value
      logs.value = logPage.logs || []
    }
    if (spanPage) spans.value = spanPage.spans || []
    streamError.value = ''
  } catch (err) {
    streamError.value = String(err)
  } finally {
    busy.value = false
  }
}

// The server closes idle SSE streams; without a reconnect the page keeps
// saying "live" while silently showing a frozen tail.
let streamAttempt = 0
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let manualStop = false

async function openStream() {
  controller?.abort()
  // Each invocation owns its controller; an aborted predecessor that wakes
  // up must not read the NEW controller's state and schedule a second
  // reconnect timer next to this one.
  const myController = new AbortController()
  controller = myController
  const params = new URLSearchParams({ limit: '200', level: level.value })
  if (query.value.trim()) params.set('q', query.value.trim())
  connected.value = false
  try {
    await streamSSE(
      `/api/console/stream?${params}`,
      ({ event, data }) => {
        connected.value = true
        streamError.value = ''
        streamAttempt = 0
        if (event === 'log') {
          const rec = parse<LogRecord>(data)
          if (rec) pushLog(rec)
        } else if (event === 'span') {
          const span = parse<SpanRecord>(data)
          if (span) pushSpan(span)
        } else if (event === 'ready') {
          const ready = parse<{ level: string }>(data)
          if (ready?.level) level.value = ready.level
        }
      },
      myController.signal,
    )
  } catch (err) {
    if (!myController.signal.aborted) streamError.value = String(err)
  } finally {
    if (controller === myController) connected.value = false
  }
  if (manualStop || myController.signal.aborted || controller !== myController) return
  if (reconnectTimer) clearTimeout(reconnectTimer)
  const delay = Math.min(1000 * 2 ** streamAttempt, 30000)
  streamAttempt = Math.min(streamAttempt + 1, 6)
  reconnectTimer = setTimeout(() => { reconnectTimer = null; void openStream() }, delay)
}

function reconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer)
  streamAttempt = 0
  void openStream()
}

async function setLevel(next: string) {
  level.value = next
  try {
    const res = await apiPut<{ level: string }>('/api/console/level', { level: next })
    if (res?.level) level.value = res.level
  } catch (err) {
    streamError.value = String(err)
  }
  await loadSnapshot()
  await openStream()
}

async function clearAll() {
  const ok = await confirm({
    title: t('console.clear'),
    message: t('console.clearConfirm'),
    confirmLabel: t('console.clear'),
    danger: true,
  })
  if (!ok) return
  try {
    await apiPost('/api/console/clear')
    logs.value = []
    spans.value = []
  } catch (err) {
    streamError.value = String(err)
  }
}

function focusTrace(traceId: string) {
  query.value = traceId
  tab.value = 'traces'
}

onMounted(async () => {
  await loadSnapshot()
  await openStream()
  scrollToEnd()
})

onBeforeUnmount(() => {
  manualStop = true
  if (reconnectTimer) clearTimeout(reconnectTimer)
  controller?.abort()
  controller = null
})
</script>

<template>
  <section class="console">
    <header class="page-hero console-hero">
      <div>
        <p class="page-eyebrow">0KAY · CONSOLE</p>
        <h1>{{ t('console.title') }}</h1>
      </div>
    </header>
    <header class="console-bar">
      <div class="tabs" role="tablist" :aria-label="t('console.tabsLabel')">
        <button
          v-for="item in (['logs', 'traces'] as Tab[])"
          :key="item"
          role="tab"
          type="button"
          class="tab"
          :class="{ active: tab === item }"
          :aria-selected="tab === item"
          @click="tab = item"
        >
          {{ t(`console.tab.${item}`) }}
          <span v-if="item === 'logs' && errorCount" class="tab-badge">{{ errorCount }}</span>
        </button>
      </div>

      <div class="controls">
        <div class="field">
          <span class="field-label">{{ t('console.level') }}</span>
          <div class="levels" role="group" :aria-label="t('console.level')">
            <button
              v-for="name in LEVELS"
              :key="name"
              type="button"
              class="level"
              :class="{ active: level === name }"
              :aria-pressed="level === name"
              @click="setLevel(name)"
            >{{ name }}</button>
          </div>
        </div>

        <label class="field grow">
          <span class="field-label">{{ t('console.search') }}</span>
          <input
            v-model="query"
            class="input"
            type="search"
            :placeholder="t('console.searchPlaceholder')"
            :aria-label="t('console.search')"
          />
        </label>

        <label class="check">
          <input v-model="follow" type="checkbox" />
          <span>{{ t('console.follow') }}</span>
        </label>

        <button type="button" class="btn" :disabled="busy" @click="loadSnapshot()">
          {{ t('console.refresh') }}
        </button>
        <button type="button" class="btn" @click="clearAll()">{{ t('console.clear') }}</button>

        <span class="status" :class="{ live: connected, dead: !!streamError }">
          <span class="dot" aria-hidden="true"></span>
          {{ streamError ? t('console.disconnected') : connected ? t('console.live') : t('console.connecting') }}
        </span>
      </div>
    </header>

    <p v-if="streamError" class="banner" role="alert">
      <span>{{ t('console.streamError') }}</span>
      <code>{{ streamError }}</code>
      <button type="button" class="btn" @click="reconnect">{{ t('console.reconnect') }}</button>
    </p>

        <Transition name="pane" mode="out-in">
    <div v-if="tab === 'logs'" key="logs" ref="pane" class="pane" role="tabpanel" @scroll.passive="onPaneScroll">
      <p v-if="!filteredLogs.length" class="empty">{{ t('console.noLogs') }}</p>
      <ol v-else class="rows" :aria-label="t('console.tab.logs')">
        <li v-for="(rec, index) in filteredLogs" :key="`${rec.time}-${index}`" class="row" :class="levelClass(rec.level)">
          <time class="ts">{{ fmtTime(rec.time) }}</time>
          <span class="lvl">{{ rec.level }}</span>
          <span class="component">{{ componentOf(rec) }}</span>
          <span class="msg">{{ rec.message }}</span>
          <span v-for="[key, value] in extraFields(rec)" :key="key" class="kv">
            <span class="k">{{ key }}=</span><span class="v">{{ String(value) }}</span>
          </span>
          <button
            v-if="rec.trace_id"
            type="button"
            class="link trace"
            :title="t('console.showTrace')"
            @click="focusTrace(rec.trace_id)"
          >
            {{ rec.trace_id.slice(0, 8) }}
          </button>
        </li>
      </ol>
    </div>

        <div v-else ref="pane" class="pane" role="tabpanel" @scroll.passive="onPaneScroll">
      <p v-if="!filteredSpans.length" class="empty">{{ t('console.noSpans') }}</p>
      <ol v-else class="rows" :aria-label="t('console.tab.traces')">
        <li
          v-for="node in traceTree"
          :key="node.span.span_id"
          class="row span"
          :class="[levelClass(node.span.status), node.span.kind]"
        >
                    <span class="indent" :style="{ width: node.depth * 14 + 'px' }" aria-hidden="true"></span>
          <span class="lvl">{{ node.span.kind }}</span>
          <span class="component">{{ node.span.name }}</span>
          <span class="msg">
            <span v-for="[key, value] in Object.entries(node.span.attrs || {})" :key="key" class="kv">
              <span class="k">{{ key }}=</span><span class="v">{{ value }}</span>
            </span>
            <span v-if="node.span.error" class="err">{{ node.span.error }}</span>
          </span>
          <span v-for="(ev, i) in node.span.events || []" :key="i" class="event" :title="JSON.stringify(ev.attrs || {})">
            {{ ev.name }}
          </span>
          <span class="dur">{{ fmtDuration(node.span.duration_ns) }}</span>
          <button
            type="button"
            class="link trace"
            :title="t('console.totalTrace')"
            @click="focusTrace(node.span.trace_id)"
          >
            {{ fmtDuration(traceTotals.get(node.span.trace_id) || 0) }}
          </button>
        </li>
      </ol>
    </div>
    </Transition>
  </section>
</template>

<style scoped>

.console {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px 24px;
  min-height: 0;
  height: 100%;
  /* Children of a flex column shrink by default: the toolbar and the hero were
     being squashed until their labels overlapped. */
  & > * { flex: 0 0 auto; }
  & > .console-log, & > .log-view { flex: 1 1 auto; min-height: 0; }
  background: var(--md-surface);
  color: var(--md-on-surface);
}

.pane-enter-active { transition: opacity var(--duration-medium) var(--ease-emphasized-decel); }
.pane-leave-active { transition: opacity var(--duration-instant) var(--ease-emphasized-accel); }
.pane-enter-from, .pane-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) {
  .pane-enter-active, .pane-leave-active { transition-duration: 1ms; }
}

.console-hero { margin-bottom: 4px; }
/* The shell's page-title rule carries #app (1,1,0) and beats an unprefixed
   page rule, so the expressive hero silently fell back to 14px. */
/* Display Small emphasized — 36/44, weight 500. */
#app .console .console-hero h1 { font-size: 36px; line-height: 44px; font-weight: var(--md-type-weight-medium); letter-spacing: 0; }

.console-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-md);
  padding: var(--space-md) var(--space-lg);
  border-bottom: 1px solid var(--md-outline-variant);
  background: var(--md-surface-container-low);
  animation: console-bar-in var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce) both;
}
@keyframes console-bar-in {
  from { opacity: 0; transform: translateY(-12px); }
  to { opacity: 1; transform: none; }
}

.tabs {
  display: flex;
  gap: var(--space-xs);
}

.tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 48px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--md-on-surface-variant);
  font: inherit;
  font-size: var(--font-size-base);
  font-weight: var(--md-type-weight-medium);
  cursor: pointer;
  /* Expressive button group: the selected tab springs into a different
     shape, not just a different colour. */
  transition: transform var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    border-radius var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    background-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),
    color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);
}

.tab:hover {
  background: color-mix(in srgb, var(--md-on-surface) 7%, transparent);
}

.tab.active {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  border-radius: var(--md-shape-expressive-tile);
  transform: scale(1.04);
}

.tab:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.tab-badge {
  min-width: 18px;
  padding: 0 5px;
  border-radius: var(--radius-full);
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 11px;
  font-weight: var(--md-type-weight-bold);
  text-align: center;
}

.controls {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-sm);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.field.grow {
  flex: 1;
  min-width: 180px;
}

/* All four levels are visible at once. A <select> hid three of them behind a
   click while the label right above still said "级别" — a filter you cannot
   read is not a filter. Segmented buttons keep the pill language of the tabs. */
.levels {
  display: inline-flex;
  gap: 2px;
  padding: 4px;
  border-radius: var(--md-shape-full);
  background: var(--md-surface-container-high);
}
.level {
  min-height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--md-shape-full);
  background: transparent;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: var(--md-type-weight-medium);
  cursor: pointer;
  transition: border-radius var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    transform var(--md-spring-expressive-default-spatial-dur) var(--md-spring-bounce),
    background-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),
    color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);
}
.level:hover:not(.active) { background: color-mix(in srgb, var(--md-on-surface) 8%, transparent); }
/* Selected levels borrow the emphasized label style and break the pill shape. */
.level.active {
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-weight: var(--md-type-weight-bold);
  border-radius: var(--md-shape-large);
  transform: scale(1.06);
}

.field-label {
  font-size: 11px;
  font-weight: var(--md-type-weight-medium);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--md-on-surface-variant);
}

.input {
  min-height: 48px;
  padding: 0 10px;
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--radius-sm);
  background: var(--md-surface-container-lowest);
  color: inherit;
  font: inherit;
  font-size: var(--font-size-base);
}

.input:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 48px;
  font-size: 12px;
  color: var(--md-on-surface-variant);
  white-space: nowrap;
}

.btn {
  min-height: 48px;
  padding: 0 14px;
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--radius-full);
  background: var(--md-surface-container-lowest);
  color: var(--md-on-surface);
  font: inherit;
  font-size: var(--font-size-base);
  font-weight: var(--md-type-weight-medium);
  cursor: pointer;
  transition: background var(--transition-fast);
}

.btn:hover:not(:disabled) {
  background: var(--md-surface-container-high);
}

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.btn:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  font-size: 12px;
  font-weight: var(--md-type-weight-medium);
  color: var(--md-on-surface-variant);
  white-space: nowrap;
}

.status .dot {
  width: 8px;
  height: 8px;
  border-radius: var(--md-shape-full);
  background: var(--md-outline);
}

.status.live .dot {
  background: var(--md-success);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--md-success) 22%, transparent);
}

.status.dead .dot {
  background: var(--md-error);
}

.banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  margin: 0;
  padding: var(--space-sm) var(--space-lg);
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: var(--font-size-base);
}

.banner code {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane {
  flex: 1;
  min-height: 0;
  overflow: auto;
  /* Contain the log in a tonal sheet with one contrasting corner. */
  border-radius: var(--md-shape-expressive-card);
  background: var(--md-surface-container-low);
  box-shadow: var(--shadow-1);
  padding: 10px 0 14px;
}

.empty {
  padding: var(--space-xl);
  color: var(--md-on-surface-variant);
  font-size: var(--font-size-base);
}

.rows {
  margin: 0;
  padding: 0;
  list-style: none;
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding: 3px var(--space-lg);
  border-bottom: 1px solid color-mix(in srgb, var(--md-outline-variant) 45%, transparent);
}

.row:hover {
  background: color-mix(in srgb, var(--md-on-surface) 4%, transparent);
}

.row::before {
  content: '';
  width: 3px;
  align-self: stretch;
  margin: 1px 0;
  border-radius: var(--md-shape-xs);
  background: var(--md-outline);
}

.row.debug::before { background: var(--md-outline); }
.row.info::before { background: var(--md-primary); }
.row.warn::before { background: var(--md-warning); }
.row.error::before { background: var(--md-error); }
.row.ok::before { background: var(--md-success); }

.ts {
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.lvl {
  min-width: 46px;
  font-weight: var(--md-type-weight-bold);
  color: var(--md-on-surface-variant);
  white-space: nowrap;
}

.row.warn .lvl { color: var(--md-warning); }
.row.error .lvl { color: var(--md-error); }

.component {
  min-width: 96px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  background: var(--md-surface-container-high);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  white-space: nowrap;
}

.msg {
  flex: 1;
  min-width: 200px;
  word-break: break-word;
}

.kv {
  color: var(--md-on-surface-variant);
  white-space: nowrap;
}

.kv .k {
  opacity: 0.7;
}

.kv .v {
  color: var(--md-on-surface);
}

.err {
  color: var(--md-error);
}

.event {
  padding: 0 6px;
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--radius-full);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  white-space: nowrap;
}

.dur {
  margin-left: auto;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.indent {
  flex: none;
}

.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--md-primary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  text-decoration: underline dotted;
}

.link:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

@media (max-width: 720px) {
  .console-bar {
    align-items: stretch;
  }
  .controls {
    flex-direction: column;
    align-items: stretch;
  }
  .component,
  .lvl {
    min-width: 0;
  }
}

#app .console :is(.tab, .btn) { min-height: 48px; border-radius: var(--radius-full); }
#app .console .input { min-height: 48px; border-radius: var(--radius-sm); }
</style>
