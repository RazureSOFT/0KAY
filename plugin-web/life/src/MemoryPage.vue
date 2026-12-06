<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { AppSelect, useConfirm, i18n } from '@0kay/host'
import { FLASH_MS, injectStyle, lifeKitCss } from './kit'

const { confirm } = useConfirm()
const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named ?? {})

type Memory = {
  id: string
  content: string
  importance: number
  strength: number
  created_at: string
  last_recalled?: string
  recall_count?: number
  tags: string[]
  tier: string
  scope?: string
  memory_type?: string
  source_kind?: string
}
type Note = { note_id: string; preview: string; bytes: number; scope?: string }
type Reflection = {
  id: string
  session_id: string
  status: string
  statement: string
  risk: string
  created_at: string
  user_text: string
  assistant_text: string
  scope?: string
}

const tab = ref<'memories' | 'notes' | 'reflections'>('memories')
const query = ref('')
const tier = ref('')
const sort = ref('recent')
const offset = ref(0)
const limit = 30
const memories = ref<Memory[]>([])
const total = ref(0)
const stats = ref<any>({ working: 0, shortTerm: { total: 0 }, longTerm: 0, avgStrength: 0 })
const dashboard = ref<any>(null)
const maxTier = computed(() => Math.max(1, dashboard.value?.tiers?.short_term || 0, dashboard.value?.tiers?.long_term || 0))
const maxHist = computed(() => Math.max(1, ...(dashboard.value?.strength_histogram || [1])))
const decayPoints = computed(() => {
  const curve = dashboard.value?.decay_curve || []
  return curve.map((point: any) => `${(point.day / 90 * 200).toFixed(1)},${(60 - point.strength * 60).toFixed(1)}`).join(' ')
})
function barWidth(value: number, max: number) { return `${Math.round((value || 0) / Math.max(1, max) * 100)}%` }
const loading = ref(false)
const error = ref('')
const notice = ref('')
const expanded = ref<string>('')

const notes = ref<Note[]>([])
const noteQuery = ref('')
const noteForm = ref({ title: '', content: '', tags: '' })
const reading = ref<{ note_id: string; content: string; total_lines: number; has_more: boolean; offset: number } | null>(null)

const reflections = ref<Reflection[]>([])
const reflectionStatus = ref('proposed')

const pages = computed(() => Math.max(1, Math.ceil(total.value / limit)))
const page = computed(() => Math.floor(offset.value / limit) + 1)

function pct(value: number) { return `${Math.round(Math.max(0, Math.min(1, value || 0)) * 100)}%` }
function label(tier: string) { return tier === 'long_term' ? t('life.memory.tierLong') : tier === 'short_term' ? t('life.memory.tierShort') : t('life.memory.tierWorking') }
function fmtTime(value?: string) {
  if (!value) return ''
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString()
}
function flash(message: string) { notice.value = message; setTimeout(() => { if (notice.value === message) notice.value = '' }, FLASH_MS) }

async function call(action: string, payload: any) {
  const response = await fetch('/api/life/companion', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, payload }),
  })
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`)
  return response.json().catch(() => ({}))
}

async function loadStats() {
  try {
    const response = await fetch('/api/life/memories?limit=1')
    if (response.ok) {
      const body = await response.json()
      if (body.stats) stats.value = body.stats
    }
  } catch { }
}

async function loadDashboard() {
  try { dashboard.value = await call('memory_dashboard', {}) }
  catch { }
}

async function loadMemories() {
  loading.value = true
  error.value = ''
  try {
    const body = await call('memory_page', { tier: tier.value, query: query.value.trim(), limit, offset: offset.value, sort: sort.value })
    memories.value = body.items || []
    total.value = body.total || 0
  } catch (cause: any) { error.value = cause?.message || t('life.memory.errorReadMemories') }
  finally { loading.value = false }
}

async function loadNotes() {
  loading.value = true
  error.value = ''
  try {
    const body = await call('memory_note_list', { query: noteQuery.value.trim(), limit: 60 })
    notes.value = body.notes || []
  } catch (cause: any) { error.value = cause?.message || t('life.memory.errorReadNotes') }
  finally { loading.value = false }
}

async function loadReflections() {
  loading.value = true
  error.value = ''
  try {
    const body = await call('memory_reflection_list', { status: reflectionStatus.value, limit: 80 })
    reflections.value = body.reflections || []
  } catch (cause: any) { error.value = cause?.message || t('life.memory.errorReadReflections') }
  finally { loading.value = false }
}

function refresh() {
  void loadStats(); void loadDashboard()
  if (tab.value === 'notes') return loadNotes()
  if (tab.value === 'reflections') return loadReflections()
  return loadMemories()
}

async function reinforce(memory: Memory) {
  try { await call('memory_reinforce', { ids: [memory.id] }); flash(t('life.memory.toastReinforced')); await loadMemories() }
  catch (cause: any) { error.value = cause?.message || t('life.memory.errorReinforce') }
}
async function bumpImportance(memory: Memory, delta: number) {
  try { await call('memory_importance', { id: memory.id, delta }); await loadMemories() }
  catch (cause: any) { error.value = cause?.message || t('life.memory.errorAdjust') }
}
async function exportMemories() {
  try {
    const body = await call('memory_export', {})
    const blob = new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `0kay-memory-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
    flash(t('life.memory.toastExported'))
  } catch (cause: any) { error.value = cause?.message || t('life.memory.errorExport') }
}
const importInput = ref<HTMLInputElement | null>(null)
async function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const snapshot = JSON.parse(await file.text())
    const result = await call('memory_import', { snapshot })
    flash(t('life.memory.toastImported', { added: result.imported || 0, skipped: result.skipped || 0 }))
    await loadMemories(); await loadStats()
  } catch (cause: any) { error.value = cause?.message || t('life.memory.errorImport') }
  finally { input.value = '' }
}

