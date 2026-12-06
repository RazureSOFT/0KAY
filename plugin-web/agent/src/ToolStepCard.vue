<script setup lang="ts">

// Search results come from external backends (searxng, MCP tools); a poisoned
// source must not turn a result link into javascript: running in the app.
function safeUrl(value: unknown): string {
  const text = String(value ?? '').trim()
  return /^https?:\/\//i.test(text) ? text : ''
}
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { TaskRow } from './store'
import { i18n, uid } from '@0kay/host'

const props = defineProps<{ step: TaskRow; executorId?: string; formatError?: (message?: string) => string }>()
const emit = defineEmits<{ open: [path: string] }>()
const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named ?? {})

const open = ref(false)
const searchOpen = ref(false)
const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null
const bodyId = uid('tool-body')
const searchDialogId = uid('tool-dialog')

const tool = computed(() => (props.step.prompt || '').trim() || 'tool')
const isSearch = computed(() => ['websearch', 'web_search', 'search', 'papersearch', 'apidocsearch', 'apidoc_search'].includes(tool.value))
const searchKind = computed(() => {
  if (tool.value === 'papersearch') return t('agent.tool.paperSearch')
  if (tool.value === 'apidocsearch' || tool.value === 'apidoc_search') return t('agent.tool.apiDocsSearch')
  return t('agent.tool.search')
})

const args = computed<any | null>(() => {
  if (!props.step.args) return null
  try {
    const value = JSON.parse(props.step.args)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch { return null }
})

const payload = computed<any | null>(() => {
  if (!props.step.result) return null
  try { return JSON.parse(props.step.result) } catch { return props.step.result }
})

const inner = computed<any | null>(() => {
  const value = payload.value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (value.data !== undefined && value.data !== null && typeof value.data === 'object' && !Array.isArray(value.data)) return value.data
  if ('success' in value) return null
  return value
})

/**
 * Set when a plugin replaced what the model read.
 *
 * The substitute is what `data`/`result` hold, because the transcript records the
 * post-rewrite result — the model and the panel must not disagree about what a
 * tool said. The tool's own words therefore have to be shown separately, or the
 * panel would quietly pass a plugin's paraphrase off as the tool's output.
 */
const rewritten = computed<{ by: string; raw: string } | null>(() => {
  const value = payload.value
  if (!value || typeof value !== 'object') return null
  const entry = (value as any).rewritten
  if (!entry || typeof entry.by !== 'string') return null
  return { by: entry.by, raw: typeof entry.raw === 'string' ? entry.raw : '' }
})
const showOriginal = ref(false)

const screenshot = computed<{ src: string; width?: number; height?: number; path?: string } | null>(() => {
  const d = inner.value
  if (!d || typeof d.base64 !== 'string' || typeof d.mime !== 'string' || !d.mime.startsWith('image/')) return null
  return { src: `data:${d.mime};base64,${d.base64}`, width: d.width, height: d.height, path: d.path }
})

const producedFiles = computed<string[]>(() => {
  const out: string[] = []
  const add = (value: unknown) => { if (typeof value === 'string' && value && !out.includes(value)) out.push(value) }
  const name = tool.value
  if (name === 'document' || name === 'slides') add(inner.value?.path)
  add(inner.value?.file)
  if (Array.isArray(inner.value?.files)) inner.value.files.forEach((file: any) => add(typeof file === 'string' ? file : file?.path))
  return out
})
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}
const fileName = (value: string) => String(value || '').split(/[\\/]/).pop() || value

async function copyResult() {
  const text = props.step.result || ''
  if (!text) return
  try { await navigator.clipboard.writeText(text) } catch { }
  copied.value = true
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copied.value = false }, 1500)
}

const label = computed(() => {
  switch (tool.value) {
    case 'websearch': case 'web_search': case 'search': return t('agent.tool.search')
    case 'papersearch': return t('agent.tool.paper')
    case 'apidocsearch': case 'apidoc_search': return t('agent.tool.apiDocs')
    case 'bash': return 'Bash'
    case 'write': return t('agent.tool.write')
    case 'edit': case 'apply_patch': return t('agent.tool.edit')
    case 'read': return t('agent.tool.read')
    case 'webfetch': return t('agent.tool.fetch')
    case 'todowrite': return t('agent.tool.todo')
    case 'task': return t('agent.tool.subtask')
    case 'skills_admin': case 'skill': return t('agent.tool.skill')
    case 'computeruse': return t('agent.tool.computer')
    case 'research': return t('agent.tool.research')
    case 'document': return t('agent.tool.document')
    case 'slides': return t('agent.tool.slides')
    case 'browser': return t('agent.tool.browser')
    case 'glob': return t('agent.tool.glob')
    case 'grep': return t('agent.tool.grep')
    case 'mcp': return 'MCP'
    case 'compress_context': return t('agent.tool.compressContext')
    case 'decompress_context': return t('agent.tool.expandContext')
    case 'search_context': return t('agent.tool.searchContext')
    case 'acp_status': return t('agent.tool.status')
    default: return t('agent.tool.tool')
  }
})

const stateName = (value: string) => ({
  pending: t('agent.tool.statePending'),
  running: t('agent.tool.stateRunning'),
  done: t('agent.tool.stateDone'),
  failed: t('agent.tool.stateFailed'),
  cancelled: t('agent.tool.stateCancelled'),
} as Record<string, string>)[value] || value

function countDiff(text: unknown) {
  let added = 0
  let removed = 0
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('---') || line.startsWith('+++')) continue
    if (line.startsWith('+')) added++
    else if (line.startsWith('-')) removed++
  }
  return { added, removed }
}

const diffStat = computed(() => {
  const name = tool.value
  const data = inner.value
  if (!data) return ''
  if (name === 'write') return typeof data.lines === 'number' ? `+${data.lines} ${t('agent.tool.lines')}` : ''
  if (name === 'edit') {
    const { added, removed } = countDiff(data.diff)
    return added || removed ? `+${added} −${removed}` : ''
  }
  if (name === 'apply_patch' && Array.isArray(data.files)) {
    let added = 0
    let removed = 0
    for (const file of data.files) { const part = countDiff(file?.diff); added += part.added; removed += part.removed }
    return added || removed ? `+${added} −${removed}` : ''
  }
  return ''
})

interface DiffLine { kind: 'add' | 'del' | 'hunk' | 'meta' | 'ctx'; oldNo: string; newNo: string; text: string }
interface DiffFile { path: string; lines: DiffLine[] }

function parseDiff(text: string, fallbackPath: string): DiffFile[] {
  const files: DiffFile[] = []
  let current: DiffFile | null = null
  let oldNo = 0
  let newNo = 0
  const push = (line: DiffLine) => { if (!current) { current = { path: fallbackPath, lines: [] }; files.push(current) } current.lines.push(line) }
  for (const raw of String(text || '').split('\n')) {
    if (raw.startsWith('+++ ')) {
      const path = raw.slice(4).split('\t')[0].trim().replace(/^[ab]\//, '')
      current = { path: path === '/dev/null' ? fallbackPath : path, lines: [] }
      files.push(current)
      continue
    }
    if (raw.startsWith('--- ')) continue
    if (raw.startsWith('diff --git')) {
      if (!current) { current = { path: fallbackPath, lines: [] }; files.push(current) }
      continue
    }
    if (raw.startsWith('@@')) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      if (match) { oldNo = parseInt(match[1], 10); newNo = parseInt(match[2], 10) }
      push({ kind: 'hunk', oldNo: '', newNo: '', text: raw })
      continue
    }
    if (/^(index |new file|deleted file|old mode|new mode|similarity |rename |copy )/.test(raw)) {
      push({ kind: 'meta', oldNo: '', newNo: '', text: raw })
      continue
    }
    if (raw.startsWith('+')) { push({ kind: 'add', oldNo: '', newNo: String(newNo++), text: raw.slice(1) }); continue }
    if (raw.startsWith('-')) { push({ kind: 'del', oldNo: String(oldNo++), newNo: '', text: raw.slice(1) }); continue }
    if (raw.startsWith('\\')) { push({ kind: 'meta', oldNo: '', newNo: '', text: raw }); continue }
    push({ kind: 'ctx', oldNo: String(oldNo++), newNo: String(newNo++), text: raw })
  }
  return files
}

const diffFiles = computed<DiffFile[]>(() => {
  const name = tool.value
  const d = inner.value
  const a = args.value
  if (name === 'edit' && d) return parseDiff(String(d.diff || ''), String(a?.filePath || d.path || ''))
  if (name === 'apply_patch') {
    const out: DiffFile[] = []
    if (Array.isArray(d?.files)) {
      for (const file of d.files) {
        const parsed = parseDiff(String(file?.diff || ''), String(file?.path || ''))
        if (parsed.length) out.push(...parsed)
        else out.push({ path: String(file?.path || ''), lines: [] })
      }
      return out
    }
    if (Array.isArray(a?.patches)) {
      const text = a.patches.map((patch: any) => String(patch?.patch ?? patch?.diff ?? patch?.text ?? '')).join('\n')
      return parseDiff(text, '')
    }
    return out
  }
  return []
})

function fileStat(file: DiffFile): string {
  const lines = file.lines || []
  const added = lines.filter((line) => line.kind === 'add').length
  const removed = lines.filter((line) => line.kind === 'del').length
  return added || removed ? `+${added} −${removed}` : ''
}