async function removeMemory(memory: Memory) {
  const ok = await confirm({
    title: t('life.memory.deleteMemoryTitle'),
    message: t('life.memory.deleteMemoryMessage'),
    confirmLabel: t('life.memory.deleteMemoryConfirm'),
    danger: true,
  })
  if (!ok) return
  try { await call('delete_memory', { id: memory.id }); await loadMemories(); await loadStats() }
  catch (cause: any) { error.value = cause?.message || t('life.memory.errorDelete') }
}

async function clearAll() {
  const first = await confirm({
    title: t('life.memory.clearAll'),
    message: t('life.memory.clearAllMessage'),
    confirmLabel: t('life.memory.clearAll'),
    danger: true,
  })
  if (!first) return
  const second = await confirm({
    title: t('life.memory.clearAllConfirmTitle'),
    message: t('life.memory.clearAllConfirmMessage'),
    confirmLabel: t('life.memory.clearAllConfirm'),
    danger: true,
  })
  if (!second) return
  try { await call('clear_all_memory', {}); await loadMemories(); await loadStats() }
  catch (cause: any) { error.value = cause?.message || t('life.memory.errorClear') }
}

async function createNote() {
  if (!noteForm.value.content.trim() && !noteForm.value.title.trim()) return
  try {
    await call('memory_note_create', {
      title: noteForm.value.title,
      content: noteForm.value.content,
      tags: noteForm.value.tags.split(',').map(t => t.trim()).filter(Boolean),
    })
    noteForm.value = { title: '', content: '', tags: '' }
    flash(t('life.memory.toastNoteSaved')); await loadNotes()
  } catch (cause: any) { error.value = cause?.message || t('life.memory.errorSaveNote') }
}

async function readNote(note: Note, offset = 1) {
  try {
    const body = await call('memory_note_read', { note_id: note.note_id, offset, limit: 400 })
    reading.value = { ...body, offset: body.offset || offset }
  } catch (cause: any) { error.value = cause?.message || t('life.memory.errorReadNote') }
}

async function deleteNote(note: Note) {
  const ok = await confirm({ title: t('life.memory.deleteNoteTitle'), message: t('life.memory.deleteNoteMessage', { id: note.note_id }), confirmLabel: t('life.memory.delete'), danger: true })
  if (!ok) return
  try { await call('memory_note_delete', { note_id: note.note_id }); if (reading.value?.note_id === note.note_id) reading.value = null; await loadNotes() }
  catch (cause: any) { error.value = cause?.message || t('life.memory.errorDeleteNote') }
}

async function reviewReflection(item: Reflection, accept: boolean) {
  try { await call('memory_reflection_review', { id: item.id, accept }); await loadReflections(); await loadStats() }
  catch (cause: any) { error.value = cause?.message || t('life.memory.errorReview') }
}

async function runMaintenance() {
  try { const body = await call('memory_maintenance', {}); flash(t('life.memory.toastMaintained', { count: body.consolidated ?? 0 })); await loadMemories(); await loadStats() }
  catch (cause: any) { error.value = cause?.message || t('life.memory.errorMaintain') }
}

let memorySearchTimer: ReturnType<typeof setTimeout> | null = null
let noteSearchTimer: ReturnType<typeof setTimeout> | null = null
watch(query, () => { offset.value = 0; if (memorySearchTimer) clearTimeout(memorySearchTimer); memorySearchTimer = setTimeout(loadMemories, 250) })
watch([tier, sort], () => { offset.value = 0; loadMemories() })
watch(noteQuery, () => { if (noteSearchTimer) clearTimeout(noteSearchTimer); noteSearchTimer = setTimeout(loadNotes, 250) })
watch(reflectionStatus, loadReflections)
watch(tab, refresh)
onMounted(async () => { await loadMemories(); await loadStats(); await loadDashboard() })

injectStyle('life-plugin-memory-style', lifeKitCss('memory-page'))

const tierOptions = computed(() => [
  { value: '', label: t('life.memory.all') },
  { value: 'short_term', label: t('life.memory.shortTerm') },
  { value: 'long_term', label: t('life.memory.longTerm') },
])
const sortOptions = computed(() => [
  { value: 'recent', label: t('life.memory.sortRecent') },
  { value: 'strength', label: t('life.memory.sortStrength') },
  { value: 'importance', label: t('life.memory.sortImportance') },
  { value: 'recall', label: t('life.memory.sortRecall') },
])
const reflectionStatusOptions = computed(() => [
  { value: 'proposed', label: t('life.memory.statusProposed') },
  { value: 'pending', label: t('life.memory.statusPending') },
  { value: 'applied', label: t('life.memory.statusApplied') },
  { value: 'rejected', label: t('life.memory.statusRejected') },
  { value: '', label: t('life.memory.all') },
])

function noteTitle(note: Note): string {
  const first = (note.preview || '').split('\n').map((s) => s.trim()).find(Boolean)
  return first || t('life.memory.emptyNotePreview')
}
const skeletonCount = 4
</script>