const summary = computed(() => {
  const name = tool.value
  const a = args.value
  const d = inner.value
  const clip = (text: string, max = 160) => (text || '').length > max ? `${text.slice(0, max)}…` : (text || '')
  if (isSearch.value) {
    const query = clip(String(d?.query ?? a?.query ?? ''))
    const count = Array.isArray(d?.results) ? d.results.length : 0
    return query + (count ? ` · ${count} ${t('agent.tool.results')}` : '')
  }
  if (name === 'bash') {
    const command = clip(String(a?.command ?? ''))
    const exit = d && d.exitCode !== undefined && props.step.state !== 'running' ? ` · ${t('agent.tool.exit')} ${d.exitCode}` : ''
    return command + exit
  }
  if (name === 'webfetch') {
    const url = clip(String(d?.url ?? a?.url ?? ''))
    return url + (d?.status !== undefined && d?.status !== null ? ` · HTTP ${d.status}` : '')
  }
  if (name === 'read' || name === 'write') return clip(String(d?.path ?? a?.filePath ?? ''))
  if (name === 'edit') return clip(String(a?.filePath ?? d?.path ?? ''))
  if (name === 'apply_patch') {
    const files = Array.isArray(a?.patches)
      ? a.patches.map((patch: any) => patch?.filePath).filter(Boolean)
      : Array.isArray(d?.files) ? d.files.map((file: any) => file?.path).filter(Boolean) : []
    return clip(files.join(', '))
  }
  if (name === 'todowrite') {
    const list = Array.isArray(a?.todos) ? a.todos : Array.isArray(d?.todos) ? d.todos : []
    if (!list.length) return clip(String(props.step.args || ''))
    const total = list.length
    const done = list.filter((item: any) => item?.status === 'completed').length
    const running = list.filter((item: any) => item?.status === 'in_progress').length
    return `${total} ${t('agent.tool.items')} · ${t('agent.tool.done')} ${done}${running ? ` · ${t('agent.tool.inProgress')} ${running}` : ''}`
  }
  if (name === 'glob' || name === 'grep') return clip(String(a?.pattern ?? a?.query ?? ''))
  if (name === 'search_context') return clip(String(a?.query ?? a?.q ?? ''))
  if (name === 'research') {
    const action = String(d?.action ?? a?.action ?? '')
    const produced = d?.file || (Array.isArray(d?.files) ? d.files[0] : '') || d?.out || ''
    return clip(`${action}${produced ? ` · ${produced}` : ''}`)
  }
  if (name === 'document' || name === 'slides') return clip(String(d?.path ?? a?.path ?? ''))
  if (name === 'computeruse') {
    const action = String(a?.action ?? d?.action ?? '')
    const position = a && a.x !== undefined ? ` (${a.x}, ${a.y})` : ''
    const dims = d?.width && d?.height ? ` · ${d.width}×${d.height}` : ''
    const count = Array.isArray(d?.windows) ? ` · ${d.windows.length} ${t('agent.tool.windows')}` : ''
    return clip(`${action}${position}${dims}${count}`)
  }
  if (a && Object.keys(a).length) { try { return clip(JSON.stringify(a)) } catch { } }
  return clip(String(props.step.args || ''))
})

const searchText = computed(() => String(inner.value?.query ?? args.value?.query ?? props.step.args ?? ''))

const searchResults = computed<any[]>(() => (Array.isArray(inner.value?.results) ? inner.value.results : []))

const searchFallback = computed(() => {
  if (typeof payload.value === 'string') return payload.value
  if (payload.value === null && props.step.result) return props.step.result
  return ''
})

interface Section { label: string; text: string; mono?: boolean }

const sections = computed<Section[]>(() => {
  const name = tool.value
  const d = inner.value
  if (payload.value?.truncated) {
    const size = Number(payload.value?.bytes) || 0
    return [{ label: '', text: t('agent.tool.truncated', { size: size ? formatBytes(size) : '—' }) }]
  }
  // A tool whose output is files says everything in the action row; rendering a preview as well
  // would repeat it, and the diagram preview laid claim to a fixed-height box for that.
  if (['document', 'slides', 'research', 'diagram'].includes(name) && producedFiles.value.length) return []
  if (name === 'computeruse' && screenshot.value) return []
  if (name === 'bash' && d) {
    if (Array.isArray(d.results)) {
      const out: Section[] = []
      d.results.forEach((entry: any, index: number) => {
        out.push({ label: `[${index + 1}]`, text: String(entry?.command || ''), mono: true })
        if (entry?.stdout) out.push({ label: 'stdout', text: String(entry.stdout), mono: true })
        if (entry?.stderr) out.push({ label: 'stderr', text: String(entry.stderr), mono: true })
        if (!entry?.stdout && !entry?.stderr) out.push({ label: '', text: t('agent.tool.noOutput') })
      })
      return out
    }
    const out: Section[] = []
    if (d.cwd) out.push({ label: t('agent.tool.cwd'), text: String(d.cwd) })
    if (d.stdout) out.push({ label: 'stdout', text: String(d.stdout), mono: true })
    if (d.stderr) out.push({ label: 'stderr', text: String(d.stderr), mono: true })
    if (!d.stdout && !d.stderr) out.push({ label: '', text: t('agent.tool.noOutput') })
    return out
  }
  if (name === 'write' && d) {
    const out: Section[] = [{ label: t('agent.tool.file'), text: String(d.path || '') }]
    out.push({ label: t('agent.tool.content'), text: `${typeof d.lines === 'number' ? d.lines : '—'} ${t('agent.tool.lines')}${d.created ? ` · ${t('agent.tool.created')}` : ''} · ${d.bytes ?? '—'} B` })
    return out
  }
  if (name === 'edit' || name === 'apply_patch') return []
  if (name === 'read' && d) {
    const out: Section[] = [{ label: t('agent.tool.file'), text: String(d.path || '') }]
    out.push({ label: `${t('agent.tool.line')} ${d.offset ?? '—'} ${t('agent.tool.onward')}`, text: String(d.content || ''), mono: true })
    return out
  }
  if (name === 'webfetch' && d) {
    return [
      { label: 'URL', text: String(d.url || '') },
      { label: t('agent.tool.content'), text: String(d.content || ''), mono: true },
    ]
  }
  return []
})

interface Field {
  key: string
  label: string
  kind: 'text' | 'mono' | 'path' | 'paths' | 'list' | 'json'
  text: string
  items?: string[]
}
const HIDDEN_FIELDS = new Set(['base64', 'svg', 'mermaid', 'diff', 'patch', 'patches'])
const isPathLike = (value: string) => /^[A-Za-z]:[\/]/.test(value) || /^\/(?:[\w.-]+\/)+[\w.-]+$/.test(value)
function humanField(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
const fields = computed<Field[]>(() => {
  if (sections.value.length) return []
  const data = inner.value
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const out: Field[] = []
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (HIDDEN_FIELDS.has(key)) continue
    if (value === null || value === undefined || value === '') continue
    if (key === 'path' && producedFiles.value.includes(String(value))) continue
    if (Array.isArray(value)) {
      const items = value.map(item => (typeof item === 'string' ? item : JSON.stringify(item)))
      if (items.length && items.every(item => isPathLike(item))) out.push({ key, label: humanField(key), kind: 'paths', text: '', items })
      else if (value.every(item => typeof item !== 'object' || item === null)) out.push({ key, label: humanField(key), kind: 'list', text: '', items })
      else out.push({ key, label: humanField(key), kind: 'json', text: JSON.stringify(value, null, 2) })
      continue
    }
    if (typeof value === 'object') {
      out.push({ key, label: humanField(key), kind: 'json', text: JSON.stringify(value, null, 2) })
      continue
    }
    const text = String(value)
    if (text.startsWith('data:') && text.length > 200) continue
    const kind: Field['kind'] = isPathLike(text) ? 'path' : text.includes('\n') || text.length > 120 ? 'mono' : 'text'
    out.push({ key, label: humanField(key), kind, text })
  }
  return out
})

function toggle() {
  if (isSearch.value) { searchOpen.value = !searchOpen.value; return }
  open.value = !open.value
}

const headButton = ref<HTMLButtonElement | null>(null)
const searchDialog = ref<HTMLElement | null>(null)
const searchClose = ref<HTMLButtonElement | null>(null)
let searchOpener: HTMLElement | null = null
watch(searchOpen, async (opened) => {
  if (opened) {
    searchOpener = document.activeElement as HTMLElement | null
    await nextTick()
    searchClose.value?.focus()
  } else {
    ;(searchOpener || headButton.value)?.focus()
    searchOpener = null
  }
})
function trapDialogTab(event: KeyboardEvent) {
  if (event.key !== 'Tab' || !searchDialog.value) return
  const focusables = Array.from(searchDialog.value.querySelectorAll<HTMLElement>(
    'a[href],button:not([disabled]),input,select,textarea,[tabindex]:not([tabindex="-1"])',
  )).filter(el => el.offsetParent !== null)
  if (!focusables.length) return
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const current = document.activeElement
  const inside = current instanceof Node && searchDialog.value.contains(current)
  if (event.shiftKey && (current === first || !inside)) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && (current === last || !inside)) { event.preventDefault(); first.focus() }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && searchOpen.value) searchOpen.value = false
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => { window.removeEventListener('keydown', onKeydown); if (copyTimer) clearTimeout(copyTimer) })
</script>