<template>
  <main class="memory-page">
    <header class="page-header">
      <div>
        <p class="eyebrow">L.I.F.E / MEMORY</p>
        <h1>{{ t('life.memory.title') }}</h1>
        <p class="subtitle">{{ t('life.memory.subtitle') }}</p>
      </div>
      <div class="header-actions">
        <button class="btn tonic" :disabled="loading" @click="runMaintenance">{{ t('life.memory.maintain') }}</button>
        <button class="btn tonic" :disabled="loading" @click="refresh">{{ loading ? t('life.memory.loading') : t('life.memory.refresh') }}</button>
      </div>
    </header>

        <p v-if="error" class="banner err">{{ error }}</p>
    <p v-if="notice" class="banner ok">{{ notice }}</p>

    <section class="stat-grid">
      <article class="stat-card">
        <div class="stat-head"><span class="icon-badge tone-1" aria-hidden="true"><svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M12 5a3 3 0 00-3 3v.5A2.5 2.5 0 006.5 11 2.5 2.5 0 008 15.5c.4 1.2 1.5 2 2.9 2H12m0-12.5V18" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span class="stat-label">{{ t('life.memory.tierWorking') }}</span></div>
        <strong class="stat-value">{{ stats.working }}</strong><span class="stat-hint">{{ t('life.memory.workingHint') }}</span>
      </article>
      <article class="stat-card">
        <div class="stat-head"><span class="icon-badge tone-2" aria-hidden="true"><svg width="19" height="19" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="1.7"/><path d="M12 8v4l3 2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></span><span class="stat-label">{{ t('life.memory.tierShort') }}</span></div>
        <strong class="stat-value">{{ stats.shortTerm?.total || 0 }}</strong><span class="stat-hint">{{ t('life.memory.shortHint') }}</span>
      </article>
      <article class="stat-card">
        <div class="stat-head"><span class="icon-badge tone-3" aria-hidden="true"><svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M5 5.5A2.5 2.5 0 017.5 3H19v16H7.5A2.5 2.5 0 005 21.5v-16z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg></span><span class="stat-label">{{ t('life.memory.tierLong') }}</span></div>
        <strong class="stat-value">{{ stats.longTerm || 0 }}</strong><span class="stat-hint">{{ t('life.memory.longHint') }}</span>
      </article>
      <article class="stat-card">
        <div class="stat-head"><span class="icon-badge tone-4" aria-hidden="true"><svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M4 14l4-4 3 3 5-6 4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 19h16" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></span><span class="stat-label">{{ t('life.memory.avgStrength') }}</span></div>
        <strong class="stat-value">{{ pct(stats.avgStrength) }}</strong><span class="stat-hint">{{ t('life.memory.avgStrengthHint') }}</span>
      </article>
    </section>

    <section v-if="dashboard" class="card" style="margin-top:16px">
      <div class="card-head"><h2 class="card-title">{{ t('life.memory.dynamicsTitle') }}</h2>
        <span class="chip muted">RRF k={{ dashboard.rrf_k }}</span></div>
      <div class="dynamics-grid">
        <div>
          <div style="display:flex;align-items:center;gap:10px;margin:6px 0">
            <span style="width:48px;font:var(--md-type-body-small-font);letter-spacing:var(--md-type-body-small-tracking)">{{ t('life.memory.shortTerm') }}</span>
            <div class="dyn-track"><i class="dyn-bar" :style="{ width: barWidth(dashboard.tiers.short_term, maxTier) }"></i></div>
            <b>{{ dashboard.tiers.short_term }}</b>
          </div>
          <div style="display:flex;align-items:center;gap:10px;margin:6px 0">
            <span style="width:48px;font:var(--md-type-body-small-font);letter-spacing:var(--md-type-body-small-tracking)">{{ t('life.memory.longTerm') }}</span>
            <div class="dyn-track"><i class="dyn-bar" :style="{ width: barWidth(dashboard.tiers.long_term, maxTier) }"></i></div>
            <b>{{ dashboard.tiers.long_term }}</b>
          </div>
          <p class="hint">{{ t('life.memory.dynamicsSummary', { avg: pct(dashboard.avg_strength), low: dashboard.low_strength, semantic: dashboard.types?.semantic || 0, episode: dashboard.types?.episode || 0 }) }}</p>
        </div>
        <div>
          <p class="hint">{{ t('life.memory.strengthHistogram') }}</p>
          <div class="dyn-hist">
            <i v-for="(count, index) in dashboard.strength_histogram" :key="index"
               :title="`${index / 10}~${(index + 1) / 10}: ${count}`"
               :style="{ height: barWidth(count, maxHist) }"></i>
          </div>
        </div>
        <div>
          <p class="hint">{{ t('life.memory.decayCurveHint') }}</p>
          <svg viewBox="0 0 200 60" class="dyn-curve" :aria-label="t('life.memory.decayCurveLabel')">
                        <polyline :key="decayPoints" class="decay-line" :points="decayPoints" fill="none" stroke="currentColor" stroke-width="2" pathLength="1" />
          </svg>
        </div>
      </div>
    </section>

    <nav class="tabs">
      <button class="tab" :class="{ active: tab === 'memories' }" @click="tab = 'memories'">{{ t('life.memory.tabMemories') }}</button>
      <button class="tab" :class="{ active: tab === 'notes' }" @click="tab = 'notes'">{{ t('life.memory.tabNotes') }}</button>
      <button class="tab" :class="{ active: tab === 'reflections' }" @click="tab = 'reflections'">{{ t('life.memory.tabReflections') }}</button>
    </nav>

        <Transition name="tab-fade" mode="out-in">
            <div v-if="tab === 'memories'" key="memories" class="tab-body">
      <section class="card toolbar">
        <div class="search-field">
          <svg class="search-icon" width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.8"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          <input v-model="query" :placeholder="t('life.memory.searchMemories')" :aria-label="t('life.memory.searchMemoriesLabel')" />
        </div>
        <label class="fld"><span>{{ t('life.memory.tierLabel') }}</span>
          <AppSelect v-model="tier" :options="tierOptions" :aria-label="t('life.memory.tierLabel')" />
        </label>
        <label class="fld"><span>{{ t('life.memory.sortLabel') }}</span>
          <AppSelect v-model="sort" :options="sortOptions" :aria-label="t('life.memory.sortLabel')" />
        </label>
        <span class="chip muted">{{ t('life.memory.totalPages', { total, page, pages }) }}</span>
        <button class="btn tonic sm" @click="exportMemories">{{ t('life.memory.export') }}</button>
        <button class="btn tonic sm" @click="importInput?.click()">{{ t('life.memory.import') }}</button>
        <input ref="importInput" type="file" accept="application/json,.json" class="hidden-input" @change="onImportFile" />
      </section>

      <section class="memory-list">
        <TransitionGroup name="memory-card">
        <article v-for="memory in memories" :key="memory.id" class="memory-card" :class="{ open: expanded === memory.id }">
          <div class="card-top">
            <span class="chip" :class="'tier-' + (memory.tier === 'long_term' ? 'long' : 'short')">{{ label(memory.tier) }}</span>
            <span v-if="memory.scope && memory.scope !== 'public'" class="chip muted">{{ memory.scope }}</span>
            <span class="chip muted">{{ memory.memory_type || 'knowledge' }}</span>
            <button class="btn-icon danger" :title="t('life.memory.deleteMemory')" :aria-label="t('life.memory.deleteMemory')" @click="removeMemory(memory)"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m-9 0l1 13a1 1 0 001 1h6a1 1 0 001-1l1-13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          </div>
          <p class="memory-content">{{ memory.content }}</p>
          <div v-if="memory.tags?.length" class="tags"><span v-for="tag in memory.tags" :key="tag">#{{ tag }}</span></div>
          <footer class="memory-foot">
            <div class="meter" :title="t('life.memory.importance')"><span>{{ t('life.memory.importance') }}</span><div class="meter-bar"><i :style="{ '--v': pct(memory.importance) }" class="fill-primary"></i></div><b>{{ pct(memory.importance) }}</b></div>
            <div class="meter" :title="t('life.memory.strength')"><span>{{ t('life.memory.strength') }}</span><div class="meter-bar"><i :style="{ '--v': pct(memory.strength) }" class="fill-secondary"></i></div><b>{{ pct(memory.strength) }}</b></div>
            <span class="meter-text">{{ t('life.memory.recallTimes', { count: memory.recall_count || 0 }) }}</span>
          </footer>
                    <div class="detail" :class="{ open: expanded === memory.id }">
            <div class="detail-clip">
              <dl>
                <div><dt>ID</dt><dd><code>{{ memory.id }}</code></dd></div>
                <div><dt>{{ t('life.memory.source') }}</dt><dd>{{ memory.source_kind || 'conversation' }}</dd></div>
                <div><dt>{{ t('life.memory.created') }}</dt><dd>{{ fmtTime(memory.created_at) }}</dd></div>
                <div><dt>{{ t('life.memory.lastRecalled') }}</dt><dd>{{ fmtTime(memory.last_recalled) }}</dd></div>
              </dl>
            </div>
          </div>
          <div class="card-actions">
            <button class="btn sm tonic" @click="expanded = expanded === memory.id ? '' : memory.id">{{ expanded === memory.id ? t('life.memory.collapse') : t('life.memory.details') }}</button>
            <button class="btn sm tonic" @click="bumpImportance(memory, 0.1)">{{ t('life.memory.importanceUp') }}</button>
            <button class="btn sm tonic" @click="bumpImportance(memory, -0.1)">{{ t('life.memory.importanceDown') }}</button>
            <button class="btn sm tonic" @click="reinforce(memory)">{{ t('life.memory.reinforce') }}</button>
          </div>
        </article>
        </TransitionGroup>
                <template v-if="loading && !memories.length">
          <article v-for="i in skeletonCount" :key="'sk' + i" class="memory-card skeleton-card" aria-hidden="true">
            <span class="sk-line w30"></span>
            <span class="sk-line w90"></span>
            <span class="sk-line w75"></span>
            <span class="sk-line w40"></span>
          </article>
        </template>
        <div v-if="!loading && !memories.length" class="empty-state"><p>{{ t('life.memory.emptyMemories') }}</p><p class="hint">{{ t('life.memory.emptyMemoriesHint') }}</p></div>
      </section>

      <div class="pager" v-if="pages > 1">
        <button class="btn sm tonic" :disabled="offset === 0" @click="offset = Math.max(0, offset - limit); loadMemories()">{{ t('life.memory.prevPage') }}</button>
        <span class="chip muted">{{ page }} / {{ pages }}</span>
        <button class="btn sm tonic" :disabled="page >= pages" @click="offset += limit; loadMemories()">{{ t('life.memory.nextPage') }}</button>
      </div>
      </div>

            <div v-else-if="tab === 'notes'" key="notes" class="tab-body">
      <section class="grid-notes">
        <article class="card">
          <div class="card-head"><h2 class="card-title">{{ t('life.memory.newNote') }}</h2></div>
          <form class="stack-form" @submit.prevent="createNote">
            <input v-model="noteForm.title" class="field" :placeholder="t('life.memory.noteTitle')" :aria-label="t('life.memory.noteTitleLabel')" />
            <input v-model="noteForm.tags" class="field" :placeholder="t('life.memory.noteTags')" :aria-label="t('life.memory.noteTagsLabel')" />
            <textarea v-model="noteForm.content" class="field area" :placeholder="t('life.memory.noteContent')" :aria-label="t('life.memory.noteContentLabel')"></textarea>
            <button class="btn filled" type="submit" :disabled="!noteForm.content.trim() && !noteForm.title.trim()">{{ t('life.memory.saveNote') }}</button>
          </form>
        </article>
        <article class="card">
          <div class="card-head"><h2 class="card-title">{{ t('life.memory.noteLibrary') }}</h2><span class="chip muted">{{ notes.length }}</span></div>
          <div class="search-field mini"><input v-model="noteQuery" :placeholder="t('life.memory.searchNotes')" :aria-label="t('life.memory.searchNotesLabel')" /></div>
          <ul class="note-list">
            <li v-for="note in notes" :key="note.note_id" class="note-item">
              <div class="note-main">
                <strong>{{ noteTitle(note) }}</strong>
                <span class="item-meta">{{ note.note_id }} · {{ (note.bytes / 1024).toFixed(1) }} KB</span>
                <span class="chip muted" v-if="note.scope && note.scope !== 'public'">{{ t('life.memory.scopePrefix') }}{{ note.scope }}</span>
              </div>
              <div class="note-actions">
                <button class="btn sm tonic" @click="readNote(note)">{{ t('life.memory.read') }}</button>
                <button class="btn sm danger" :aria-label="t('life.memory.deleteNoteTitle') + ' ' + note.note_id" @click="deleteNote(note)">{{ t('life.memory.delete') }}</button>
              </div>
            </li>
            <li v-if="!notes.length" class="list-empty">{{ t('life.memory.emptyNotes') }}</li>
          </ul>
        </article>
      </section>
      <section v-if="reading" class="card reader">
        <div class="card-head"><h2 class="card-title">{{ reading.note_id }}</h2><button class="btn sm tonic" @click="reading = null">{{ t('life.memory.close') }}</button></div>
        <pre>{{ reading.content }}</pre>
        <div class="pager">
          <button class="btn sm tonic" :disabled="reading.offset <= 1" @click="readNote({ note_id: reading.note_id } as any, Math.max(1, reading.offset - 400))">{{ t('life.memory.prevChunk') }}</button>
          <span class="chip muted">{{ t('life.memory.lines', { count: reading.total_lines }) }}</span>
          <button class="btn sm tonic" :disabled="!reading.has_more" @click="readNote({ note_id: reading.note_id } as any, reading.offset + 400)">{{ t('life.memory.nextChunk') }}</button>
        </div>
      </section>
      </div>

            <div v-else key="reflections" class="tab-body">
      <section class="card toolbar">
        <label class="fld"><span>{{ t('life.memory.statusLabel') }}</span>
          <AppSelect v-model="reflectionStatus" :options="reflectionStatusOptions" :aria-label="t('life.memory.statusLabel')" />
        </label>
        <span class="chip muted">{{ t('life.memory.reflectionCount', { count: reflections.length }) }}</span>
      </section>
      <section class="reflection-list">
        <article v-for="item in reflections" :key="item.id" class="card reflection">
          <div class="card-head">
            <h3 class="card-title">{{ item.statement || t('life.memory.noSummary') }}</h3>
            <span class="chip" :class="item.status === 'applied' ? 'chip-ok' : item.status === 'rejected' ? 'chip-warn' : 'muted'">{{ item.status }}</span>
            <span class="chip muted" v-if="item.scope && item.scope !== 'public'">{{ t('life.memory.scopePrefix') }}{{ item.scope }}</span>
          </div>
          <p class="item-meta">{{ t('life.memory.sourceSession', { session: item.session_id }) }} · {{ fmtTime(item.created_at) }}</p>
          <details>
            <summary>{{ t('life.memory.viewConversation') }}</summary>
            <p class="quote">{{ t('life.memory.userPrefix') }}{{ item.user_text }}</p>
            <p class="quote">{{ t('life.memory.assistantPrefix') }}{{ item.assistant_text }}</p>
          </details>
          <div class="card-actions" v-if="item.status === 'proposed'">
            <button class="btn sm filled" @click="reviewReflection(item, true)">{{ t('life.memory.acceptAsMemory') }}</button>
            <button class="btn sm danger" @click="reviewReflection(item, false)">{{ t('life.memory.reject') }}</button>
          </div>
        </article>
        <div v-if="!reflections.length" class="empty-state"><p>{{ t('life.memory.emptyReflections') }}</p><p class="hint">{{ t('life.memory.emptyReflectionsHint') }}</p></div>
      </section>
      </div>
    </Transition>

        <section class="danger-zone">
      <div class="danger-copy">
        <h2>{{ t('life.memory.dangerTitle') }}</h2>
        <p class="hint">{{ t('life.memory.clearAllHint') }}</p>
      </div>
      <button class="btn danger" :disabled="loading" @click="clearAll">{{ t('life.memory.clearAll') }}</button>
    </section>
  </main>