<template>
  <div class="tool-card" :class="{ expanded: open }">
    <button ref="headButton" type="button" class="tool-card-head" :aria-expanded="isSearch ? searchOpen : open" :aria-controls="isSearch ? undefined : bodyId" @click="toggle">
      <span class="tool-dot" :class="step.state">●</span>
      <strong class="tool-kind">{{ label }}</strong>
      <span class="tool-summary">{{ summary }}</span>
      <small v-if="diffStat" class="tool-stat">{{ diffStat }}</small>
      <small class="tool-state">{{ stateName(step.state) }}</small>
      <span class="tool-chevron" aria-hidden="true">▸</span>
    </button>
        <div class="collapse-grid" :class="{ open: open && !isSearch }">
      <div v-if="!isSearch" :id="bodyId" class="tool-card-body" :class="{ open }">
      <div v-if="producedFiles.length || step.result" class="tool-body-actions">
        <button v-for="(file, index) in producedFiles" :key="index" type="button" class="tool-open" :title="file" @click="emit('open', file)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14 3h7v7M21 3l-9 9M5 5h6M5 5v14h14v-6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span class="tool-open-label">{{ t('agent.tool.open') }} · {{ fileName(file) }}</span>
        </button>
        <button type="button" class="tool-copy" :disabled="!step.result" @click="copyResult">{{ copied ? t('agent.tool.copied') : t('agent.tool.copy') }}</button>
      </div>
      <div v-if="rewritten" class="tool-rewrite">
        <div class="tool-rewrite-head">
          <span class="tool-rewrite-badge">{{ t('agent.tool.rewritten', { name: rewritten.by }) }}</span>
          <button v-if="rewritten.raw" type="button" class="tool-rewrite-toggle" :aria-expanded="showOriginal" @click="showOriginal = !showOriginal">
            {{ showOriginal ? t('agent.tool.originalOutput') : t('agent.tool.showOriginal') }}
          </button>
        </div>
        <p class="tool-rewrite-hint">{{ t('agent.tool.rewrittenHint') }}</p>
        <pre v-if="showOriginal && rewritten.raw" class="tool-rewrite-raw">{{ rewritten.raw }}</pre>
      </div>
      <p v-if="step.state === 'running' && !sections.length && !diffFiles.length && !screenshot" class="muted">{{ t('agent.tool.running') }}</p>
      <figure v-if="screenshot" class="tool-shot">
        <img :src="screenshot.src" :alt="t('agent.tool.screenshot')" />
        <figcaption>{{ screenshot.width && screenshot.height ? `${screenshot.width}×${screenshot.height} · ` : '' }}{{ screenshot.path }}</figcaption>
      </figure>
      <div v-if="diffFiles.length" class="diff-wrap">
        <div v-for="(file, fi) in diffFiles" :key="fi" class="diff-file">
          <div class="diff-file-head">
            <span class="diff-file-path" :title="file.path">{{ file.path || '—' }}</span>
            <span v-if="fileStat(file)" class="diff-file-stat">{{ fileStat(file) }}</span>
          </div>
          <div class="diff-body">
            <div v-for="(line, li) in file.lines" :key="li" class="diff-line" :class="line.kind">
              <span class="diff-no">{{ line.oldNo }}</span>
              <span class="diff-no">{{ line.newNo }}</span>
              <span class="diff-sign">{{ line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : '' }}</span>
              <span class="diff-text">{{ line.text }}</span>
            </div>
          </div>
        </div>
      </div>
      <template v-else-if="!screenshot">
        <template v-for="(section, index) in sections" :key="index">
          <small v-if="section.label" class="tool-section-label">{{ section.label }}</small>
          <pre v-if="section.mono">{{ section.text }}</pre>
          <p v-else class="tool-section-text">{{ section.text }}</p>
        </template>
                <dl v-if="fields.length" class="tool-fields">
          <div v-for="field in fields" :key="field.key" class="tool-field">
            <dt>{{ field.label }}</dt>
            <dd>
              <span v-if="(field.kind === 'paths' || field.kind === 'list') && !field.items?.length" class="tool-field-empty">—</span>
              <button v-else-if="field.kind === 'path'" type="button" class="tool-open inline" :title="field.text" @click="emit('open', field.text)">{{ field.text }}</button>
              <div v-else-if="field.kind === 'paths'" class="tool-path-list">
                <button v-for="(item, index) in field.items" :key="index" type="button" class="tool-open inline" :title="item" @click="emit('open', item)">{{ fileName(item) }}</button>
              </div>
              <div v-else-if="field.kind === 'list'" class="tool-chips">
                <span v-for="(item, index) in field.items" :key="index" class="tool-chip">{{ item }}</span>
              </div>
              <pre v-else-if="field.kind === 'mono' || field.kind === 'json'">{{ field.text }}</pre>
              <span v-else class="tool-field-text">{{ field.text }}</span>
            </dd>
          </div>
        </dl>
      </template>
      <p v-if="!sections.length && !fields.length && !diffFiles.length && !screenshot && step.state !== 'running' && !step.error" class="muted">{{ t('agent.tool.completedNoOutput') }}</p>
      <p v-if="step.error" class="tool-error">{{ formatError?.(step.error) || step.error }}</p>
      </div>
    </div>
        <Teleport to="body">
    <div v-if="searchOpen" class="tool-dialog-backdrop" @click.self="searchOpen = false" @keydown="trapDialogTab">
      <section :id="searchDialogId" ref="searchDialog" class="tool-dialog" role="dialog" aria-modal="true" :aria-label="t('agent.tool.searchResults')">
        <header>
          <h4>{{ searchKind }} · {{ searchText }}</h4>
          <button
            ref="searchClose"
            type="button"
            class="tool-dialog-close"
            :aria-label="t('agent.tool.close')"
            :title="t('agent.tool.close')"
            @click="searchOpen = false"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6.4 6.4l11.2 11.2M17.6 6.4L6.4 17.6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
        </header>
        <p v-if="step.state === 'running'" class="muted">{{ t('agent.tool.searching') }}</p>
        <ol v-else-if="searchResults.length" class="tool-search-results">
          <li v-for="(item, index) in searchResults" :key="index">
            <a v-if="safeUrl(item.url)" :href="safeUrl(item.url)" target="_blank" rel="noopener noreferrer">{{ item.title || item.url }}</a>
            <span v-else>{{ item.title || item.url }}</span>
            <p v-if="item.snippet">{{ item.snippet }}</p>
            <small v-if="item.title && item.url">{{ item.url }}</small>
            <span v-if="item.source" class="tool-search-source">{{ item.source }}</span>
          </li>
        </ol>
        <p v-else class="muted">{{ searchFallback || t('agent.tool.noResults') }}</p>
        <p v-if="step.error" class="tool-error">{{ formatError?.(step.error) || step.error }}</p>
      </section>
    </div>
    </Teleport>
  </div>