</template>

<style scoped>
/* ---- Layout skeleton ----
   These class names were used in the template with no rules behind them, so cards
   had no surface, sections no rhythm and the tabs no shape: the page read as one
   long column of text. Only additive rules live here. */
.pcp .card { background: var(--md-surface-container-lowest, #fff); border: 1px solid color-mix(in srgb, var(--md-outline-variant) 60%, transparent); border-radius:var(--md-shape-xl); padding: 22px; box-shadow: 0 1px 2px #0000000a; }
.pcp .section { display: flex; flex-direction: column; gap: 14px; }
.pcp .section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.pcp .section-head h2, .pcp .section-head h3 { margin: 0; font:var(--md-type-title-small-emphasized-font); font-weight: var(--md-type-weight-bold);letter-spacing:var(--md-type-title-small-emphasized-tracking); }
.pcp .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; }
.pcp .grid3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.pcp .panel { display: flex; flex-direction: column; gap: 10px; padding: 16px; border-radius:var(--md-shape-large-increased); background: var(--md-surface-container); }
.pcp .tabs { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.pcp .tab { display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px; border-radius:var(--md-shape-full); border: 1px solid transparent; background: transparent; color: var(--md-on-surface-variant); font:var(--md-type-label-medium-font); font-weight: var(--md-type-weight-medium); cursor: pointer; transition:background var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);letter-spacing:var(--md-type-label-medium-tracking); }
.pcp .tab:hover { background: color-mix(in srgb, var(--md-on-surface) 8%, transparent); }
.pcp .tab.active, .pcp .tab.filled { background: var(--md-primary-container); color: var(--md-on-primary-container); }
.pcp .tab-ic { display: grid; place-items: center; opacity: .85; }
.pcp .head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pcp .switches { display: flex; flex-direction: column; gap: 8px; }
.pcp .preset-row { display: flex; gap: 8px; flex-wrap: wrap; }
.pcp .settings-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.pcp .meta { display: flex; gap: 10px; flex-wrap: wrap; font:var(--md-type-body-small-font); color: var(--md-on-surface-variant);letter-spacing:var(--md-type-body-small-tracking); }
.pcp .desc, .pcp .hint, .pcp .tiny, .pcp .sub-label { font:var(--md-type-body-small-font); color: var(--md-on-surface-variant); line-height: 1.5;letter-spacing:var(--md-type-body-small-tracking); }
.pcp .tiny { font:var(--md-type-label-small-font); opacity: .85;letter-spacing:var(--md-type-label-small-tracking); }
.pcp .empty { padding: 22px; text-align: center; color: var(--md-on-surface-variant); font:var(--md-type-body-small-font); border-radius:var(--md-shape-large); background: var(--md-surface-container);letter-spacing:var(--md-type-body-small-tracking); }
.pcp .feed { display: flex; flex-direction: column; gap: 10px; }
.pcp .i, .pcp .k { font-style: normal; }
.pcp .banner { padding: 10px 14px; border-radius:var(--md-shape-medium); font:var(--md-type-body-small-font); background: var(--md-surface-container);letter-spacing:var(--md-type-body-small-tracking); }
.pcp .banner.err { background: color-mix(in srgb, var(--md-error, #ba1a1a) 14%, transparent); color: var(--md-error, #ba1a1a); }
.pcp .banner.ok { background: color-mix(in srgb, #2e7d52 14%, transparent); color: #2e7d52; }
.pcp .banner.warn { background: color-mix(in srgb, #b26a00 16%, transparent); color: #b26a00; }
.pcp .eyebrow { margin: 0 0 4px; font:var(--md-type-label-small-emphasized-font); font-weight: var(--md-type-weight-bold); letter-spacing: .12em; color: var(--md-primary); }
.pcp .expanded { max-height: none; }
.pcp .settings-grid .sm { max-width: 160px; }
.pcp .wm-routes-col { display: flex; flex-direction: column; gap: 8px; }


.page-header{display:flex;justify-content:space-between;align-items:flex-start;gap:var(--space-lg);margin-bottom:var(--space-xl);flex-wrap:wrap}
.page-header h1{margin:0;font-size:clamp(24px,2.8vw,34px);font-weight: var(--md-type-weight-bold);letter-spacing:-.02em}
.subtitle{margin:6px 0 0;max-width:640px;color:var(--md-on-surface-variant);font:var(--md-type-body-medium-font);line-height:1.55;letter-spacing:var(--md-type-body-medium-tracking)}
.header-actions{display:flex;gap:var(--space-sm);padding-top:20px;flex-shrink:0;flex-wrap:wrap}

.stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:var(--space-lg);margin-bottom:var(--space-lg)}
.stat-card{background:var(--md-surface-container-low);border:1px solid color-mix(in srgb,var(--md-outline-variant) 55%,transparent);border-radius:var(--r-lg);padding:var(--space-lg);box-shadow:var(--shadow-1);display:flex;flex-direction:column;gap:8px;transition:transform var(--spring-spatial),box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat)}
@media (hover: hover) and (pointer: fine){.stat-card:hover{transform:translateY(-2px);box-shadow:var(--shadow-2)}}
.stat-head{display:flex;align-items:center;gap:10px}
.stat-label{font:var(--md-type-body-medium-emphasized-font);font-weight: var(--md-type-weight-medium);color:var(--md-on-surface-variant);letter-spacing:var(--md-type-body-medium-emphasized-tracking)}
.stat-value{font:var(--md-type-title-large-font);font-weight: var(--md-type-weight-bold);letter-spacing:-.02em;line-height:1.1}
.stat-hint{font:var(--md-type-body-small-font);color:var(--md-on-surface-variant);opacity:.85;letter-spacing:var(--md-type-body-small-tracking)}
.icon-badge{width:44px;height:44px;border-radius:var(--md-shape-large) var(--md-shape-large) var(--md-shape-large) var(--md-shape-small);display:grid;place-items:center;flex-shrink:0}
.tone-1{background:var(--md-primary-container);color:var(--md-on-primary-container)}
.tone-2{background:var(--md-secondary-container);color:var(--md-on-secondary-container)}
.tone-3{background:var(--md-tertiary-container);color:var(--md-on-tertiary-container,#4a2230)}
.tone-4{background:var(--md-success-container);color:var(--md-on-success-container,#0d3b1e)}

.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
.card-title{margin:0;font:var(--md-type-title-medium-font);font-weight: var(--md-type-weight-medium);letter-spacing:var(--md-type-title-medium-tracking)}

.toolbar{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap;margin-bottom:var(--space-lg);padding:var(--space-md)}
.search-field{display:flex;align-items:center;gap:10px;flex:1;min-width:220px;height:52px;padding:0 14px;border-radius:var(--md-shape-large);background:var(--md-surface-container-high)}
.search-icon{color:var(--md-on-surface-variant);flex-shrink:0}
.search-field input{flex:1;min-width:0;border:0;background:transparent;outline:none;color:var(--md-on-surface);font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking)}
.search-field input:focus-visible{outline:3px solid var(--md-primary);outline-offset:2px}
.search-field.mini{height:auto;padding:10px 12px;margin-bottom:12px}
#app .memory-page .field.area{height:auto;min-height:120px;padding:12px 14px;resize:vertical;line-height:1.6}

.chip{height:26px;padding:0 11px;border-radius:var(--md-shape-full);font:var(--md-type-label-medium-font);font-weight: var(--md-type-weight-medium);display:inline-flex;align-items:center;gap:6px;background:var(--md-secondary-container);color:var(--md-on-secondary-container);flex-shrink:0;letter-spacing:var(--md-type-label-medium-tracking)}
.chip.muted{background:var(--md-surface-container-high);color:var(--md-on-surface-variant);font-weight: var(--md-type-weight-medium)}
.tier-short{background:var(--md-secondary-container);color:var(--md-on-secondary-container)}
.tier-long{background:var(--md-tertiary-container);color:var(--md-on-tertiary-container,#4a2230)}
.chip-ok{background:var(--md-success-container);color:var(--md-on-success-container,#0d3b1e)}
.chip-warn{background:var(--md-warning-container);color:var(--md-on-warning-container)}

.memory-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(340px,100%),1fr));gap:var(--space-lg)}
.memory-card{background:var(--md-surface-container-low);border:1px solid color-mix(in srgb,var(--md-outline-variant) 55%,transparent);border-radius:var(--r-lg);padding:var(--space-lg);box-shadow:var(--shadow-1);display:flex;flex-direction:column;gap:12px;transition:transform var(--spring-spatial),box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),border-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat)}
@media (hover: hover) and (pointer: fine){.memory-card:hover{transform:translateY(-2px);box-shadow:var(--shadow-2);border-color:color-mix(in srgb,var(--md-primary) 30%,var(--md-outline-variant))}}
.memory-card-enter-active{transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),transform var(--spring-spatial)}
.memory-card-leave-active{transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),transform var(--spring-spatial)}
.memory-card-enter-from{opacity:0;transform:translateY(6px) scale(.98)}
.memory-card-leave-to{opacity:0;transform:scale(.98)}
.memory-card-move{transition:transform var(--spring-spatial)}
@media (prefers-reduced-motion: reduce){.memory-card-enter-active,.memory-card-leave-active,.memory-card-move{transition-duration:1ms}.memory-card-enter-from,.memory-card-leave-to{transform:none}.stat-card:hover,.memory-card:hover{transform:none}}
.card-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.btn-icon{position:relative;width:30px;height:30px;padding:0;border:0;border-radius:var(--md-shape-small);background:transparent;color:var(--md-on-surface-variant);display:grid;place-items:center;cursor:pointer;margin-left:auto}

#app .memory-page .btn-icon{min-height:0}
.btn-icon::after{content:'';position:absolute;top:50%;left:50%;width:44px;height:44px;transform:translate(-50%,-50%)}
.btn-icon.danger:hover{background:var(--md-error-container);color:var(--md-error)}

.memory-content{margin:0;line-height:1.65;font:var(--md-type-body-medium-font);white-space:pre-wrap;overflow-wrap:anywhere;letter-spacing:var(--md-type-body-medium-tracking)}
.tags{display:flex;gap:6px;flex-wrap:wrap}
.tags span{font:var(--md-type-body-small-emphasized-font);font-weight: var(--md-type-weight-medium);color:var(--md-on-primary-container);background:var(--md-primary-container);padding:3px 8px;border-radius:var(--md-shape-full);letter-spacing:var(--md-type-body-small-emphasized-tracking)}
.memory-foot{display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--md-outline-variant)}
.meter{display:flex;align-items:center;gap:7px;font:var(--md-type-body-small-font);color:var(--md-on-surface-variant);letter-spacing:var(--md-type-body-small-tracking)}
.meter-bar{width:56px;height:5px;border-radius:var(--md-shape-full);background:var(--md-surface-container-high);overflow:hidden}
.meter-bar i{display:block;height:100%;width:100%;transform-origin:left;transform:scaleX(var(--v,0%));border-radius:var(--md-shape-full);transition:transform var(--spring-spatial)}
.fill-primary{background:var(--md-primary)}
.fill-secondary{background:var(--md-secondary,#536255)}
.meter-text{margin-left:auto;font:var(--md-type-body-small-font);color:var(--md-on-surface-variant);letter-spacing:var(--md-type-body-small-tracking)}
.detail{display:grid;grid-template-rows:0fr;transition:grid-template-rows var(--spring-spatial)}
.detail.open{grid-template-rows:1fr}
.detail-clip{overflow:hidden;min-height:0;border-top:0 solid transparent}
.detail-clip dl{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:0;font:var(--md-type-body-small-font);padding-top:10px;letter-spacing:var(--md-type-body-small-tracking)}
.detail.open .detail-clip{border-top-width:1px;border-top-style:solid;border-top-color:var(--md-outline-variant)}
.detail dt{color:var(--md-on-surface-variant);font-weight: var(--md-type-weight-medium)}
.detail dd{margin:3px 0 0;overflow-wrap:anywhere}
.detail code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font:var(--md-type-body-small-font);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.card-actions{display:flex;gap:8px;justify-content:flex-end}
.hidden-input{display:none}

.empty-state{padding:56px 24px;text-align:center;background:var(--md-surface-container);border:1px dashed var(--md-outline-variant);border-radius:var(--r-lg);color:var(--md-on-surface-variant)}
.empty-state p{margin:0;font:var(--md-type-body-medium-emphasized-font);font-weight: var(--md-type-weight-medium);color:var(--md-on-surface);letter-spacing:var(--md-type-body-medium-emphasized-tracking)}
.empty-state .hint{margin-top:8px;font:var(--md-type-body-medium-font);font-weight: var(--md-type-weight-regular);opacity:.85;letter-spacing:var(--md-type-body-medium-tracking)}

.pager{display:flex;align-items:center;justify-content:center;gap:14px;margin-top:var(--space-lg)}

.grid-notes{display:grid;grid-template-columns:minmax(0,340px) 1fr;gap:var(--space-lg)}
.stack-form{display:flex;flex-direction:column;gap:10px}
.note-list,.reflection-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.note-item{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid color-mix(in srgb,var(--md-outline-variant) 45%,transparent);border-radius:var(--md-shape-large);background:var(--md-surface-container-low)}
.note-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.note-main strong{font:var(--md-type-body-medium-emphasized-font);font-weight: var(--md-type-weight-medium);overflow-wrap:anywhere;letter-spacing:var(--md-type-body-medium-emphasized-tracking)}
.item-meta{font:var(--md-type-body-small-font);color:var(--md-on-surface-variant);line-height:1.5;overflow-wrap:anywhere;letter-spacing:var(--md-type-body-small-tracking)}
.note-actions{display:flex;gap:6px;flex-shrink:0}
.list-empty{padding:14px;text-align:center;font:var(--md-type-body-medium-font);color:var(--md-on-surface-variant);background:var(--md-surface-container);border-radius:var(--md-shape-medium);border:1px dashed var(--md-outline-variant);letter-spacing:var(--md-type-body-medium-tracking)}
.reader{margin-top:var(--space-lg)}
.reader pre{margin:0;max-height:460px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font:var(--md-type-body-medium-font);line-height:1.7;white-space:pre-wrap;background:var(--md-surface-container);padding:14px 16px;border-radius:var(--md-shape-medium);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.reflection .card-title{font:var(--md-type-body-medium-emphasized-font);font-weight: var(--md-type-weight-medium);letter-spacing:var(--md-type-body-medium-emphasized-tracking)}
.reflection details{margin-top:6px}
.reflection summary{cursor:pointer;font:var(--md-type-body-small-font);color:var(--md-on-surface-variant);letter-spacing:var(--md-type-body-small-tracking)}
.quote{margin:8px 0 0;font:var(--md-type-body-medium-font);line-height:1.6;background:var(--md-surface-container);padding:8px 12px;border-radius:var(--md-shape-small);white-space:pre-wrap;overflow-wrap:anywhere;letter-spacing:var(--md-type-body-medium-tracking)}

@media (prefers-reduced-motion: reduce){.meter-bar i{transition:none}}

.tab-body{min-width:0}
.tab-fade-enter-active{transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat)}
.tab-fade-leave-active{transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat)}
.tab-fade-enter-from,.tab-fade-leave-to{opacity:0}
@media (prefers-reduced-motion: reduce){.tab-fade-enter-active,.tab-fade-leave-active{transition-duration:1ms}}

.dynamics-grid{display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:18px;align-items:end}
@media(max-width:900px){.dynamics-grid{grid-template-columns:1fr}}
.dyn-track{flex:1;height:10px;border-radius:var(--md-shape-full);background:var(--md-surface-container-high);overflow:hidden}
.dyn-bar{display:block;height:100%;border-radius:var(--md-shape-full);background:var(--md-primary);transition:width var(--spring-spatial)}
.dyn-hist{display:flex;align-items:flex-end;gap:3px;height:60px}
.dyn-hist i{flex:1;background:var(--md-primary);border-radius:var(--md-shape-xs) var(--md-shape-xs) var(--md-shape-none) var(--md-shape-none);transition:height var(--spring-spatial)}
.dyn-curve{width:100%;height:60px;color:var(--md-primary);display:block}
.decay-line{stroke-dasharray:1;stroke-dashoffset:1;animation:decay-draw var(--spring-spatial)}
@keyframes decay-draw{to{stroke-dashoffset:0}}
@media (prefers-reduced-motion: reduce){.dyn-bar,.dyn-hist i{transition:none}.decay-line{animation:none;stroke-dashoffset:0}}

.skeleton-card{gap:12px;pointer-events:none}
.sk-line{display:block;height:12px;border-radius:var(--md-shape-small);background:linear-gradient(90deg,var(--md-surface-container-high) 25%,color-mix(in srgb,var(--md-on-surface) 8%,var(--md-surface-container-high)) 45%,var(--md-surface-container-high) 65%);background-size:200% 100%;animation:sk-shimmer 1.4s linear infinite}
.sk-line.w30{width:30%}.sk-line.w40{width:40%}.sk-line.w75{width:75%}.sk-line.w90{width:90%}
@keyframes sk-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion: reduce){.sk-line{animation:none}}

.danger-zone{display:flex;justify-content:space-between;align-items:center;gap:var(--space-lg);flex-wrap:wrap;margin-top:var(--space-xl);padding:var(--space-lg);border:1px solid color-mix(in srgb,var(--md-error,#b3261e) 45%,transparent);border-radius:var(--r-lg);background:color-mix(in srgb,var(--md-error,#b3261e) 5%,transparent)}
.danger-zone h2{margin:0;font:var(--md-type-title-small-emphasized-font);font-weight: var(--md-type-weight-bold);color:var(--md-error,#b3261e);letter-spacing:var(--md-type-title-small-emphasized-tracking)}
.danger-zone .hint{margin:4px 0 0}
.danger-copy{flex:1;min-width:240px}

@media(max-width:900px){.stat-grid{grid-template-columns:repeat(2,1fr)}.grid-notes{grid-template-columns:1fr}}
@media(max-width:640px){.header-actions{padding-top:0}.memory-list{grid-template-columns:1fr}}

/* Remaining semantic hooks: `btn`/`tonic`/`danger` are modifiers on the shared
   button, `fld` marks a field wrapper, `sw` a switch row. */
.pcp .btn { padding: 8px 14px; border-radius:var(--md-shape-medium); font:var(--md-type-label-medium-font); font-weight: var(--md-type-weight-medium);letter-spacing:var(--md-type-label-medium-tracking); }
.pcp .btn.tonic { background: var(--md-secondary-container); color: var(--md-on-secondary-container); }
.pcp .btn.danger { background: color-mix(in srgb, var(--md-error, #ba1a1a) 14%, transparent); color: var(--md-error, #ba1a1a); }
.pcp .fld { display: flex; flex-direction: column; gap: 4px; }
.pcp .sw { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.pcp .pdetails { display: flex; flex-direction: column; gap: 6px; }
.pcp .cognition, .pcp .circadianNow { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }

/* keep page sections from being squashed by the flex column parent */
.pcp .hero, .pcp .section, .pcp .card { flex: 0 0 auto; min-height: fit-content; }
.pcp .hero { overflow: visible; }
/* md3-state-layer */
/* Same semantics as the host .md-state-layer (webui/src/styles/theme.css):
   an overlay at --md-state-hover/-focus/-pressed eased with the flat spring pair.
   ::after, not ::before: these elements already use ::before for decoration. */
.btn-icon{position:relative;isolation:isolate}
.btn-icon::after{content:'';position:absolute;inset:0;border-radius:inherit;background:currentColor;opacity:0;pointer-events:none;transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat)}
.btn-icon:hover::after{opacity:var(--md-state-hover)}
.btn-icon:focus-visible::after{opacity:var(--md-state-focus)}
.btn-icon:focus-visible:hover::after{opacity:calc(var(--md-state-focus) + var(--md-state-hover) * 0.5)}
.btn-icon:active:not(:disabled)::after{opacity:max(var(--md-state-pressed), calc(var(--md-state-focus) * 0.5 + var(--md-state-pressed)))}
@media (prefers-reduced-motion: reduce){.btn-icon::after{transition:none}}
#app .memory-page .btn-icon{min-height:48px;min-width:48px}
</style>