</template>

<style scoped>
.tool-card{--code-font:ui-monospace,'Cascadia Code','JetBrains Mono',Consolas,'SFMono-Regular',Menlo,monospace;border:1px solid var(--md-outline-variant);border-radius:var(--md-shape-medium);background:var(--md-surface-container-low);margin:5px 0;overflow:hidden;transition:border-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),background-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat)}
/* A border tint, not a lift: a transcript holds dozens of these and they must not ripple
   as the cursor crosses the list. */
.tool-card:hover{border-color:var(--md-outline)}
button.tool-card-head{display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:none;border-radius:var(--md-shape-none);background:transparent;padding:8px 12px;min-height:48px;cursor:pointer;font:var(--md-type-label-small-font)}
/* The state layer, not a full container fill. */
button.tool-card-head:hover{background:color-mix(in srgb,var(--md-on-surface) 6%,transparent)}
/* The demo renders `write` and `edit` as written. An all-caps monospace label at 11px
   reads as a section header rather than the name of a step, so the transform is gone; the
   role's 500 replaces the 700, which was never a real weight. */
.tool-kind{flex-shrink:0;font-weight: var(--md-type-weight-medium);text-transform:none;letter-spacing:0;color:var(--md-on-surface)}
/* Monospace: the `font:` shorthand carries the role and the family is re-applied after it,
   so both the role numbers and the code face hold. */
.tool-summary{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--md-type-body-small-font);font-family:var(--code-font);line-height:16px;font-weight: var(--md-type-weight-regular);color:var(--md-on-surface)}
.tool-stat{flex-shrink:0;font:var(--md-type-label-small-font);line-height:16px;font-weight: var(--md-type-weight-medium);color:var(--md-primary);border:1px solid color-mix(in srgb,var(--md-primary) 30%,transparent);border-radius:var(--md-shape-full);padding:0 7px;background:color-mix(in srgb,var(--md-primary) 10%,transparent)}
.tool-state{flex-shrink:0;font:var(--md-type-label-small-font);line-height:16px;font-weight: var(--md-type-weight-medium);color:var(--md-on-surface-variant);opacity:.85}
.tool-card.expanded .tool-chevron{transform:rotate(90deg)}
.tool-dot{font:var(--md-type-label-small-font)}
.tool-dot.running,.tool-dot.pending{color:var(--md-warning)}
.tool-dot.failed{color:var(--md-error)}
.tool-dot.done{color:var(--md-success)}
.tool-dot.cancelled{color:var(--md-on-surface-variant)}

.tool-dot.running{animation:tool-dot-breathe 2s ease-in-out infinite}
@keyframes tool-dot-breathe{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.8)}}
@media (prefers-reduced-motion: reduce){.tool-dot.running{animation:none}}

.tool-card-body{padding:4px 12px 12px;border-top:1px solid var(--md-outline-variant);display:flex;flex-direction:column;gap:6px;opacity:0;transform:translateY(-4px);transition:opacity var(--duration-medium) var(--ease-out),transform var(--duration-medium) var(--ease-out)}
.tool-card-body.open{opacity:1;transform:none}
.tool-section-label{font:var(--md-type-label-medium-font);text-transform:uppercase;letter-spacing:.06em;color:var(--md-on-surface-variant);margin-top:4px}
.tool-card-body pre{margin:0;max-height:340px;overflow:auto;background:var(--md-surface-container-low);border:1px solid var(--md-outline-variant);border-radius:var(--md-shape-small);padding:8px 10px;font:var(--md-type-label-medium-font);font-family:var(--code-font);line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.tool-shot{margin:0;display:flex;flex-direction:column;gap:6px}
.tool-shot img{width:100%;border-radius:var(--md-shape-medium);border:1px solid var(--md-outline-variant);background:var(--md-surface-container-lowest);display:block}
.tool-shot figcaption{font:var(--md-type-label-medium-font);font-family:var(--code-font);color:var(--md-on-surface-variant);overflow-wrap:anywhere}
.tool-section-text{margin:0;font:var(--md-type-label-medium-font);overflow-wrap:anywhere}
.tool-error{background:var(--md-error-container);color:var(--md-on-error-container);padding:8px 12px;border-radius:var(--md-shape-small);margin:0;font:var(--md-type-label-medium-font);overflow-wrap:anywhere}
.muted{font:var(--md-type-label-medium-font);color:var(--md-on-surface-variant);margin:0}
/* Marked, not accented: a rewrite is a fact to disclose, not a warning to shout. The
   badge is the only place a plugin's name appears in the transcript, so it has to be
   readable without competing with the result itself. */
.tool-rewrite{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:1px solid color-mix(in srgb,var(--md-outline-variant) 55%,transparent);border-radius:var(--md-shape-small);background:var(--md-surface-container)}
.tool-rewrite-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.tool-rewrite-badge{font:var(--md-type-label-small-font);color:var(--md-on-surface-variant);overflow-wrap:anywhere}
#app .workspace .tool-rewrite-toggle,.tool-rewrite-toggle{flex:none;font:var(--md-type-label-small-font);min-height:0;padding:2px 9px;border-radius:var(--md-shape-full);border:1px solid color-mix(in srgb,var(--md-outline-variant) 60%,transparent);background:var(--md-surface-container-low);color:var(--md-on-surface);cursor:pointer}
.tool-rewrite-toggle:hover{background:var(--md-secondary-container)}
.tool-rewrite-hint{margin:0;font:var(--md-type-label-medium-font);line-height:1.5;color:var(--md-on-surface-variant);overflow-wrap:anywhere}
.tool-rewrite-raw{margin:2px 0 0!important;max-height:260px}
.tool-dialog-backdrop{position:fixed;inset:0;background:color-mix(in srgb,var(--md-scrim,#000) 53%,transparent);z-index:var(--z-modal, 4000);display:grid;place-items:center;padding:20px}
.tool-dialog{background:var(--md-surface);color:var(--md-on-surface);border:1px solid var(--md-outline-variant);border-radius:var(--md-shape-large);padding:18px 20px;width:min(680px,100%);max-height:82vh;overflow:auto;display:flex;flex-direction:column;gap:12px}
.tool-dialog header{display:flex;align-items:center;justify-content:space-between;gap:12px}
.tool-dialog h4{margin:0;font:var(--md-type-body-medium-font);overflow-wrap:anywhere;flex:1;min-width:0}
#app .tool-dialog-close,.tool-dialog-close{flex-shrink:0;width:40px;height:40px;min-height:0;padding:0;border:none;border-radius:var(--md-shape-full);background:transparent;color:var(--md-on-surface-variant);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:background var(--transition-fast),color var(--transition-fast)}
#app .tool-dialog-close:hover,.tool-dialog-close:hover{background:color-mix(in srgb, var(--md-on-surface) 8%, transparent);box-shadow:none;filter:none;color:var(--md-on-surface)}
#app .tool-dialog-close:active,.tool-dialog-close:active{background:color-mix(in srgb, var(--md-on-surface) 12%, transparent);border-radius:var(--md-shape-full)}
.tool-search-results{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:14px}
.tool-search-results a{color:var(--md-primary);font:var(--md-type-body-medium-emphasized-font);text-decoration:none}
.tool-search-results a:hover{text-decoration:underline}
.tool-search-results p{margin:4px 0 0;font:var(--md-type-label-medium-font);line-height:1.65;color:var(--md-on-surface)}
.tool-search-results small{display:block;margin-top:2px;font:var(--md-type-label-medium-font);color:var(--md-on-surface-variant);overflow-wrap:anywhere}
.tool-search-source{display:inline-block;margin-top:4px;padding:1px 7px;border-radius:var(--md-shape-full);background:var(--md-surface-container);border:1px solid color-mix(in srgb,var(--md-outline-variant) 40%,transparent);font:var(--md-type-label-small-font);color:var(--md-on-surface-variant)}
.tool-body-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.tool-body-actions button{font:var(--md-type-label-medium-font);display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:5px 10px;border-radius:var(--md-shape-full);border:1px solid color-mix(in srgb,var(--md-outline-variant) 50%,transparent);background:var(--md-surface-container-low);color:var(--md-on-surface);cursor:pointer;overflow:hidden;transition:background-color 160ms}

.tool-open-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tool-body-actions button:hover{background:var(--md-secondary-container)}
.tool-body-actions .tool-copy{margin-left:auto}
.tool-body-actions button svg{flex:none;color:var(--md-primary)}

/* One definition per element, not two.
 *
 * This file used to declare `.tool-card`, `.tool-card-head`, `.tool-kind`,
 * `.tool-stat` and `.tool-chevron` twice in the same scoped block — once with the
 * older 10px/5px metrics, then again with 16px/12px. The second set silently
 * overrode the first, so editing the first had no effect at all, and the two
 * answers to "how tall is the header" lived side by side. The values below are the
 * second set, which is what the app actually rendered; the duplicated earlier
 * declarations are gone.
 */
.tool-chevron{width:22px;height:22px;display:inline-grid;place-items:center;border-radius:var(--md-shape-full);background:var(--md-surface-container-high);transition:transform var(--md-spring-expressive-fast-spatial-dur, 366ms) var(--md-spring-bounce, ease-out),background-color 160ms}
.tool-card-body{padding:8px 15px 15px;gap:8px;border-top-color:color-mix(in srgb,var(--md-outline-variant) 40%,transparent)}
.tool-card-body pre{border-radius: var(--md-shape-large);background:var(--md-surface-container-lowest);border-color:color-mix(in srgb,var(--md-outline-variant) 40%,transparent)}
.tool-section-label{font-weight: var(--md-type-weight-bold)}

.diff-wrap{display:flex;flex-direction:column;gap:10px}
.diff-file{border:1px solid color-mix(in srgb,var(--md-outline-variant) 40%,transparent);border-radius: var(--md-shape-large);overflow:hidden;background:var(--md-surface-container-lowest)}
.diff-file-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;background:var(--md-surface-container);font:var(--md-type-label-medium-font)}
.diff-file-path{font-family:var(--code-font);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.diff-file-stat{flex:none;font-family:var(--code-font);color:var(--md-on-surface-variant)}
.diff-body{max-height:360px;overflow:auto;font:var(--md-type-label-medium-font);font-family:var(--code-font);line-height:1.55;padding:4px 0}
.diff-line{display:grid;grid-template-columns:40px 40px 18px 1fr;white-space:pre;min-width:max-content}
.diff-no{text-align:right;padding:0 6px;color:var(--md-on-surface-variant);opacity:.6;user-select:none;font-variant-numeric:tabular-nums}
.diff-sign{text-align:center;user-select:none;opacity:.9}
.diff-text{padding-right:12px}
.diff-line.add{background:color-mix(in srgb,#2ea043 20%,transparent);color:#116329}
.diff-line.del{background:color-mix(in srgb,#cf222e 18%,transparent);color:#82071e}
.diff-line.add .diff-sign{color:#116329;font-weight: var(--md-type-weight-bold)}
.diff-line.del .diff-sign{color:#cf222e;font-weight: var(--md-type-weight-bold)}
.diff-line.hunk{background:var(--md-surface-container);color:var(--md-on-surface-variant)}
.diff-line.meta{color:var(--md-on-surface-variant);opacity:.75}
/* The artifacts are listed, not drawn. Each row is the whole click target, and the name wraps
   rather than truncating: two drawings from one tool often share a prefix, and clipped names
   would make them indistinguishable. */
.tool-fields{display:grid;grid-template-columns:minmax(88px,auto) 1fr;gap:4px 12px;margin:8px 0 0;font:var(--md-type-label-medium-font)}
.tool-field{display:contents}
.tool-fields dt{padding-top:3px;color:var(--md-on-surface-variant);font:var(--md-type-label-small-emphasized-font);letter-spacing:.04em;text-transform:uppercase;white-space:nowrap}
.tool-fields dd{margin:0;min-width:0;overflow-wrap:anywhere}
.tool-field-text{line-height:1.55}
.tool-fields pre{margin:0;max-height:260px}
.tool-path-list,.tool-chips{display:flex;flex-wrap:wrap;gap:5px}
.tool-chip{padding:1px 8px;border-radius:var(--md-shape-full);background:var(--md-surface-container-high);font:var(--md-type-label-medium-font);line-height:1.7}
#app .workspace .tool-open.inline{min-height:0;padding:2px 8px;border-radius:var(--md-shape-xs);background:var(--md-surface-container-high);font:var(--md-type-label-medium-font);color:var(--md-primary);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left}
#app .workspace .tool-open.inline:hover{background:var(--md-secondary-container)}
.tool-field-empty{color:var(--md-on-surface-variant)}
</style>
<style>

html[data-theme="dark"] #app .diff-line.add{color:#7ee787}
html[data-theme="dark"] #app .diff-line.add .diff-sign{color:#7ee787}
html[data-theme="dark"] #app .diff-line.del{color:#ffa198}
html[data-theme="dark"] #app .diff-line.del .diff-sign{color:#ffa198}
</style>
