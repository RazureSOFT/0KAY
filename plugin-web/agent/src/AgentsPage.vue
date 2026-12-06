<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type ComponentPublicInstance } from 'vue'
import { useAgentsStore, type TaskRow, type SteerEntry } from './store'
import MarkdownContent from './MarkdownContent.vue'
import ToolStepCard from './ToolStepCard.vue'
import DirectoryDialog from './DirectoryDialog.vue'
import FileViewer from './FileViewer.vue'
import ModelThinkingPicker from './ModelThinkingPicker.vue'
import GitPanel from './GitPanel.vue'
import { useReconCanvas } from './composables/useReconCanvas'
import { usePlanCard } from './composables/usePlanCard'
import { useSessionList, type WorkspaceRow } from './composables/useSessionList'
import { useTaskDetail, type TaskDetailTab } from './composables/useTaskDetail'
/* MD3 kit. Replaced the hand-written copies of these controls one at a time; see
   docs/AGENT-UI-REWRITE-PLAN.md for why the page had eight implementations of a
   segmented control before. */
import ButtonGroup from './md/ButtonGroup.vue'
import IconButton from './md/IconButton.vue'
import LoadingIndicator from './md/LoadingIndicator.vue'
import Tabs from './md/Tabs.vue'
import { useCraftProject, type CraftDetail } from './composables/useCraftProject'
import { useComposer } from './composables/useComposer'
import ThinkChain from './ThinkChain.vue'
import IntentStrip from './IntentStrip.vue'
import SessionRowActions from './SessionRowActions.vue'
import { grantFullAccess, revokeFullAccess } from './fullAccess'
import ArtifactPreview from './ArtifactPreview.vue'
import { windowMatch, formatTokens, type ContextUsage } from './contextWindow'
import { agentTree, focusChain, laneColors, type LaneColor } from './agentTree'
import { canSend, composerMode, composerPlaceholder, deliveredIds, queuedRows, type QueuedRow } from './composerMode'
import { AppSelect, useConfirm, i18n } from '@0kay/host'
import { locale, syncLocale } from './locale'
import { installHintPositioning } from './hintPositioning'
/* The global (un-scoped) sheet is imported rather than declared as a second, un-scoped
   `<style src>` block. Vue emits `&src=true` for such a block and the style transform then
   resolves `descriptor.styles[1]` through a process-local descriptor cache; when that entry
   is not present the lookup falls back to a one-entry descriptor and the read throws
   "Cannot read properties of undefined (reading 'scoped')". Importing the sheet keeps the
   same cascade position (it still loads un-scoped and after the component styles) without
   going through that path. */
import './styles/agents-page-global.css'
const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named ?? {})
const { confirm } = useConfirm()

const store = useAgentsStore()
const selectedId = ref(localStorage.getItem('0kay.agent.selected') || '')

// The composer's state is declared here, at the top, rather than inside
// `useComposer`. Top-level statements in this file read it — the slash menu
// watches `draft`, the autosize watcher follows it — and a `const` declared
// further down would make every one of those reads a TDZ error at module
// evaluation. Only the behaviour lives in the composable.
const draft = ref('')

/**
 * Drop a suggested prompt into the composer.
 *
 * It writes to `draft` (the textarea's model) instead of sending, so the suggestion is a
 * starting point the user can edit — the demo behaves the same way. Guarded on `draft.value`
 * so a click cannot silently replace something already typed.
 */
function useSuggestion(key: string) {
  if (draft.value.trim()) return
  draft.value = t(`agent.page.${key}`)
}
const attachments = ref<Array<{ name: string; url: string; mime: string; size: number }>>([])
const uploading = ref(false)
const attachError = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
const queuedMessages = ref<string[]>([])
const composerArea = ref<HTMLTextAreaElement | null>(null)

const dockOpen = ref((() => {
  try { const saved = localStorage.getItem('0kay.agent.dock.open'); if (saved === '1' || saved === '0') return saved === '1' } catch { }
  return (window.innerWidth || 1280) > 800
})())
function toggleDock() {
  dockOpen.value = !dockOpen.value
  try { localStorage.setItem('0kay.agent.dock.open', dockOpen.value ? '1' : '0') } catch { }
}
function dismissError() { error.value = ''; store.error = '' }
const search = ref('')
const source = ref('all')

/** Items for the source filter. Same three ids and labels the nav had before. */
/** Items for the manual/recent order toggle. */
const orderModeItems = computed(() => [
  { id: 'manual', label: t('agent.page.manual'), tone: 'ghost' as const },
  { id: 'recent', label: t('agent.page.recent'), tone: 'ghost' as const },
])

const sourceItems = computed(() => [
  { id: 'all', label: t('agent.page.all'), tone: 'ghost' as const },
  { id: 'life', label: t('agent.page.fromLife'), tone: 'ghost' as const },
  { id: 'user', label: t('agent.page.myChats'), tone: 'ghost' as const },
])
const taskKind = ref<'plan' | 'agent' | 'work'>('agent')
const agentSubKind = ref('general')
const agentMode = computed(() => (taskKind.value === 'agent' ? agentSubKind.value : taskKind.value))
const kindChoices = computed(() => [
  { value: 'plan' as const, label: 'Plan', tag: t('agent.page.kindPlanTag'), desc: t('agent.page.kindPlanDesc') },
  { value: 'agent' as const, label: 'Agent', tag: t('agent.page.kindAgentTag'), desc: t('agent.page.kindAgentDesc') },
  { value: 'work' as const, label: 'Work', tag: t('agent.page.kindWorkTag'), desc: t('agent.page.kindWorkDesc') },
])
/** Which kind of assessment a new task is. */
const taskKindChoices = computed(() => [
  { value: 'recon' as const, label: t('agent.page.taskKindRecon'), desc: t('agent.page.taskKindReconDesc') },
  { value: 'engineering' as const, label: t('agent.page.taskKindEngineering'), desc: t('agent.page.taskKindEngineeringDesc') },
  { value: 'craft' as const, label: t('agent.page.taskKindCraft'), desc: t('agent.page.taskKindCraftDesc') },
])
/**
 * ButtonGroup items for the three execution strategies.
 *
 * `kindChoices` above still carries the long descriptions for other callers; this list
 * is what the control itself renders, with the active description shown as a hint line
 * so it is not hidden behind a hover.
 */
const kindChoiceItems = computed(() =>
  kindChoices.value.map((choice) => ({
    id: choice.value,
    label: choice.label,
    tone: 'ghost' as const,
    disabled: busy.value,
  })),
)
const activeKindHint = computed(
  () => kindChoices.value.find((choice) => choice.value === taskKind.value)?.desc || '',
)

const subKindOptions = computed(() => [
  { value: 'general', label: t('agent.page.modeGeneral') },
  { value: 'code', label: t('agent.page.modeCode') },
  { value: 'code_explore', label: t('agent.page.modeCodeExplore') },
  { value: 'research', label: t('agent.page.modeResearch') },
  { value: 'science', label: t('agent.page.modeScience') },
])
const optionsOpen = ref(false)
const executorId = ref('')
const workdir = ref('')
const intensity = ref(50)
function savedIntensity(value:unknown):number {
 const legacy:Record<string,number>={off:0,low:20,medium:50,high:75,max:100}
 if(typeof value==='string'&&value in legacy)return legacy[value]
 const number=Number(value??50);return Number.isFinite(number)?Math.max(0,Math.min(100,number)):50
}
const modelId = ref('MOCR')
const permissionMode = ref('normal')
/**
 * Full access, both halves of it.
 *
 * `permission_mode: 'full_access'` on the request is only a request. The agent stops
 * asking only when the operator's own `always_allow_tools` says `*` as well — see
 * `fullAccessGranted()` in agent/src/agent/agent.ts. Sending the field alone left the
 * shield looking "on" while the first `write` still waited for an approval nobody was
 * watching, which read as the agent hanging. So the switch grants the blanket too, and
 * asks first: this is the one control on the page that can let a model delete files and
 * rewrite settings without another prompt.
 */
const permBusy = ref(false)
const permPending = ref(false)

async function confirmFullAccess(scope: 'session' | 'task'): Promise<boolean> {
  return confirm({
    title: t('agent.page.permWarnTitle'),
    message: scope === 'task'
      ? t('agent.page.permWarnTaskMessage')
      : t('agent.page.permWarnMessage'),
    details: [
      t('agent.page.permWarnDetailWrite'),
      t('agent.page.permWarnDetailExec'),
      t('agent.page.permWarnDetailNetwork'),
      t('agent.page.permWarnDetailSticky'),
    ].map((line) => line),
    confirmLabel: t('agent.page.permWarnConfirm'),
    cancelLabel: t('agent.page.permWarnCancel'),
    danger: true,
  })
}

/** Turn full access on (with the warning) or off again. */
async function togglePermission() {
  if (permBusy.value) return
  if (permissionMode.value === 'full_access') {
    // Going back to normal is not destructive, so it does not warn.
    permissionMode.value = 'normal'
    permBusy.value = true
    try {
      const result = await revokeFullAccess()
      if (!result.ok) error.value = result.error || t('agent.page.permRevokeFailed')
      permPending.value = false
    } finally { permBusy.value = false }
    return
  }
  const accepted = await confirmFullAccess('session')
  if (!accepted) return
  permBusy.value = true
  try {
    const result = await grantFullAccess()
    if (!result.ok) { error.value = result.error || t('agent.page.permGrantFailed'); return }
    permissionMode.value = 'full_access'
    permPending.value = !!result.pending
    // The agent re-reads its settings every 15s; say so rather than let a task started
    // in that window look like the switch did nothing.
    if (result.pending) notifyDone(t('agent.page.permPending'))
  } finally { permBusy.value = false }
}

/**
 * The task form's own permission choice.
 *
 * A task can be created with full access, and that mode sticks to the task. It is still
 * the same blanket underneath — `fullAccessGranted()` is checked per task, but against
 * the one operator setting — so it warns the same way and grants the same thing.
 */
async function chooseTaskPermission(mode: 'normal' | 'full_access') {
  if (permBusy.value) return
  if (mode === 'normal') { newTaskPermission.value = 'normal'; return }
  if (newTaskPermission.value === 'full_access') return
  const accepted = await confirmFullAccess('task')
  if (!accepted) return
  permBusy.value = true
  try {
    const result = await grantFullAccess()
    if (!result.ok) { error.value = result.error || t('agent.page.permGrantFailed'); return }
    newTaskPermission.value = 'full_access'
    if (result.pending) notifyDone(t('agent.page.permPending'))
  } finally { permBusy.value = false }
}
const folderName = ref('')
async function createFolder(name = folderName.value) {
  if(!String(name).trim() || !executor.value || browserBusy.value)return
  browserBusy.value=true;browserError.value=''
  try {const response=await fetch(`/api/agent/workspace?executor_id=${encodeURIComponent(executor.value.plugin_id)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:directory.value.path,name:String(name).trim()})});if(!response.ok)throw new Error(await response.text());const result=await response.json();folderName.value='';await browse(result.path)}
  catch(e:any){browserError.value=e.message}finally{browserBusy.value=false}
}
const models = ref<Array<{ id: string; provider: string; provider_id?: string; provider_name?: string }>>([])
/**
 * The context window of each model, keyed provider-id + model.
 *
 * A model is chosen in this picker, so "how much can it hold" belongs next to the name. The
 * catalogue the picker already loads does carry a `context_window` column, but nothing fills
 * it in (243 of 243 entries here were zero), so the number has to come from the agent, which
 * resolves it at run time. Same key format as the settings panel: the id is part of it
 * because two providers can list the same model name at different sizes.
 */
const modelWindows = ref<Record<string, { window: number; source: string }>>({})
function windowKey(providerId: string, model: string): string {
  return `${providerId}\u0000${model}`
}
const hostOpen = ref(false)
const browserOpen = ref(false)
const browserBusy = ref(false)
const browserError = ref('')
const directory = ref<{path:string;parent:string;roots:string[];directories:Array<{name:string;path:string}>}>({path:'',parent:'',roots:[],directories:[]})
const hostUsage = ref<{cpu_percent:number;memory_percent:number;sampled_at:string}|null>(null)
const compactNotice = ref('')
const compacting = ref(false)
let hostTimer: ReturnType<typeof setInterval> | null = null
let browseRequest = 0
let browserExecutor = ''
let hostFetching = false
const followLatest = ref(true)
function rememberEditor(id = selectedId.value) {
  try { localStorage.setItem(`0kay.agent.editor:${id}`, JSON.stringify({draft:draft.value,mode:agentMode.value,kind:taskKind.value,...options()})) } catch { }
}
function closeBrowser() { browseRequest++;browserOpen.value=false;browserBusy.value=false;workspacePick.value=false;settleBuildPick(null) }
function onEscape(event: KeyboardEvent) {if(event.key==='Escape' && browserOpen.value) closeBrowser()}
const skills = ref<Array<{ name: string; description: string; tags?: string[]; source?: string }>>([])
let skillsLoaded = false
async function fetchSkills() {
  if (skillsLoaded) return
  skillsLoaded = true
  try {
    const response = await fetch('/api/skills')
    const data = await response.json()
    const list = data?.result?.skills ?? data?.skills
    if (Array.isArray(list)) skills.value = list
    else skillsLoaded = false
  } catch { skillsLoaded = false }
}
// Reads `draft`, which is declared near the top of the file.
const slashQuery = computed(() => { const match = /^\/([^\s]*)$/.exec(draft.value); return match ? match[1].toLowerCase() : null })
watch(slashQuery, query => { slashSuppressed.value = false; if (query !== null) void fetchSkills() })

const slashCommands = [{ name: 'compact', description: t('agent.page.slashCompact') }]

const slashItems = computed(() => {
  const query = slashQuery.value
  if (query === null) return [] as Array<{ name: string; description: string }>
  const all = [
    ...slashCommands,
    ...skills.value.map(skill => ({ name: skill.name, description: skill.description || '' })),
  ]
  const seen = new Set<string>()
  return all.filter(item => {
    if (seen.has(item.name) || !item.name.toLowerCase().startsWith(query)) return false
    seen.add(item.name)
    return true
  }).slice(0, 8)
})
const slashSuppressed = ref(false)
const slashOpen = computed(() => !slashSuppressed.value && slashItems.value.length > 0)
const slashIndex = ref(0)
watch(slashItems, () => { slashIndex.value = 0 })
const composerInput = ref<HTMLElement | null>(null)
const slashMenuStyle = ref<Record<string, string>>({})
function positionSlashMenu() {
  const rect = composerInput.value?.getBoundingClientRect()
  if (!rect) return
  slashMenuStyle.value = {
    left: `${rect.left}px`,
    width: `${rect.width}px`,
    bottom: `${Math.max(8, window.innerHeight - rect.top + 8)}px`,
  }
}
const onViewportChange = () => { if (slashOpen.value) positionSlashMenu() }
watch(slashOpen, open => { if (open) void nextTick(positionSlashMenu) })
onMounted(() => { window.addEventListener('resize', onViewportChange); window.addEventListener('scroll', onViewportChange, true) })
onUnmounted(() => { window.removeEventListener('resize', onViewportChange); window.removeEventListener('scroll', onViewportChange, true) })
function applySlash(item: { name: string }) {
  draft.value = '/' + item.name + ' '
  slashSuppressed.value = true
  nextTick(() => (document.querySelector('.composer-input textarea') as HTMLTextAreaElement | null)?.focus())
}
function onComposerKey(event: KeyboardEvent) {
  if (slashOpen.value) {
    const count = slashItems.value.length
    if (event.key === 'ArrowDown') { event.preventDefault(); slashIndex.value = (Math.min(slashIndex.value, count - 1) + 1) % count; return }
    if (event.key === 'ArrowUp') { event.preventDefault(); slashIndex.value = (Math.min(slashIndex.value, count - 1) - 1 + count) % count; return }
    if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); applySlash(slashItems.value[Math.min(slashIndex.value, count - 1)]); return }
    if (event.key === 'Escape') { event.preventDefault(); slashSuppressed.value = true; return }
  }
  if(event.key==='Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229) {event.preventDefault();void send()}
}
function onTranscriptScroll() {
  const element=transcript.value
  if(element) followLatest.value=element.scrollHeight-element.scrollTop-element.clientHeight<100
}
async function browse(path = '') {
  if (!executor.value) {error.value=t('agent.page.selectOnlineExecutor');return}
  const request=++browseRequest
  browserExecutor=executor.value.plugin_id
  browserOpen.value=true;browserBusy.value=true;browserError.value=''
  try {
    const response=await fetch(`/api/agent/workspace?${new URLSearchParams({executor_id:executor.value.plugin_id,path})}`)
    if(!response.ok) throw new Error(await response.text())
    const data=await response.json();if(request===browseRequest) directory.value=data
  } catch(e:any) {if(request===browseRequest) browserError.value=e.message}
  finally {if(request===browseRequest) browserBusy.value=false}
}
async function selectDirectory() {
  if (!executor.value || executor.value.plugin_id!==browserExecutor || browserBusy.value || browserError.value) return
  const chosen = directory.value.path
  if (buildPick.value) {
    browserOpen.value=false
    settleBuildPick(chosen)
    return
  }
  if (workspacePick.value) {
    workspacePick.value=false;browserOpen.value=false
    const title = chosen.split(/[\\/]/).filter(Boolean).pop() || 'workspace'
    try { await workspaceAction('create', { path: chosen, title }) } catch (e: any) { error.value = e.message }
    return
  }
  executorId.value=executor.value.plugin_id
  workdir.value=chosen;browserOpen.value=false
}
async function fetchHost() {
  if(!hostOpen.value || !executor.value || hostFetching || document.hidden) return
  hostFetching=true
  const id=executor.value.plugin_id
  try {
    const response=await fetch(`/api/agent/host?executor_id=${encodeURIComponent(id)}`)
    if(!response.ok) throw new Error()
    const usage=await response.json();if(executor.value?.plugin_id===id) hostUsage.value=usage
  } catch {if(executor.value?.plugin_id===id) hostUsage.value=null}
  finally {hostFetching=false}
}
async function compact() {
  if(!session.value || active.value || busy.value || session.value.state==='archived') return
  const target=selectedId.value
  busy.value=true;compacting.value=true;error.value='';compactNotice.value=t('agent.page.compacting')
  try {
    const response=await fetch('/api/agent/compact',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session_id:target,model_id:modelId.value})})
    if(!response.ok) throw new Error(await response.text())
    await response.json();await store.fetchAgents()
    // No completed-state notice: compaction is routine and the sentence is not actionable.
    // The running state above already carried the feedback; clearing returns the space to the composer.
    compactNotice.value='';if(draft.value.trim()==='/compact') draft.value=''
  } catch(e:any) {error.value=e.message;compactNotice.value=''}
  finally {busy.value=false;compacting.value=false}
}
const ringStyle=(value:number)=>({background:`conic-gradient(from -90deg, var(--md-primary) ${Math.max(0,Math.min(100,value))}%, var(--md-outline-variant) 0)`})
function useTween(source: () => number, duration = 700) {
  const out = ref(0)
  let raf = 0, from = 0, to = 0, start = 0
  watch(source, (val) => {
    to = Number(val) || 0
    from = out.value
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { out.value = to; return }
    start = performance.now()
    cancelAnimationFrame(raf)
    const step = (t: number) => { const k = Math.min(1, (t - start) / duration); const e = 1 - Math.pow(1 - k, 3); out.value = from + (to - from) * e; if (k < 1) raf = requestAnimationFrame(step) }
    raf = requestAnimationFrame(step)
  }, { immediate: true })
  onUnmounted(() => cancelAnimationFrame(raf))
  return out
}
const cpuDisplay = useTween(() => Number(hostUsage.value?.cpu_percent) || 0)
const memDisplay = useTween(() => Number(hostUsage.value?.memory_percent) || 0)
const executor = computed(() => executorId.value ? store.agents.find(agent => agent.plugin_id === executorId.value) : store.agents.find(agent => store.isHealthy(agent)))
const gib = (bytes?: number) => bytes === undefined ? '—' : `${(bytes / 1024 ** 3).toFixed(1)} GiB`
const browserStatus = ref<{ enabled: boolean; available: boolean; running: boolean; url: string; title: string; tabs: number; canGoBack?: boolean; canGoForward?: boolean; viewportWidth?: number; viewportHeight?: number; error?: string } | null>(null)
let browserTimer: ReturnType<typeof setInterval> | null = null
const workspaceError = ref('')
let browserFetching = false
async function fetchBrowserStatus() {
  if (browserFetching) return
  browserFetching = true
  try {
    const query = executor.value?.plugin_id ? `?executor_id=${encodeURIComponent(executor.value.plugin_id)}` : ''
    const response = await fetch(`/api/agent/browser${query}`, { signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    browserStatus.value = await response.json()
  } catch { browserStatus.value = null }
  finally { browserFetching = false }
}
const browserLabel = computed(() => {
  const b = browserStatus.value
  if (!b) return t('agent.page.browserOffline')
  if (!b.enabled) return t('agent.page.browserDisabled')
  if (b.running) return `${t('agent.page.browserRunning')}${b.tabs ? ` · ${b.tabs} ${t('agent.page.tabs')}` : ''}`
  if (b.available) return t('agent.page.browserIdle')
  return t('agent.page.browserUnavailable')
})
const browserTooltip = computed(() => {
  const b = browserStatus.value
  if (!b) return t('agent.page.browserStatusUnavailable')
  const parts = [
    b.enabled ? t('agent.page.browserStateEnabled') : t('agent.page.browserStateDisabled'),
    b.available ? t('agent.page.browserStateAvailable') : t('agent.page.browserStateNotInstalled'),
    b.running ? t('agent.page.browserStateRunning') : t('agent.page.browserStateStopped'),
  ]
  if (b.url) parts.push(b.url)
  return parts.join(' · ')
})
const browserViewOpen = ref(false)
const browserStreamSrc = ref('')
let browserViewTimer: ReturnType<typeof setInterval> | null = null
let browserStreamRetry: ReturnType<typeof setTimeout> | null = null
function refreshBrowserStream() {
  const query = executor.value?.plugin_id ? `?executor_id=${encodeURIComponent(executor.value.plugin_id)}` : ''
  const next = browserViewOpen.value && browserStatus.value?.running ? `/api/agent/browser/stream${query}` : ''
  if (next !== browserStreamSrc.value) browserStreamSrc.value = next
}
const browserTabs = ref<Array<{ id: string; url: string; title: string; active: boolean }>>([])
async function fetchBrowserTabs() {
  if (!browserViewOpen.value || !browserStatus.value?.running) { browserTabs.value = []; return }
  try {
    const body = { action: 'tabs', ...(executor.value?.plugin_id ? { executor_id: executor.value.plugin_id } : {}) }
    const res = await fetch('/api/agent/browser/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) })
    if (res.ok) { const data = await res.json(); browserTabs.value = data.tabs || [] }
  } catch { }
}
function browserNewTab() { void postBrowserAction({ action: 'newtab' }); window.setTimeout(() => void fetchBrowserTabs(), 500) }
function browserActivateTab(id: string) { void postBrowserAction({ action: 'activate', id }) }
function browserCloseTab(id: string) { void postBrowserAction({ action: 'closetab', id }); window.setTimeout(() => void fetchBrowserTabs(), 500) }
function toggleBrowserView() {
  browserViewOpen.value = !browserViewOpen.value
  if (browserViewOpen.value) {
    void fetchBrowserStatus()
    void fetchBrowserTabs()
    refreshBrowserStream()
    if (!browserViewTimer) browserViewTimer = setInterval(() => { void fetchBrowserStatus(); void fetchBrowserTabs() }, 1500)
  } else {
    browserStreamSrc.value = ''
    browserTabs.value = []
    if (browserViewTimer) { clearInterval(browserViewTimer); browserViewTimer = null }
  }
}
function onBrowserStreamError() {
  if (!browserViewOpen.value) return
  browserStreamSrc.value = ''
  if (browserStreamRetry) clearTimeout(browserStreamRetry)
  browserStreamRetry = setTimeout(() => { void fetchBrowserStatus(); refreshBrowserStream() }, 1200)
}
/**
 * Drag + resize + persist for a floating panel.
 *
 * One factory for every panel: six of them already use it, and the browser was the last
 * copy that carried its own pointer handlers. `posKey` / `sizeKey` are the localStorage
 * keys, so each panel still remembers its own geometry.
 */
function makeWindowHandlers(posRef: any, sizeRef: any, posKey: string, sizeKey: string) {
  let drag: { dx: number; dy: number } | null = null
  let rs: { sx: number; sy: number; w: number; h: number } | null = null
  const onMove = (e: PointerEvent) => { if (drag) posRef.value = { x: clampv(e.clientX - drag.dx, 0, window.innerWidth - 120), y: clampv(e.clientY - drag.dy, 0, window.innerHeight - 48) } }
  const onUp = () => { drag = null; window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); try { localStorage.setItem(posKey, JSON.stringify(posRef.value)) } catch { } }
  const onResizeMove = (e: PointerEvent) => { if (rs) sizeRef.value = { w: clampv(rs.w + (e.clientX - rs.sx), 320, 1600), h: clampv(rs.h + (e.clientY - rs.sy), 240, 1000) } }
  const onResizeUp = () => { rs = null; window.removeEventListener('pointermove', onResizeMove); window.removeEventListener('pointerup', onResizeUp); try { localStorage.setItem(sizeKey, JSON.stringify(sizeRef.value)) } catch { } }
  return {
    down: (e: PointerEvent) => { if ((e.target as HTMLElement).closest('button,input,form,a')) return; drag = { dx: e.clientX - posRef.value.x, dy: e.clientY - posRef.value.y }; window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp) },
    rdown: (e: PointerEvent) => { e.preventDefault(); e.stopPropagation(); rs = { sx: e.clientX, sy: e.clientY, w: sizeRef.value.w, h: sizeRef.value.h }; window.addEventListener('pointermove', onResizeMove); window.addEventListener('pointerup', onResizeUp) },
  }
}

const browserUrlInput = ref('')
const browserUrlFocused = ref(false)
const browserBusyAction = ref(false)
watch(() => browserStatus.value?.url, (url) => { if (url && !browserUrlFocused.value) browserUrlInput.value = url })
watch(browserStatus, () => { if (browserViewOpen.value) refreshBrowserStream() })
async function postBrowserAction(payload: Record<string, any>) {
  browserBusyAction.value = true
  try {
    const body = { ...payload, ...(executor.value?.plugin_id ? { executor_id: executor.value.plugin_id } : {}) }
    const response = await fetch('/api/agent/browser/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) })
    if (!response.ok) throw new Error(await response.text())
    await fetchBrowserStatus()
  } catch (e: any) {
    browserStatus.value = { ...(browserStatus.value || ({} as any)), error: e?.message || 'action failed' }
  } finally { browserBusyAction.value = false }
}
function browserGoto() {
  const url = browserUrlInput.value.trim()
  if (!url) return
  void postBrowserAction({ action: 'goto', url: /^https?:\/\//i.test(url) ? url : `https://${url}` })
}
const clampv = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
function loadBrowserPos() {
  try { const p = JSON.parse(localStorage.getItem('0kay.agent.browser.pos') || ''); if (p && Number.isFinite(p.x)) return { x: p.x, y: p.y } } catch { }
  return { x: Math.max(16, (window.innerWidth || 1280) - 560), y: Math.max(16, (window.innerHeight || 800) - 520) }
}
function loadBrowserSize() {
  try { const s = JSON.parse(localStorage.getItem('0kay.agent.browser.size') || ''); if (s && Number.isFinite(s.w)) return { w: s.w, h: s.h } } catch { }
  return { w: 520, h: 420 }
}
const browserPos = ref(loadBrowserPos())
const browserSize = ref(loadBrowserSize())
const browserHandlers = makeWindowHandlers(browserPos, browserSize, '0kay.agent.browser.pos', '0kay.agent.browser.size')
const onToolbarDown = browserHandlers.down
const onResizeDown = browserHandlers.rdown
const panelStyle = computed(() => ({ translate: `${browserPos.value.x}px ${browserPos.value.y}px`, width: `${browserSize.value.w}px`, height: `${browserSize.value.h}px` }))

const browserImg = ref<HTMLImageElement | null>(null)
function sendBrowserInput(payload: Record<string, any>) {
  const body = { ...payload, ...(executor.value?.plugin_id ? { executor_id: executor.value.plugin_id } : {}) }
  void fetch('/api/agent/browser/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) }).catch(() => { })
}
function pageCoords(event: PointerEvent | WheelEvent) {
  const rect = browserImg.value?.getBoundingClientRect()
  const vw = browserStatus.value?.viewportWidth || Math.round(rect?.width || 1280)
  const vh = browserStatus.value?.viewportHeight || Math.round(rect?.height || 720)
  if (!rect || !rect.width || !rect.height) return { x: 0, y: 0 }
  return { x: Math.round((event.clientX - rect.left) / rect.width * vw), y: Math.round((event.clientY - rect.top) / rect.height * vh) }
}
let viewDown = false
let lastMoveAt = 0
function onViewDown(event: PointerEvent) {
  if (event.button !== 0 && event.button !== 2) return
  event.preventDefault()
  ;(event.currentTarget as HTMLElement).focus?.()
  const p = pageCoords(event)
  viewDown = true
  sendBrowserInput({ action: 'mouse', type: 'down', x: p.x, y: p.y, button: event.button === 2 ? 'right' : 'left', buttons: event.button === 2 ? 2 : 1 })
}
function onViewMove(event: PointerEvent) {
  if (!viewDown) return
  const now = performance.now()
  if (now - lastMoveAt < 32) return
  lastMoveAt = now
  const p = pageCoords(event)
  sendBrowserInput({ action: 'mouse', type: 'move', x: p.x, y: p.y, buttons: 1 })
}
function onViewUp(event: PointerEvent) {
  if (!viewDown) return
  viewDown = false
  const p = pageCoords(event)
  sendBrowserInput({ action: 'mouse', type: 'up', x: p.x, y: p.y, button: event.button === 2 ? 'right' : 'left', buttons: 0 })
}
function onViewWheel(event: WheelEvent) {
  event.preventDefault()
  const p = pageCoords(event)
  sendBrowserInput({ action: 'wheel', x: p.x, y: p.y, deltaX: event.deltaX, deltaY: event.deltaY })
}
function onViewKey(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.ctrlKey || event.altKey || event.metaKey) return
  const key = event.key
  if (key.length === 1 && !event.ctrlKey && !event.metaKey) sendBrowserInput({ action: 'type', text: key })
  else if (key !== 'Shift' && key !== 'Control' && key !== 'Alt' && key !== 'Meta') sendBrowserInput({ action: 'press', key: key === ' ' ? 'space' : key })
  event.preventDefault()
}
const gitOpen = ref(false)
const gitRoot = computed(() => (workdir.value.trim() || executor.value?.host?.workdir || ''))

interface TreeRow { name: string; path: string; dir: boolean; depth: number; expanded: boolean; loading: boolean }
const treeOpen = ref(false)
const treeRows = ref<TreeRow[]>([])
const treeLoading = ref(false)
const treeError = ref('')
const treeRootPath = ref('')
interface FileData { path: string; content: string; totalLines: number }
const fileOpen = ref(false)
const fileData = ref<FileData | null>(null)
const fileLoading = ref(false)
const fileError = ref('')
const fileDraft = ref('')
const fileSaving = ref(false)
const fileNotice = ref('')
const fileDirty = computed(() => !!fileData.value && fileDraft.value !== fileData.value.content)
type FileView = 'code' | 'markdown' | 'pdf' | 'docx' | 'pptx' | 'spreadsheet' | 'legacy' | 'text' | 'image' | 'html' | 'unsupported'
const FILE_VIEW: Record<string, FileView> = {
  md: 'markdown', markdown: 'markdown', mdown: 'markdown', mkd: 'markdown',
  pdf: 'pdf', docx: 'docx', pptx: 'pptx', docm: 'docx', pptm: 'pptx', dotx: 'docx', potx: 'pptx',
  xlsx: 'spreadsheet', xls: 'spreadsheet', xlsm: 'spreadsheet', xlsb: 'spreadsheet', ods: 'spreadsheet',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', bmp: 'image', avif: 'image', ico: 'image',
  doc: 'legacy', dot: 'legacy', wps: 'legacy', ppt: 'legacy', pot: 'legacy', pps: 'legacy',
  html: 'html', htm: 'html',
}
const FILE_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon',
}
const extOf = (path: string) => (path.split('.').pop() || '').toLowerCase()
function viewForFile(path: string): FileView { return FILE_VIEW[extOf(path)] || 'code' }
const fileView = ref<FileView>('code')
const fileBytes = ref<Uint8Array | null>(null)
const fileMime = ref('')
const fileText = ref('')
const fileByteLength = ref(0)
const mdSource = ref(false)
const fileEditable = computed(() => fileView.value === 'code' || (fileView.value === 'markdown' && mdSource.value))
function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64 || '')
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
const humanSize = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`
const baseName = (path?: string) => (path || '').split(/[\\/]/).pop() || ''
const filePos = ref(loadBrowserPosKey('0kay.agent.file.pos') || { x: Math.max(16, (window.innerWidth || 1280) - 660), y: 88 })
const fileSize = ref(loadBrowserSizeKey('0kay.agent.file.size') || { w: 560, h: 500 })
const fileHandlers = makeWindowHandlers(filePos, fileSize, '0kay.agent.file.pos', '0kay.agent.file.size')
const onFileDown = fileHandlers.down
const onFileResizeDown = fileHandlers.rdown
const filePanelStyle = computed(() => ({ translate: `${filePos.value.x}px ${filePos.value.y}px`, width: `${fileSize.value.w}px`, height: `${fileSize.value.h}px` }))
let fileRequest = 0
async function openFilePreview(path: string, opts: { confirmDiscard?: boolean; auto?: boolean } = {}) {
  if (!path) return
  if (autoCloseTimer) { clearTimeout(autoCloseTimer); autoCloseTimer = null }
  autoOpened = false
  if (followPath.value && followPath.value !== path) stopFileFollow()
  if (fileDirty.value) {
    if (!opts.confirmDiscard) return
    const same = fileData.value?.path === path
    const ok = await confirm({
      title: t('agent.page.discardChanges'),
      message: same ? t('agent.page.reloadLoseChanges') : t('agent.page.openOtherLoseChanges'),
      confirmLabel: t('agent.page.discard'), danger: true,
    })
    if (!ok) return
  }
  const view = viewForFile(path)
  const request = ++fileRequest
  autoOpened = !!opts.auto
  fileOpen.value = true
  fileLoading.value = true
  fileError.value = ''
  fileView.value = view
  fileBytes.value = null
  fileByteLength.value = 0
  fileText.value = ''
  fileMime.value = FILE_MIME[extOf(path)] || ''
  mdSource.value = false
  try {
    if (view === 'legacy') {
      const converted = await fetch(`/api/agent/file/convert?${treeQuery({ path, target: 'pdf' })}`, { signal: AbortSignal.timeout(170000) })
      if (converted.ok) {
        const data = await converted.json()
        if (request !== fileRequest) return
        const bytes = base64ToBytes(data.base64 || '')
        fileBytes.value = bytes
        fileByteLength.value = Number(data.size) || bytes.length
        fileMime.value = 'application/pdf'
        fileView.value = 'pdf'
        fileData.value = { path, content: '', totalLines: 0 }
      } else {
        const extracted = await fetch(`/api/agent/file/text?${treeQuery({ path })}`, { signal: AbortSignal.timeout(45000) })
        if (!extracted.ok) throw new Error(await extracted.text())
        const data = await extracted.json()
        if (request !== fileRequest) return
        fileText.value = data.content || ''
        fileView.value = 'text'
        fileData.value = { path, content: '', totalLines: 0 }
      }
    } else if (view === 'code' || view === 'markdown') {
      const res = await fetch(`/api/agent/file?${treeQuery({ path, limit: '4000' })}`, { signal: AbortSignal.timeout(15000) })
      if (!res.ok) throw new Error(await res.text())
      const data = await res.json()
      if (request !== fileRequest) return
      const next: FileData = { path: data.path || path, content: data.content || '', totalLines: data.totalLines || 0 }
      fileData.value = next
      fileDraft.value = next.content
    } else if (view === 'unsupported') {
      fileData.value = { path, content: '', totalLines: 0 }
      fileDraft.value = ''
    } else {
      const res = await fetch(`/api/agent/file/raw?${treeQuery({ path })}`, { signal: AbortSignal.timeout(30000) })
      if (!res.ok) throw new Error(await res.text())
      // The endpoint streams the file itself, not `{path, size, base64}`. It has to: the same
      // URL is used as an <img src>, and a browser will not render JSON as a picture. Decoding
      // it here as JSON is what left every binary preview blank after that change.
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (request !== fileRequest) return
      fileBytes.value = bytes
      fileByteLength.value = bytes.length
      fileData.value = { path, content: '', totalLines: 0 }
      fileDraft.value = ''
    }
  } catch (e: any) {
    if (request !== fileRequest) return
    // A file that was there when the panel opened and is gone now is a normal
    // end state — a task cleans up its own plan, or the user deleted it. The raw
    // `ENOENT: no such file or directory, stat '...'` reads as a crash, so say
    // which file vanished and leave the path visible in the footer.
    const raw = String(e?.message || 'read failed')
    fileError.value = /ENOENT|no such file or directory/i.test(raw) ? t('agent.page.fileGone') : raw
    fileData.value = { path, content: '', totalLines: 0 }
    fileDraft.value = ''
  } finally { if (request === fileRequest) fileLoading.value = false }
}
const followPath = ref('')
const followTask = ref('')
const fileFollowing = computed(() => !!followPath.value && fileOpen.value && !fileDirty.value)
const FOLLOW_INTERVAL_MS = 320
const FOLLOW_MAX_MS = 30_000
let followTimer: ReturnType<typeof setInterval> | null = null
let followStartedAt = 0
let followBusy = false

const AUTO_CLOSE_MS = 1_600
let autoCloseTimer: ReturnType<typeof setTimeout> | null = null
let autoOpened = false
function cancelAutoClose() {
  if (autoCloseTimer) { clearTimeout(autoCloseTimer); autoCloseTimer = null }
  autoOpened = false
}
function scheduleAutoClose() {
  if (!autoOpened || fileDirty.value || fileSaving.value) return
  if (autoCloseTimer) clearTimeout(autoCloseTimer)
  autoCloseTimer = setTimeout(() => {
    autoCloseTimer = null
    if (!autoOpened || fileDirty.value || fileSaving.value) return
    autoOpened = false
    stopFileFollow()
    fileOpen.value = false
  }, AUTO_CLOSE_MS)
}

function editorInput(): HTMLTextAreaElement | null {
  return document.querySelector('.file-panel .code-editor-input') as HTMLTextAreaElement | null
}
function applyLiveText(text: string) {
  if (!fileData.value) return
  fileError.value = ''
  const input = editorInput()
  const scrollTop = input?.scrollTop ?? 0
  const pinned = input ? input.scrollHeight - input.scrollTop - input.clientHeight < 24 : true
  fileData.value = { ...fileData.value, content: text, totalLines: text.split(/\r?\n/).length }
  fileDraft.value = text
  void nextTick(() => {
    const next = editorInput()
    if (!next) return
    next.scrollTop = pinned ? next.scrollHeight : scrollTop
  })
}
async function readFileSnapshot(path: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/agent/file?${treeQuery({ path, limit: '4000' })}`, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    const data = await res.json()
    const text = typeof data.content === 'string' ? data.content : ''
    return text.endsWith('\uFFFD') ? text.slice(0, -1) : text
  } catch { return null }
}
function startFileFollow(path: string, taskId: string) {
  if (!path) return
  stopFileFollow()
  followPath.value = path
  followTask.value = taskId
  followStartedAt = Date.now()
  followTimer = setInterval(() => { void pollFollowedFile() }, FOLLOW_INTERVAL_MS)
}
function stopFileFollow() {
  if (followTimer) { clearInterval(followTimer); followTimer = null }
  followPath.value = ''
  followTask.value = ''
}
async function settleFileFollow() {
  const path = followPath.value
  const live = !!path && fileOpen.value && fileData.value?.path === path && !fileDirty.value && !fileSaving.value
  stopFileFollow()
  if (!live || !path) return
  const text = await readFileSnapshot(path)
  if (text !== null && text !== fileDraft.value && !fileDirty.value && fileData.value?.path === path) applyLiveText(text)
  scheduleAutoClose()
}
async function pollFollowedFile() {
  if (followBusy) return
  const path = followPath.value
  if (!path) return
  if (Date.now() - followStartedAt > FOLLOW_MAX_MS) { void settleFileFollow(); return }
  if (!fileOpen.value) { stopFileFollow(); return }
  if (fileDirty.value || fileSaving.value) { stopFileFollow(); return }
  if (!fileData.value || fileLoading.value) return
  if (fileData.value.path !== path) { stopFileFollow(); return }
  if (!(fileView.value === 'code' || fileView.value === 'markdown')) return
  followBusy = true
  try {
    const text = await readFileSnapshot(path)
    if (text === null || text === fileDraft.value) return
    if (followPath.value !== path || !fileOpen.value || fileDirty.value) return
    if (fileData.value?.path !== path) return
    applyLiveText(text)
  } finally { followBusy = false }
}

async function saveFile() {
  if (!fileData.value || fileSaving.value || !fileDirty.value) return
  fileSaving.value = true
  fileNotice.value = ''
  try {
    const res = await fetch('/api/agent/file', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: fileData.value.path, content: fileDraft.value, ...(executor.value?.plugin_id ? { executor_id: executor.value.plugin_id } : {}) }),
      signal: AbortSignal.timeout(30000),
    })
    if (!res.ok) throw new Error(await res.text())
    fileData.value = { ...fileData.value, content: fileDraft.value, totalLines: fileDraft.value.split(/\r?\n/).length }
    fileNotice.value = t('agent.page.saved')
    window.setTimeout(() => { if (fileNotice.value) fileNotice.value = '' }, 2200)
  } catch (e: any) { fileError.value = e?.message || 'save failed' }
  finally { fileSaving.value = false }
}
function onFileEditorKey(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void saveFile() }
}
function reloadFile() { if (fileData.value) void openFilePreview(fileData.value.path, { confirmDiscard: true }) }
async function closeFilePanel() {
  if (fileDirty.value) {
    const ok = await confirm({ title: t('agent.page.discardChanges'), message: t('agent.page.closeLoseChanges'), confirmLabel: t('agent.page.discard'), danger: true })
    if (!ok) return
  }
  stopFileFollow()
  cancelAutoClose()
  fileOpen.value = false
}

interface TermLine { kind: 'cmd' | 'out' | 'err' | 'note'; text: string }
const termOpen = ref(false)
const termPos = ref(loadBrowserPosKey('0kay.agent.term.pos') || { x: Math.max(16, (window.innerWidth || 1280) - 700), y: Math.max(16, (window.innerHeight || 800) - 540) })
const termSize = ref(loadBrowserSizeKey('0kay.agent.term.size') || { w: 640, h: 470 })
const termHandlers = makeWindowHandlers(termPos, termSize, '0kay.agent.term.pos', '0kay.agent.term.size')
const onTermDown = termHandlers.down
const onTermResizeDown = termHandlers.rdown
const termPanelStyle = computed(() => ({ translate: `${termPos.value.x}px ${termPos.value.y}px`, width: `${termSize.value.w}px`, height: `${termSize.value.h}px` }))
const termExecutorId = ref('')
const termCwd = ref('')
const termLines = ref<TermLine[]>([])
const termInput = ref('')
const termBusy = ref(false)
const termBody = ref<HTMLElement | null>(null)
const termHistory = ref<string[]>([])
let termHistoryIndex = 0
const termExecutor = computed(() => store.agents.find(agent => agent.plugin_id === termExecutorId.value) || null)
const executorOptions = computed(() => store.agents.map(agent => ({ value: agent.plugin_id, label: `${agent.host?.hostname || agent.name} · ${agent.plugin_id}`, disabled: !store.isHealthy(agent) })))
function termDefaultExecutor(): string {
  return executorId.value || executor.value?.plugin_id || store.agents.find(agent => store.isHealthy(agent))?.plugin_id || ''
}
function termPush(kind: TermLine['kind'], text: string) { if (text) termLines.value.push({ kind, text }) }
async function termScroll() { await nextTick(); if (termBody.value) termBody.value.scrollTop = termBody.value.scrollHeight }
function toggleTerm() {
  termOpen.value = !termOpen.value
  if (termOpen.value && !termExecutorId.value) termExecutorId.value = termDefaultExecutor()
  if (termOpen.value && !termCwd.value) termCwd.value = termExecutor.value?.host?.workdir || ''
}
function termChangeExecutor(id: string) {
  termExecutorId.value = id
  const agent = store.agents.find(a => a.plugin_id === id)
  termCwd.value = agent?.host?.workdir || ''
  termPush('note', t('agent.page.switchedTo', { target: `${agent?.host?.hostname || id}${termCwd.value ? ' · ' + termCwd.value : ''}` }))
  void termScroll()
}
function safeUrl(value: unknown): string {
  const text = String(value ?? '').trim()
  return /^https?:\/\//i.test(text) ? text : ''
}

function joinPath(base: string, rel: string): string {
  const win = /^[a-zA-Z]:[\\/]|\\\\/.test(base) || base.includes('\\')
  const isAbsolute = win ? /^([a-zA-Z]:[\\/]|\\\\)/.test(rel) : rel.startsWith('/')
  const combined = isAbsolute ? rel : `${base}${base.endsWith('/') || base.endsWith('\\') || !base ? '' : win ? '\\' : '/'}${rel}`
  const stack: string[] = []
  for (const part of combined.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') stack.pop()
    else stack.push(part)
  }
  const out = stack.join(win ? '\\' : '/')
  if (!win) return out.startsWith('/') ? out : '/' + out
  // A UNC base (\\server\share) lost its leading slashes to the empty-part
  // filter, turning server shares into local paths.
  if (/^\\\\/.test(combined)) return `\\\\${out}`
  return out
}
async function termRun() {
  if (termBusy.value) return
  const command = termInput.value.trim()
  if (!command) return
  termInput.value = ''
  termHistory.value = [...termHistory.value.filter(item => item !== command), command].slice(-100)
  termHistoryIndex = termHistory.value.length
  termPush('cmd', `${termCwd.value || '~'} $ ${command}`)
  await termScroll()
  const cd = /^cd(?:\s+(.+))?$/i.exec(command)
  if (cd) {
    const target = (cd[1] || '').trim().replace(/^"(.*)"$/, '$1')
    if (!target) { termPush('note', termCwd.value || ''); await termScroll(); return }
    termCwd.value = joinPath(termCwd.value, target)
    termPush('note', termCwd.value)
    await termScroll()
    return
  }
  if (!termExecutorId.value) { termPush('err', t('agent.page.chooseExecutorFirst')); await termScroll(); return }
  termBusy.value = true
  try {
    const res = await fetch('/api/agent/exec', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ executor_id: termExecutorId.value, command, cwd: termCwd.value, timeout: 120000 }),
      signal: AbortSignal.timeout(300000),
    })
    if (!res.ok) throw new Error(await res.text())
    const data = await res.json()
    if (data.cwd) termCwd.value = data.cwd
    if (data.stdout) termPush('out', String(data.stdout).replace(/\s+$/, ''))
    if (data.stderr) termPush('err', String(data.stderr).replace(/\s+$/, ''))
    if (data.exitCode !== undefined && data.exitCode !== 0) termPush('note', t('agent.page.exitCode', { code: data.exitCode }))
    if (data.truncated) termPush('note', t('agent.page.outputTruncated'))
  } catch (e: any) { termPush('err', e?.message || 'command failed') }
  finally { termBusy.value = false; await termScroll() }
}
function termKey(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void termRun(); return }
  if (event.key === 'ArrowUp' && termHistory.value.length) {
    event.preventDefault()
    termHistoryIndex = Math.max(0, termHistoryIndex - 1)
    termInput.value = termHistory.value[termHistoryIndex] || ''
    return
  }
  if (event.key === 'ArrowDown' && termHistory.value.length) {
    event.preventDefault()
    termHistoryIndex = Math.min(termHistory.value.length, termHistoryIndex + 1)
    termInput.value = termHistory.value[termHistoryIndex] || ''
  }
}
function termClear() { termLines.value = [] }

const treePos = ref(loadBrowserPosKey('0kay.agent.tree.pos') || { x: Math.max(16, (window.innerWidth || 1280) - 620), y: 64 })
const treeSize = ref(loadBrowserSizeKey('0kay.agent.tree.size') || { w: 340, h: 460 })
const treeHandlers = makeWindowHandlers(treePos, treeSize, '0kay.agent.tree.pos', '0kay.agent.tree.size')
const onTreeDown = treeHandlers.down
const onTreeResizeDown = treeHandlers.rdown
const treePanelStyle = computed(() => ({ translate: `${treePos.value.x}px ${treePos.value.y}px`, width: `${treeSize.value.w}px`, height: `${treeSize.value.h}px` }))
function loadBrowserPosKey(key: string) { try { const p = JSON.parse(localStorage.getItem(key) || ''); if (p && Number.isFinite(p.x)) return { x: p.x, y: p.y } } catch { } return null }
function loadBrowserSizeKey(key: string) { try { const s = JSON.parse(localStorage.getItem(key) || ''); if (s && Number.isFinite(s.w)) return { w: s.w, h: s.h } } catch { } return null }
function treeQuery(extra: Record<string, string>) {
  const p = new URLSearchParams(extra)
  if (executor.value?.plugin_id) p.set('executor_id', executor.value.plugin_id)
  return p.toString()
}
const FILE_KINDS: Record<string, string> = {
  code: 'ts,tsx,js,jsx,mjs,cjs,vue,py,go,rs,java,c,cpp,cc,cxx,h,hpp,cs,rb,php,swift,kt,kts,lua,sh,bash,zsh,ps1',
  data: 'json,jsonc,yaml,yml,toml,ini,xml,csv,sql',
  doc: 'md,markdown,txt,rst,log',
  image: 'png,jpg,jpeg,gif,svg,webp,ico,bmp,avif',
  archive: 'zip,tar,gz,tgz,7z,rar,exe,dll,bin,lock,woff,woff2,ttf,otf',
}
function fileKind(name: string, dir: boolean): string {
  if (dir) return 'dir'
  const ext = (name.split('.').pop() || '').toLowerCase()
  for (const [kind, list] of Object.entries(FILE_KINDS)) if (list.split(',').includes(ext)) return kind
  return 'file'
}
function treeRootPathFor(): string { return workdir.value || executor.value?.host?.workdir || '' }
function toggleTree() { treeOpen.value = !treeOpen.value; if (treeOpen.value && !treeRows.value.length) void treeReload(treeRootPathFor()) }
async function loadTreeDir(dirPath: string, depth: number): Promise<TreeRow[]> {
  const res = await fetch(`/api/agent/tree?${treeQuery({ path: dirPath })}`, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(await res.text())
  const data = await res.json()
  return (data.entries || []).map((e: any) => ({ name: e.name, path: e.path, dir: !!e.dir, depth, expanded: false, loading: false }))
}
async function treeReload(dirPath = '') {
  treeLoading.value = true; treeError.value = ''
  try { treeRootPath.value = dirPath; treeRows.value = await loadTreeDir(dirPath, 0) }
  catch (e: any) { treeError.value = e?.message || 'load failed' }
  finally { treeLoading.value = false }
}
let treeRefreshTimer: ReturnType<typeof setTimeout> | null = null
function refreshTreeSoon() {
  if (!treeOpen.value) return
  if (treeRefreshTimer) clearTimeout(treeRefreshTimer)
  treeRefreshTimer = setTimeout(() => { treeRefreshTimer = null; void treeReload(treeRootPathFor()) }, 800)
}
async function treeToggle(row: TreeRow) {
  const idx = treeRows.value.indexOf(row)
  if (idx < 0) return
  if (!row.dir) { void treePreview(row); return }
  if (row.expanded) {
    row.expanded = false
    let i = idx + 1
    while (i < treeRows.value.length && treeRows.value[i].depth > row.depth) treeRows.value.splice(i, 1)
    return
  }
  row.loading = true
  try {
    const children = await loadTreeDir(row.path, row.depth + 1)
    row.expanded = true
    treeRows.value.splice(idx + 1, 0, ...children)
  } catch (e: any) { treeError.value = e?.message || 'load failed' }
  finally { row.loading = false }
}
function treePreview(row: TreeRow) { void openFilePreview(row.path, { confirmDiscard: true }) }
watch([workdir, executorId], () => { if (treeOpen.value) void treeReload(treeRootPathFor()) })
const usageOpen = ref(false)
const usagePos = ref(loadBrowserPosKey('0kay.agent.usage.pos') || { x: Math.max(16, (window.innerWidth || 1280) - 336), y: 64 })
const usageSize = ref(loadBrowserSizeKey('0kay.agent.usage.size') || { w: 300, h: 300 })
const usageHandlers = makeWindowHandlers(usagePos, usageSize, '0kay.agent.usage.pos', '0kay.agent.usage.size')
const onUsageDown = usageHandlers.down
const onUsageResizeDown = usageHandlers.rdown
const usagePanelStyle = computed(() => ({ translate: `${usagePos.value.x}px ${usagePos.value.y}px`, width: `${usageSize.value.w}px`, height: `${usageSize.value.h}px` }))

/** Same rail position as the usage panel; height follows the ledger, within a ceiling. */
const intentPanelStyle = computed(() => ({
  translate: `${usagePos.value.x}px ${usagePos.value.y}px`,
  width: `${Math.max(320, usageSize.value.w)}px`,
  height: 'auto',
  maxHeight: 'min(70vh, 560px)',
}))

function toggleUsage() { usageOpen.value = !usageOpen.value; if (usageOpen.value) void fetchContextUsage() }

// ---- the task detail (the task detail page) ------------------------------------
// Tasks live in the left sidebar — the list is the sidebar's second tab, and
// selecting one swaps the list for its detail in place. No floating window,
// no dock button: the chat column keeps running while you read the graph. The
// detail draws the same session graph the agent writes to (recon_graph, keyed
// by session), so the view cannot disagree with the model.

interface ReconAsset { id: string; kind: string; key: string }
interface ReconNode { id: string; kind: string; text: string; status: string; assetIds: string[]; derivedFrom: string[]; priority?: number }
interface ReconEdge { src: string; rel: string; dst: string }
const reconAssets = ref<ReconAsset[]>([])
const reconNodes = ref<ReconNode[]>([])
const reconEdges = ref<ReconEdge[]>([])

async function fetchRecon() {
  if (!selectedId.value) { resetRecon(); return }
  const response = await fetch('/api/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool: 'recon_graph', args: JSON.stringify({ action: 'export' }), session_id: selectedId.value }),
  })
  const data = await response.json()
  if (!data?.success) throw new Error(data?.error || 'recon_graph export failed')
  const payload = typeof data.result === 'string' ? JSON.parse(data.result) : data.result
  reconAssets.value = Array.isArray(payload?.assets) ? payload.assets : []
  reconNodes.value = Array.isArray(payload?.nodes) ? payload.nodes : []
  reconEdges.value = Array.isArray(payload?.edges) ? payload.edges : []
}

function resetRecon() {
  reconAssets.value = []
  reconNodes.value = []
  reconEdges.value = []
}

function onTasksRefresh() { void pollAssessments().catch(() => {}); if (taskSelectedId.value) void loadTaskDetail().catch(() => {}) }

const RECON_LIMIT = 12
// ---- the layered drawing ---------------------------------------------------
// The original draws its exploration graph left to right along provenance
// depth, with finished regions folded under their digest. Same idea here: a
// column is the longest upstream path, rows stack within a column, and the
// members of an active digest collapse into that digest node. Goals end up at
// the right edge because a finding proves a goal — proof flows outward.
const RECON_NODE_W = 128
const RECON_NODE_H = 34
const RECON_GAP_X = 34
const RECON_GAP_Y = 10
const RECON_COL_W = RECON_NODE_W + RECON_GAP_X
const RECON_ROW_H = RECON_NODE_H + RECON_GAP_Y
const RECON_MAX_NODES = 160
const RECON_REL_GLYPH: Record<string, string> = { spawns: '＋', derived_from: '↳', yields: '→', proves: '✓', covers: '⊃' }

interface ReconLayoutNode extends ReconNode { x: number; y: number; l1: string; l2: string; members: number }
/** The layered drawing — the task detail's 探索链路 tab draws from this. */
function computeReconLayout(nodes: ReconNode[], edges: ReconEdge[], expanded: Set<string>) {
  if (!nodes.length) return null

  const folded = new Set<string>()
  const memberCount = new Map<string, number>()
  for (const digest of nodes) {
    if (digest.kind !== 'digest' || digest.status !== 'active') continue
    if (expanded.has(digest.id)) continue
    let count = 0
    for (const edge of edges) {
      if (edge.src === digest.id && edge.rel === 'covers') { folded.add(edge.dst); count += 1 }
    }
    if (count) memberCount.set(digest.id, count)
  }
  const visible = nodes.filter((node) => !(node.kind === 'digest' && node.status === 'superseded') && !folded.has(node.id))
  if (!visible.length || visible.length > RECON_MAX_NODES) return null

  const ids = new Set(visible.map((node) => node.id))
  const up = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.rel === 'covers' || !ids.has(edge.src) || !ids.has(edge.dst)) continue
    if (!up.has(edge.dst)) up.set(edge.dst, [])
    up.get(edge.dst)!.push(edge.src)
  }

  const colOf = new Map<string, number>()
  const visiting = new Set<string>()
  const depth = (id: string): number => {
    const memo = colOf.get(id)
    if (memo != null) return memo
    if (visiting.has(id)) return 0
    visiting.add(id)
    const parents = up.get(id) || []
    const col = parents.length ? Math.max(...parents.map(depth)) + 1 : 0
    visiting.delete(id)
    colOf.set(id, col)
    return col
  }
  for (const node of visible) depth(node.id)

  const layout: ReconLayoutNode[] = []
  const rows = new Map<number, number>()
  for (const node of visible) {
    const col = colOf.get(node.id) || 0
    const row = rows.get(col) || 0
    rows.set(col, row + 1)
    const text = node.text || ''
    const cut = text.length > 26 ? `${text.slice(0, 25)}…` : text
    const mid = Math.ceil(cut.length / 2)
    layout.push({
      ...node,
      x: col * RECON_COL_W + 8,
      y: row * RECON_ROW_H + 8,
      l1: cut.slice(0, mid),
      l2: cut.slice(mid),
      members: memberCount.get(node.id) || 0,
    })
  }
  const cols = Math.max(...[...rows.keys()], 0) + 1
  const rowCount = Math.max(...[...rows.values()], 0)
  const positions = new Map(layout.map((node) => [node.id, node]))
  const drawn = edges
    .filter((edge) => edge.rel !== 'covers' && positions.has(edge.src) && positions.has(edge.dst))
    .map((edge) => {
      const from = positions.get(edge.src)!
      const to = positions.get(edge.dst)!
      const x1 = from.x + RECON_NODE_W
      const y1 = from.y + RECON_NODE_H / 2
      const x2 = to.x
      const y2 = to.y + RECON_NODE_H / 2
      const bend = Math.max(RECON_GAP_X / 2, 12)
      return {
        rel: edge.rel,
        d: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
        // Midpoint of the cubic at t=0.5 collapses to the chord midpoint here.
        lx: (x1 + x2) / 2,
        ly: (y1 + y2) / 2,
        label: RECON_REL_GLYPH[edge.rel] || '',
      }
    })
  return {
    nodes: layout,
    edges: drawn,
    width: cols * RECON_COL_W + 8,
    height: rowCount * RECON_ROW_H + 8,
  }
}
// ---- pannable canvas: drag to pan, wheel to zoom -------------------------
// Logic lives in a composable; the markup stays here so the scoped styles keep
// applying to it.
const {
  reconZoom, reconPan, expandedDigests,
  onReconCanvasDown, onReconCanvasMove, onReconCanvasUp, onReconCanvasWheel, reconFit,
} = useReconCanvas(() => taskLayout.value)

// ---- the task tab: the task list, fed by the assessments tool -----------
// The task pane lives in a composable; the markup and styles stay here.
const {
  taskDetail, taskSelectedId, taskShowNew, taskCreating, taskError,
  newTaskKind, newTaskPermission, newTaskObjective, newTaskTargets, newTaskCoverage, newTaskRounds, newTaskIntents, newTaskConcurrency, newTaskModel, hintDraft,
  taskDetailTab, runAssessments, loadTaskDetail, closeTask, openTask,
  controlTask, sendHint, createTask, deleteTask, taskPercent, taskReviews,
} = useTaskDetail({
  selectedId,
  locale,
  t: (key, named) => t(key, named as Record<string, unknown>),
  // Wrapped: the impl is declared further down, and passing the identifier
  // itself would read its binding during setup (TDZ).
  pollAssessments: () => pollAssessments(),
})

// The craft pane reads the project summary that `get()` carries on a craft
// task. Every action goes back through the same assessments tool, so the panel
// and the planner always see the same craft.json.
const craft = computed<CraftDetail | null>(() => taskDetail.value?.craft || null)
const {
  craftBusy, craftError, craftStudyUrl, craftBuildNote, craftRequestText,
  craftThresholdDraft,
  craftStages, craftLatest, craftChecklist, craftDifferences, craftDifferenceTotal,
  craftInbox, craftLimitations, craftArtifacts, craftHasStudy, craftCanCheck,
  craftStudy, craftBuild, craftCheck, craftRequest, craftApply, craftReady,
  craftSetMode, craftSetThreshold, craftRefresh,
  craftOpen, craftOpenApp, craftOpenReport, craftTone, craftBytes, craftPercent,
} = useCraftProject({
  taskId: taskSelectedId,
  craft,
  runAssessments,
  reload: () => loadTaskDetail(),
  // openFilePreview is declared above this block, so no TDZ here.
  openPath: (file) => openFilePreview(file, { confirmDiscard: true }),
})

const taskLayout = computed(() => computeReconLayout(reconNodes.value, reconEdges.value, expandedDigests.value))

const taskAssets = computed(() => {
  // tested = anchored by a fact or finding in the fetched graph
  const tested = new Set<string>()
  for (const node of reconNodes.value) {
    if (node.kind !== 'fact' && node.kind !== 'finding') continue
    for (const assetId of node.assetIds) tested.add(assetId)
  }
  return reconAssets.value.map((asset) => ({ ...asset, tested: tested.has(asset.id) }))
})
const taskAssetsTested = computed(() => taskAssets.value.filter((asset) => asset.tested))
const taskAssetsUntested = computed(() => taskAssets.value.filter((asset) => !asset.tested))

const taskPlannerSessions = computed(() => (taskDetail.value?.live?.sessions || []).filter((s) => s.kind === 'planner').slice(-12).reverse())
const taskWorkerSessions = computed(() => (taskDetail.value?.live?.sessions || []).filter((s) => s.kind === 'worker').slice(-40).reverse())
const taskSystemSessions = computed(() => (taskDetail.value?.live?.sessions || []).filter((s) => s.kind === 'system').slice(-12).reverse())
const taskBoard = computed(() => [...(taskDetail.value?.state.activity || [])].reverse().slice(0, 80))

function fmtTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

interface TaskApproval { id: string; tool: string; args?: string; cwd?: string; created_at?: string }
const taskApprovals = ref<TaskApproval[]>([])
async function fetchTaskApprovals() {
  if (!selectedId.value) { taskApprovals.value = []; return }
  try {
    const response = await fetch(`/api/agent/approvals?session_id=${encodeURIComponent(selectedId.value)}`, { signal: AbortSignal.timeout(8000) })
    const data = await response.json()
    taskApprovals.value = Array.isArray(data?.approvals) ? data.approvals : []
  } catch { taskApprovals.value = [] }
}
async function decideApproval(id: string, allow: boolean) {
  try {
    await fetch('/api/agent/approvals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, allow }),
      signal: AbortSignal.timeout(8000),
    })
  } catch { /* the inbox is the source of truth; a failed decision just stays pending */ }
  void fetchTaskApprovals()
}

const taskReport = ref('')
const taskReportBusy = ref(false)

// ---- task list: search + status filter + count ------------------
const taskSearch = ref('')

/**
 * The ten task tabs.
 *
 * Derived rather than hand-written so two things stay in one place: the craft tab only
 * exists for craft tasks (it used to be a `v-if` in the middle of the button row), and the
 * finding / approval counts come from the same arrays the panels render.
 */
const taskTabs = computed(() => {
  const base: Array<{ id: TaskDetailTab; label: string; badge?: number | string }> = [
    { id: 'sessions', label: t('agent.page.taskTabSessions') },
    { id: 'overview', label: t('agent.page.taskTabOverview') },
    { id: 'plans', label: t('agent.page.taskTabPlans') },
    { id: 'graph', label: t('agent.page.taskTabGraph') },
    { id: 'board', label: t('agent.page.taskTabBoard') },
    { id: 'findings', label: t('agent.page.taskTabFindings'), badge: taskFindings.value.length || undefined },
    { id: 'assets', label: t('agent.page.taskTabAssets') },
    { id: 'approvals', label: t('agent.page.taskTabApprovals'), badge: taskApprovals.value.length || undefined },
  ]
  if (taskDetail.value?.state.kind === 'craft') {
    base.push({ id: 'craft', label: t('agent.page.craftTab') })
  }
  base.push({ id: 'report', label: t('agent.page.taskTabReport') })
  return base
})
const taskStatusFilter = ref('')
const sidebarTab = ref<'sessions' | 'tasks'>('sessions')

/**
 * Items for the sidebar switch.
 *
 * Same shape `ButtonGroup` takes everywhere else, with the running-task count carried in
 * `badge`. It used to be an absolutely-positioned span inside a hand-written nav, which
 * meant the badge could not participate in the item's layout.
 */
const sidebarTabItems = computed(() => [
  { id: 'sessions', label: t('agent.page.sidebarChats'), tone: 'ghost' as const },
  {
    id: 'tasks',
    label: t('agent.page.tasksTitle'),
    tone: 'ghost' as const,
    badge: reconRunningCount.value ? (reconRunningCount.value > 9 ? '9+' : reconRunningCount.value) : undefined,
  },
])

/**
 * Is the right pane showing a task instead of a conversation?
 *
 * A task is a tree — planner rounds, worker intents, tool calls — and it needs
 * the width. While one is open the chat header, transcript and composer step
 * aside rather than stacking above it.
 */
const showingTask = computed(() => !!taskSelectedId.value)

/**
 * A session with nothing said in it yet.
 *
 * An empty conversation that pins the composer to the bottom of a tall pane
 * looks like a chat that lost its history. Centring the greeting and the input
 * together is what every chat product does, and it says "start here" without a
 * sentence explaining it.
 */
const isEmptyChat = computed(() =>
  !showingTask.value
  && !activeSub.value
  && !turnsLoading.value
  // A message that has been sent but not yet echoed back as a turn is not
  // "nothing said": without this the header and the transcript swap in and out
  // while the first reply is arriving.
  && !busy.value
  && turns.value.length === 0
  && !contextSummary.value
  && !currentPlan.value
  && !queuedMessages.value.length
  && !todos.value.length)

// Sidebar width, dragged and remembered. The bounds are what the layout can
// actually take: below 220 the session cards lose their titles, above 520 the
// conversation looks like a side panel.
const SIDEBAR_KEY = 'agent.sidebarWidth'
const SIDEBAR_MIN = 220
const SIDEBAR_MAX = 520
const sidebarWidth = ref(284)
const sidebarResizing = ref(false)
try {
  const saved = Number(window.localStorage.getItem(SIDEBAR_KEY))
  if (Number.isFinite(saved) && saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX) sidebarWidth.value = Math.round(saved)
} catch { }
function resetSidebarWidth(): void {
  sidebarWidth.value = 284
  try { window.localStorage.setItem(SIDEBAR_KEY, '284') } catch { }
}
function startSidebarResize(event: PointerEvent): void {
  event.preventDefault()
  sidebarResizing.value = true
  const startX = event.clientX
  const startWidth = sidebarWidth.value
  const move = (moveEvent: PointerEvent) => {
    const next = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, startWidth + (moveEvent.clientX - startX)))
    sidebarWidth.value = Math.round(next)
  }
  const up = () => {
    sidebarResizing.value = false
    try { window.localStorage.setItem(SIDEBAR_KEY, String(sidebarWidth.value)) } catch { }
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    document.body.classList.remove('resizing-sidebar')
  }
  document.body.classList.add('resizing-sidebar')
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}
// Double-click the handle snaps back: the discoverable way to undo a drag.
function onSidebarHandleDblClick(): void { resetSidebarWidth() }

// Poll while the 任务 tab is open — a scan is the one time this view matters,
// and a graph you have to refresh by hand is a report, not a view. Failures
// keep the last read.
let tasksTimer: ReturnType<typeof setInterval> | null = null
watch(sidebarTab, (tab) => {
  if (tasksTimer) { clearInterval(tasksTimer); tasksTimer = null }
  if (tab !== 'tasks') return
  void pollAssessments().catch(() => {})
  tasksTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return
    void pollAssessments().catch(() => {})
    if (taskSelectedId.value) void loadTaskDetail().catch(() => {})
    if (taskDetailTab.value === 'graph' || taskDetailTab.value === 'assets') void fetchRecon().catch(() => {})
  }, 4000)
})

// ---- 会话 tab: the grouped session tree with trace expansion ----------------
/**
 * Whether the task can be started again.
 *
 * Running is excluded (it is already going) and paused is excluded (Resume is the
 * right verb there). Everything else — done, cancelled, failed — means the run
 * is over and starting it again is a legitimate wish.
 */
const canRestartTask = computed(() => {
  const status = taskDetail.value?.state.status
  return status === 'done' || status === 'cancelled' || status === 'failed'
})

interface OpenedSession {
  id: string
  kind: 'main' | 'planner' | 'worker' | 'retest'
  round?: number
  refId?: string
  title?: string
  num?: number
  status?: string
}

/**
 * The session currently opened as its own view, if any.
 *
 * Clicking an agent in the list opens that lane alone and offers a way back —
 * the same shape as opening a chat from a chat list. A panel expanding under the
 * row was the previous behaviour, and it made the transcript compete with the
 * list for the same column.
 */
const openedSession = ref<OpenedSession | null>(null)

const sessionTitle = computed(() => {
  const open = openedSession.value
  if (!open) return ''
  if (open.kind === 'main') return '主 Agent · 编排'
  if (open.kind === 'planner') return `规划 Planner · 态势研判 #${open.round || 0}`
  if (open.kind === 'retest') return `复测 · ${open.title || ''}`.trim()
  return `#${open.num ?? ''} ${open.title || ''}`.trim()
})

function openSession(session: OpenedSession): void {
  openedSession.value = session
  taskTraceSteps.value = []
  if (session.kind === 'worker' && session.refId) void toggleSessionTrace({ id: session.id, refId: session.refId, kind: 'worker' })
  // A retest lane's `refId` is the retest id; its history is keyed by finding, so
  // find the finding first and then load that history.
  if (session.kind === 'retest' && session.refId) void loadRetestHistoryForRetest(session.refId)
}

async function loadRetestHistoryForRetest(retestId: string): Promise<void> {
  const rows = taskFindings.value
  for (const finding of rows) {
    if (!findingRetests.value[finding.id]) await loadRetests(finding.id)
    const history = findingRetests.value[finding.id] || []
    if (history.some((entry) => entry.id === retestId)) {
      // Re-key the view onto the finding so the list above resolves.
      if (openedSession.value?.kind === 'retest') {
        openedSession.value = { ...openedSession.value, refId: finding.id }
      }
      return
    }
  }
}

function closeSession(): void {
  openedSession.value = null
  taskTraceSteps.value = []
}
/**
 * The worker's own record of what it ran.
 *
 * `tool` is the field that makes this look like an agent transcript rather than a
 * summary: a call with a tool name is drawn as a tool card (name, command body,
 * result), and `step` means the worker reported a sentence rather than a call.
 * Older traces have no `tool`, which lands them on the sentence rendering.
 */
const taskTraceSteps = ref<Array<{ tool?: string; action: string; detail: string; ok: boolean; at?: string }>>([])
const taskTraceLoading = ref(false)
const taskWorkerRows = computed(() => {
  const workers = (taskDetail.value?.live?.sessions || []).filter((s) => s.kind === 'worker')
  return workers.map((entry, index) => ({ ...entry, num: index + 1 }))
})
const taskPlannerRows = computed(() => (taskDetail.value?.live?.sessions || []).filter((s) => s.kind === 'planner').slice().reverse())

/**
 * Retests are sessions of their own: each one ran against a different question,
 * so it gets a lane next to the planners and workers instead of a line under a
 * finding. Newest first, like the others.
 */
const taskRetestRows = computed(() =>
  (taskDetail.value?.live?.sessions || []).filter((s) => s.kind === 'retest').slice().reverse(),
)
/**
 * The main-agent console: the operator's messages and the agent's own steps, in
 * order. This is the one lane where a person can talk back, so it is rendered as
 * a conversation rather than a log.
 */
/**
 * Findings and their retest history for the open task.
 *
 * The task carries finding nodes, but a retest addresses the durable row, so
 * the list is read from the store through the assessments tool rather than
 * derived from the graph.
 */
const taskFindings = ref<Array<{ id: string; text: string; assets: string[] }>>([])
const findingRetests = ref<Record<string, Array<{ id: string; status: string; verdict?: string; summary?: string; evidence?: string; error?: string; createdAt: string }>>>({})
const retestBusy = ref<string>('')
const retestError = ref('')

async function loadFindings() {
  if (!taskSelectedId.value) { taskFindings.value = []; return }
  try {
    const result = await runAssessments({ action: 'findings', id: taskSelectedId.value })
    taskFindings.value = Array.isArray(result?.findings) ? result.findings : []
  } catch {
    taskFindings.value = []
  }
}

async function loadRetests(findingId: string) {
  try {
    const result = await runAssessments({ action: 'retests', finding_id: findingId })
    const rows = Array.isArray(result?.retests) ? result.retests : []
    findingRetests.value = { ...findingRetests.value, [findingId]: rows }
  } catch {
    findingRetests.value = { ...findingRetests.value, [findingId]: [] }
  }
}

/** A retest is one call that starts and finishes; the button shows that window. */
async function startRetest(findingId: string) {
  if (retestBusy.value) return
  retestBusy.value = findingId
  retestError.value = ''
  try {
    const result = await runAssessments({ action: 'retest', finding_id: findingId })
    if (result?.error) retestError.value = result.error
    await loadRetests(findingId)
  } catch (e: any) {
    retestError.value = e?.message || String(e)
  } finally {
    retestBusy.value = ''
  }
}

/**
 * What the scope field expects.
 *
 * An engineering task changes files, so its targets are paths and module names;
 * a recon task sweeps a network, so its targets are URLs and ranges. Putting
 * the examples in the template as a ternary made the attribute parser choke on
 * the newline entity inside a quoted string.
 */
const newTaskPlaceholder = computed(() =>
  newTaskKind.value === 'engineering'
    ? 'src/analysis' + String.fromCharCode(10) + 'core/internal/gateway'
    : 'https://a.example' + String.fromCharCode(10) + '10.0.0.0/24',
)

/**
 * A planner round as a conversation.
 *
 * Activity is a flat log with a round number on each entry, so filtering by round
 * gives one round's transcript: what the planner decided and what the workers
 * brought back before it decided again.
 */
const taskPlannerTurns = computed(() => {
  const round = openedSession.value?.round
  const activity = (taskDetail.value?.state?.activity || []) as Array<{ at: string; round: number; kind: string; text: string }>
  return activity
    .filter((entry) => (round == null ? true : entry.round === round))
    .filter((entry) => entry.kind === 'operator' || entry.kind === 'planner' || entry.kind === 'fact' || entry.kind === 'finding' || entry.kind === 'intent')
    .slice(-60)
    .map((entry) => ({
      at: entry.at,
      from: entry.kind === 'operator' ? ('operator' as const) : ('agent' as const),
      text: entry.text,
    }))
})

const taskMainTurns = computed(() => {
  const activity = (taskDetail.value?.state?.activity || []) as Array<{ at: string; round: number; kind: string; text: string }>
  const rows = activity
    .filter((entry) => entry.kind === 'operator' || entry.kind === 'planner' || entry.kind === 'system')
    .map((entry) => ({
      at: entry.at,
      from: entry.kind === 'operator' ? 'operator' as const : 'agent' as const,
      text: entry.text,
    }))
  return rows
})

const taskSystemRows = computed(() => (taskDetail.value?.live?.sessions || []).filter((s) => s.kind === 'system').slice().reverse())
// Findings are read when the tab is opened rather than on every poll: a retest
// history can be long and nobody needs it while looking at the graph.
watch(taskDetailTab, (tab) => {
  if (tab === 'findings' && taskSelectedId.value) void loadFindings()
})

async function toggleSessionTrace(entry: { id: string; refId?: string; kind: string }) {
  taskTraceSteps.value = []
  taskTraceSteps.value = []
  if (entry.kind !== 'worker' || !entry.refId || !taskSelectedId.value) return
  taskTraceLoading.value = true
  try {
    const payload = await runAssessments({ action: 'trace', id: taskSelectedId.value, intent_id: entry.refId })
    taskTraceSteps.value = Array.isArray(payload?.steps) ? payload.steps : []
  } catch { taskTraceSteps.value = [] }
  finally { taskTraceLoading.value = false }
}
async function generateTaskReport(save: boolean) {
  if (!taskSelectedId.value) return
  taskReportBusy.value = true
  taskError.value = ''
  try {
    const result = await runAssessments({ action: 'report', id: taskSelectedId.value, ...(save ? {} : { preview: true }) })
    if (save && result.path) {
      taskReport.value = ''
      showToast(t('agent.page.taskReportSaved'), 4000)
    } else {
      taskReport.value = String(result.markdown || '')
    }
  } catch (e: any) {
    taskError.value = e?.message || String(e)
  } finally {
    taskReportBusy.value = false
  }
}

watch(taskDetailTab, (tab) => {
  if (tab === 'graph' || tab === 'assets') {
    // The sidebar canvas is narrow — fit the fresh graph once it lands, not the
    // stale one that was on screen when the tab was clicked.
    void fetchRecon().catch(() => {}).finally(() => {
      if (taskDetailTab.value === 'graph') void nextTick().then(() => reconFit())
    })
  }
  if (tab === 'approvals') void fetchTaskApprovals()
})
const hostPos = ref(loadBrowserPosKey('0kay.agent.host.pos') || { x: Math.max(16, (window.innerWidth || 1280) - 336), y: 392 })
const hostSize = ref(loadBrowserSizeKey('0kay.agent.host.size') || { w: 360, h: 360 })
const hostHandlers = makeWindowHandlers(hostPos, hostSize, '0kay.agent.host.pos', '0kay.agent.host.size')
const onHostDown = hostHandlers.down
const onHostResizeDown = hostHandlers.rdown
const hostPanelStyle = computed(() => ({ translate: `${hostPos.value.x}px ${hostPos.value.y}px`, width: `${hostSize.value.w}px`, height: `${hostSize.value.h}px` }))
function loadOptions() {
  try {
    const saved = JSON.parse(localStorage.getItem(`0kay.agent.editor:${selectedId.value}`) || localStorage.getItem(`0kay.agent.options:${selectedId.value}`) || '{}')
    executorId.value = saved.executor_id || ''; workdir.value = saved.workdir || ''
    intensity.value = savedIntensity(saved.thinking_intensity); modelId.value = saved.model_id || 'MOCR'
    permissionMode.value=saved.permission_mode==='full_access'?'full_access':'normal'
    draft.value=saved.draft || ''
    if (saved.kind === 'plan' || saved.kind === 'work' || saved.kind === 'agent') { taskKind.value = saved.kind; agentSubKind.value = saved.kind === 'agent' ? (saved.mode || 'general') : agentSubKind.value }
    else if (saved.mode === 'plan' || saved.mode === 'work') { taskKind.value = saved.mode }
    else { taskKind.value = 'agent'; agentSubKind.value = saved.mode || 'general' }
  } catch { executorId.value='';workdir.value='';intensity.value=50;modelId.value='MOCR';draft.value='';taskKind.value='agent';agentSubKind.value='general' }
}
// Applied at setup, not in onMounted: the refs' defaults (agent / 通用 Agent)
// would otherwise paint for one frame before the saved values land — that was
// the flash when the settings gear opened.
loadOptions()
const providerNames = ref<Record<string, string>>({})
function modelLabel(model: { id: string; provider: string; provider_id?: string; provider_name?: string }) {
  const name = model.provider_name
    || (model.provider_id ? providerNames.value[model.provider_id] : '')
    || model.provider_id || model.provider
  return `${name}/${model.id}`
}
const modelOptions = computed(() => models.value.map(model => ({ id: model.id, label: modelLabel(model), window: windowFor(model) })))
/** Same list, reshaped for AppSelect, which keys on `value`. */
const modelSelectOptions = computed(() => modelOptions.value.map(option => ({ value: option.id, label: option.label })))

/** Which models the picker shows a window for. Filled by `fetchModelWindows`. */
function windowFor(model: { id: string; provider_id?: string; provider?: string }) {
  return modelWindows.value[windowKey(model.provider_id || model.provider || '', model.id)] || null
}

/**
 * Resolve the window for every model the picker lists, one provider at a time.
 *
 * Batched per provider on purpose: this endpoint's catalogue has 208 models on one
 * provider, and asking per model would be 208 round trips to fill one dropdown. A failure
 * is silent — the picker still lists the models, the number is simply absent.
 */
async function fetchModelWindows() {
  const byProvider = new Map<string, string[]>()
  for (const model of models.value) {
    const providerId = model.provider_id || model.provider
    if (!providerId || !model.id) continue
    const list = byProvider.get(providerId) || []
    list.push(model.id)
    byProvider.set(providerId, list)
  }
  await Promise.all([...byProvider.entries()].map(async ([providerId, ids]) => {
    try {
      const response = await fetch(`/api/agent/context/windows?provider_id=${encodeURIComponent(providerId)}`)
      if (!response.ok) return
      const data = await response.json()
      const next = { ...modelWindows.value }
      for (const entry of data?.windows || []) {
        if (!entry?.model) continue
        next[windowKey(providerId, String(entry.model))] = { window: Number(entry.window) || 0, source: String(entry.source || '') }
      }
      modelWindows.value = next
    } catch { }
  }))
}
async function fetchModels() {
  try {
    const response = await fetch('/api/models')
    if (!response.ok) throw new Error(t('agent.page.modelCatalogHttp', { status: response.status }))
    models.value = (await response.json()).models || []
  } catch (e: any) { error.value = e.message }
  try {
    const response = await fetch('/api/providers')
    if (response.ok) {
      const providers: any[] = (await response.json()).providers || []
      const names: Record<string, string> = {}
      for (const provider of providers) if (provider.name && provider.id) names[provider.id] = provider.name
      providerNames.value = names
    }
  } catch { }
  void fetchModelWindows()
}
function options() { const level=intensity.value===0?'off':intensity.value<35?'low':intensity.value<62.5?'medium':intensity.value<87.5?'high':'max';return { executor_id: executorId.value, workdir: workdir.value.trim(), thinking_intensity: level, model_id: modelId.value, permission_mode:permissionMode.value, language:locale.value } }
const busy = ref(false)
const error = ref('')
const showArchived = ref(false)
const subStack = ref<TaskRow[]>([])
/** The agent chip list is folded away until asked for. */
const chipsOpen = ref(false)

/**
 * A conversation-level intent panel.
 *
 * The ledger was rendered inside every turn that carried one, so a long session showed the
 * same list over and over, each copy a snapshot of that moment. An intent list is not
 * per-message state: it is the answer to "what did I ask for, and how far has it got", which is
 * a property of the conversation. The panel shows the newest ledger in the session and lives in
 * the side rail with the other session-level views.
 */
const intentOpen = ref(false)

/** The newest turn in this session that recorded a ledger, with its parsed contents. */
const currentIntent = computed(() => {
  for (let i = visibleTurns.value.length - 1; i >= 0; i--) {
    const turn = visibleTurns.value[i]
    const parsed = turnIntents(turn)
    if (parsed.intents.length || parsed.review) return { turn, ...parsed }
  }
  return null
})

/**
 * Whether the ledger panel may be edited.
 *
 * The ledger belongs to a turn row, and only the executor that ran that turn can
 * rewrite it. A turn from another executor, or a session whose agent is gone,
 * therefore shows the list read-only rather than an edit button that would fail
 * on save.
 */
const intentEditable = computed(() => !!(currentIntent.value && steerTarget.value
  && currentIntent.value.turn.session_id === selectedId.value))
const intentSaving = ref(false)
const intentSaveError = ref('')

/**
 * Save a human's version of the ledger.
 *
 * The rows are sent as they are and the agent recomputes the rate from them —
 * the same rule the model works under, so an edit cannot buy a completion
 * percentage the rows do not support.
 */
async function saveIntents(rows: Array<{ id: string; description: string; status: string; method?: string; evidence?: string; source?: string }>, approach: string) {
  const turn = currentIntent.value?.turn
  if (!turn) return
  intentSaving.value = true
  intentSaveError.value = ''
  try {
    await store.saveIntents(turn.task_id, rows, approach, turn.session_id || '')
  } catch (error: any) {
    intentSaveError.value = error?.message || String(error)
  } finally {
    intentSaving.value = false
  }
}

/** Which turn the panel is describing, so the reader knows how current it is. */
const intentTurnLabel = computed(() => {
  const turn = currentIntent.value?.turn
  return turn?.started_at ? time(turn.started_at) : ''
})
const activeSub = computed<TaskRow | null>(() => subStack.value[subStack.value.length - 1] || null)
const transcript = ref<HTMLElement | null>(null)
const session = computed(() => store.sessions.find(item => item.session_id === selectedId.value))
const {
  pickFiles, removeAttachment, addFiles, onFilesPicked, onPaste,
  dragDepth, dropping, onDragEnter, onDragOver, onDragLeave, onDropFiles, dropQueued, autosizeComposer,
} = useComposer({
  // The state declared at the top of the file; the composable only owns behaviour.
  draft, attachments, uploading, attachError, fileInput, queuedMessages, composerArea,
  busy,
  archived: computed(() => session.value?.state === 'archived'),
  friendlyError: (message) => friendlyError(message),
})

// These two belong to the composer, so they run here rather than at the top of
// the file: `draft` and `autosizeComposer` are destructured just above, and a
// `const` read before its declaration is a TDZ error at module evaluation.
watch(draft, () => void nextTick(autosizeComposer))
onMounted(autosizeComposer)

const isLife = (item: TaskRow) => item.caller_id !== 'webui'
const sessions = computed(() => store.sessions.filter(item =>
  (showArchived.value ? item.state === 'archived' : item.state !== 'archived') &&
  (source.value === 'all' || (source.value === 'life' ? isLife(item) : !isLife(item))) &&
  (item.prompt || '').toLowerCase().includes(search.value.toLowerCase())))

const workspaces = ref<WorkspaceRow[]>([])
const {
  collapsed, expandedGroups, orderMode, setOrderMode, sessionState,
  sessionGroups, toggleGroup, isExpanded, toggleExpanded, visibleSessions,
} = useSessionList({
  sessions,
  tasks: computed(() => store.tasks),
  workspaces,
  selectedId,
  notifyDone: (text) => notifyDone(text),
  t: (key, named) => t(key, named as Record<string, unknown>),
})
const workspacePick = ref(false)
/**
 * A Build that is waiting for a folder.
 *
 * Set while the picker is open for a build; `selectDirectory` resolves it with
 * the chosen path and `closeBrowser` resolves it with null. One slot is enough:
 * two builds cannot be waiting at once, because the button is disabled while a
 * run is in flight.
 */
let buildPickResolve: ((path: string | null) => void) | null = null
const buildPick = computed(() => buildPickResolve !== null)
function settleBuildPick(path: string | null) {
  const resolve = buildPickResolve
  buildPickResolve = null
  if (resolve) resolve(path)
}
/**
 * Resolve the folder a build should write into.
 *
 * Default is `<home>/0kay-agent/<project>/`. The home directory comes from the
 * executor's `workspace_browse` reply — the browser has no business guessing a
 * home path, and a wrong guess would drop the build into the repo. That reply
 * is fetched through the same call the dialog uses, so there is one source.
 */
function buildProjectName(project: string): string {
  return String(project || '').trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'project'
}

/** The suffix the plan tool writes; the Build button in the file panel keys off it. */
const PLAN_SUFFIX = '.plan.md'
/** Only the suffix counts — prose that merely discusses a plan is not a plan. */
function isPlanFile(path: string | undefined): boolean {
  return !!path && String(path).toLowerCase().endsWith(PLAN_SUFFIX)
}
/**
 * The project a plan file belongs to, from its own name.
 *
 * `billing_20261128-1530.plan.md` is the `billing` project. The timestamp is
 * stripped so two plans for one project propose the same workspace instead of
 * two folders named after their timestamps.
 */
function planProjectFromFile(path: string | undefined): string {
  if (!path) return ''
  const base = String(path).split(/[\\/]+/).pop() || ''
  return base.replace(new RegExp(`\\${PLAN_SUFFIX}$`, 'i'), '').replace(/_\d{8}-\d{4}$/, '')
}
/**
 * Build from a `.plan.md` in the file manager.
 *
 * Same two steps as the card's button — ask where, then send — because the user
 * asked for one behaviour, not two. The plan text is read from the file rather
 * than from the task row, so a plan edited by hand builds what it now says.
 */
const planBuilding = ref(false)
async function buildFromPlanFile() {
  const path = fileData.value?.path
  if (!isPlanFile(path) || planBuilding.value || busy.value || active.value) return
  planBuilding.value = true
  try {
    // Prefer what the panel is showing: the user may have edited the plan here,
    // and building the file on disk instead would execute the version they just
    // corrected. A save is explicit, so only send what is actually on screen
    // when it is clean — a dirty draft would build uncommitted text silently.
    let text = String(fileText.value || '').trim()
    if (!text || fileDirty.value) {
      const response = await fetch(`/api/agent/file?${treeQuery({ path: path! })}`)
      if (!response.ok) throw new Error(await response.text())
      const data = await response.json()
      text = String(data?.content || '').trim()
    }
    if (!text) throw new Error(t('agent.page.planFileEmpty'))
    const chosen = await askBuildWorkspace(planProjectFromFile(path))
    if (chosen === null) return
    workdir.value = chosen
    await send(`${t('agent.page.planBuildMessage')}\n\n${text}`, undefined, chosen)
  } catch (e: any) {
    error.value = e?.message || String(e)
  } finally {
    planBuilding.value = false
  }
}
async function buildRootPath(): Promise<string> {
  const known = String((directory.value as any)?.build_root || '')
  if (known) return known
  if (!executor.value) return ''
  try {
    const response = await fetch(`/api/agent/workspace?${new URLSearchParams({ executor_id: executor.value.plugin_id, path: executor.value?.host?.workdir || '' })}`)
    if (!response.ok) return ''
    const data = await response.json()
    directory.value = data
    return String((data as any)?.build_root || '')
  } catch { return '' }
}
async function askBuildWorkspace(project: string): Promise<string | null> {
  if (!executor.value) { error.value = t('agent.page.selectOnlineExecutor'); return null }
  const root = await buildRootPath()
  const name = buildProjectName(project)
  // The build root does not exist until the first build makes it. Create it now
  // rather than opening a picker on a missing folder: the reply from browse
  // reports which segments are missing, and making them is what the default is
  // supposed to do — asking the user to click "new folder" for a folder the
  // system itself named is busywork.
  if (root) await ensureBuildDir(root, name)
  const start = root || executor.value?.host?.workdir || ''
  return new Promise<string | null>((resolve) => {
    buildPickResolve = resolve
    void browse(start).then(() => {
      if (root && name && !browserError.value) folderName.value = name
    })
  })
}
/**
 * Create `root/name` if it is not there, one segment at a time.
 *
 * `workspace_mkdir` needs an existing parent, so this walks the missing
 * segments in order. Failures fall through to the picker: a read-only home is
 * a real answer, and the user can still choose somewhere else.
 */
async function ensureBuildDir(root: string, name: string) {
  if (!executor.value) return
  const id = executor.value.plugin_id
  const segments = `${root}/${name}`.split(/[\\/]+/).filter(Boolean)
  // Start from the shortest existing prefix so a missing `0kay-agent` and a
  // missing project folder are both handled by the same loop.
  let index = 0
  if (/^[A-Za-z]:$/.test(segments[0] || '')) index = 1
  let current = segments.slice(0, index).join('/')
  if (!current) return
  current += '/'
  for (; index < segments.length; index += 1) {
    const parentPath = current.replace(/\/$/, '')
    current += segments[index]
    try {
      const response = await fetch(`/api/agent/workspace?executor_id=${encodeURIComponent(id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: parentPath, name: segments[index] }),
      })
      // Already exists is the success case for a default that is sometimes
      // there; anything else is worth leaving to the picker.
      if (!response.ok) return
    } catch { return }
    current += '/'
  }
}
function workspaceQuery(): string { return executor.value?.plugin_id ? `executor_id=${encodeURIComponent(executor.value.plugin_id)}` : '' }
async function fetchWorkspaces() {
  try {
    const query = workspaceQuery()
    const response = await fetch(`/api/agent/workspaces${query ? `?${query}` : ''}`)
    if (!response.ok) return
    const data = await response.json()
    workspaces.value = Array.isArray(data?.workspaces) ? data.workspaces : []
  } catch (e) {
    // An empty list from a failed fetch reads as "no workspaces"; say so once.
    if (!workspaces.value.length) workspaceError.value = String((e as Error)?.message || e)
  }
}
async function workspaceAction(action: string, payload: Record<string, unknown> = {}) {
  const response = await fetch('/api/agent/workspaces', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, action, ...(executor.value ? { executor_id: executor.value.plugin_id } : {}) }),
  })
  if (!response.ok) throw new Error(await response.text())
  await fetchWorkspaces()
  return response.json()
}
async function addWorkspace() {
  if (!executor.value) { error.value = t('agent.page.selectOnlineExecutor'); return }
  workspacePick.value = true
  await browse('')
}
async function createIn(workspaceId: string) {
  const workspace = workspaces.value.find(row => row.id === workspaceId)
  if (workspace) { workdir.value = workspace.path; executorId.value = executor.value?.plugin_id || executorId.value }
  await create()
}
const renameOpen = ref(false)
const renameValue = ref('')
const renameTarget = ref<WorkspaceRow | null>(null)
const renameInput = ref<HTMLInputElement | null>(null)
function openRename(workspace: WorkspaceRow) {
  renameTarget.value = workspace
  renameValue.value = workspace.title
  renameOpen.value = true
  void nextTick(() => renameInput.value?.focus())
}
async function confirmRename() {
  const workspace = renameTarget.value
  const title = renameValue.value.trim()
  if (!workspace || !title) return
  try { await workspaceAction('rename', { id: workspace.id, to: title }) } catch (e: any) { error.value = e.message }
  renameOpen.value = false
}
function cancelRename() { renameOpen.value = false }
function onRenameKey(event: KeyboardEvent) { if (event.key === 'Escape') { event.preventDefault(); cancelRename() } }
async function deleteWorkspace(workspace: WorkspaceRow) {
  const ok = await confirm({
    title: t('agent.page.removeWorkspace'),
    message: t('agent.page.removeWorkspaceMessage'),
    confirmLabel: t('agent.page.remove'), danger: true,
  })
  if (!ok) return
  try { await workspaceAction('delete', { id: workspace.id }) } catch (e: any) { error.value = e.message }
}
let dragWorkspace = ''
const dragOverId = ref('')
function onGroupDragStart(id: string) { dragWorkspace = id }
function onGroupDragOver(id: string) { if (dragWorkspace && dragWorkspace !== id) dragOverId.value = id }
function onGroupDragEnd() { dragWorkspace = ''; dragOverId.value = '' }
async function onGroupDrop(targetId: string) {
  const source = dragWorkspace
  dragWorkspace = ''
  dragOverId.value = ''
  if (!source || source === targetId) return
  try { await workspaceAction('reorder', { id: source, before: targetId }) } catch (e: any) { error.value = e.message }
}
let workspaceTimer: ReturnType<typeof setInterval> | null = null
watch([executor, () => store.sessions.length], () => void fetchWorkspaces())

const contentMatches = ref<Array<{ session_id: string; title: string; snippet: string }>>([])
let searchTimer: ReturnType<typeof setTimeout> | null = null
watch(search, (value) => {
  if (searchTimer) clearTimeout(searchTimer)
  const query = String(value || '').trim()
  if (!query) { contentMatches.value = []; return }
  searchTimer = setTimeout(async () => {
    try {
      const response = await fetch(`/api/agent/sessions/search?q=${encodeURIComponent(query)}`)
      if (!response.ok) return
      const data = await response.json()
      contentMatches.value = Array.isArray(data?.matches) ? data.matches : []
    } catch { }
  }, 250)
})
const searchResults = computed(() => {
  const rows = [...sessions.value]
  const seen = new Set(rows.map(row => row.session_id))
  for (const match of contentMatches.value) {
    if (seen.has(match.session_id)) continue
    const row = store.sessions.find(item => item.session_id === match.session_id)
    if (row) { rows.push(row); seen.add(match.session_id) }
  }
  return rows
})
const snippetFor = (id?: string) => contentMatches.value.find(match => match.session_id === id)?.snippet || ''

async function forkSession(item: TaskRow) {
  if (!item.session_id || busy.value) return
  busy.value = true; error.value = ''
  try {
    const response = await fetch('/api/agent/sessions/fork', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: item.session_id, ...(executor.value ? { executor_id: executor.value.plugin_id } : {}) }) })
    if (!response.ok) throw new Error(await response.text())
    const data = await response.json()
    await store.fetchAgents()
    if (data?.session_id) choose(data.session_id)
  } catch (e: any) { error.value = e.message }
  finally { busy.value = false }
}
async function moveSessionTo(item: TaskRow, workspaceId: string) {
  if (!item.session_id || !workspaceId) return
  try { await workspaceAction('move-session', { session: item.session_id, to: workspaceId }) } catch (e: any) { error.value = e.message }
}
const turns = computed(() => store.tasks.filter(item => item.kind === 'agent' && item.session_id === selectedId.value)
  .sort((a,b) => (a.started_at || '').localeCompare(b.started_at || '') || a.task_id.localeCompare(b.task_id)))
const turnsLoading = computed(() => !!selectedId.value && store.turnsPending[selectedId.value] === true && !turns.value.length)

const editingId = ref('')
const editDraft = ref('')
const editArea = ref<HTMLTextAreaElement | null>(null)
const superseded = ref<Set<string>>(new Set())
const supersededKey = (id: string) => `0kay.agent.superseded:${id}`
function loadSuperseded(id: string) {
  try { superseded.value = new Set(JSON.parse(localStorage.getItem(supersededKey(id)) || '[]')) }
  catch { superseded.value = new Set() }
}
function markSuperseded(taskId: string) {
  const next = new Set(superseded.value)
  next.add(taskId)
  superseded.value = next
  try { localStorage.setItem(supersededKey(selectedId.value), JSON.stringify([...next])) } catch { }
}
const visibleTurns = computed(() => turns.value.filter(turn => !superseded.value.has(turn.task_id)))
function canEdit(turn: TaskRow): boolean {
  if (busy.value || active.value || session.value?.state === 'archived') return false
  const last = visibleTurns.value[visibleTurns.value.length - 1]
  return !!last && last.task_id === turn.task_id
}
function startEdit(turn: TaskRow) {
  editingId.value = turn.task_id
  editDraft.value = (turn.prompt || '').replace(/^\[thinking_intensity=\w+\]\s*/, '')
  void nextTick(() => {
    editArea.value?.focus()
    editArea.value?.setSelectionRange(editDraft.value.length, editDraft.value.length)
  })
}
function cancelEdit() { editingId.value = ''; editDraft.value = '' }
async function submitEdit(turn: TaskRow) {
  const text = editDraft.value.trim()
  if (!text || busy.value) return
  const files = turn.attachments?.length
    ? turn.attachments.map(file => ({ name: file.name, url: file.url, mime: file.mime || 'application/octet-stream', size: file.size ?? 0 }))
    : undefined
  cancelEdit()
  await send(text, files)
  markSuperseded(turn.task_id)
}
const toast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null
function showToast(text: string, duration = 1600) {
  toast.value = text
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, duration)
}
// Notifications pushed by the agent's session tool ride the task stream as
// `notification` rows; the store turns them into toasts, this consumes them.
watch(() => store.toasts.length, () => {
  for (const item of [...store.toasts]) {
    showToast(item.text, 5000)
    store.dismissToast(item.id)
  }
})

// ---- assessment task indicator ---------------------------------------------
// A background assessment must be visible even with the panel closed: the dock
// button carries a count while one runs, and finishing one — done, failed or
// cancelled — raises a toast, whichever tab or panel state you are in.
const assessmentRows = ref<Array<{ id: string; objective: string; status: string; createdAt: string; endedAt?: string; stopped?: string; error?: string; goalProgress?: { met: number; total: number }; findingsCount?: number; permissionMode?: string }>>([])
const assessmentRowsFiltered = computed(() => {
  const q = taskSearch.value.trim().toLowerCase()
  const status = taskStatusFilter.value
  return assessmentRows.value.filter((row) => {
    if (status && row.status !== status) return false
    if (!q) return true
    return row.objective.toLowerCase().includes(q) || row.id.toLowerCase().includes(q)
  })
})
const assessmentPrev = new Map<string, string>()
let disposeHintPositioning: (() => void) | null = null
let assessmentTimer: ReturnType<typeof setInterval> | null = null
const reconRunningCount = computed(() => assessmentRows.value.filter((row) => row.status === 'running').length)
async function pollAssessments() {
  // The tasks tab is not scoped to the open conversation: a task created in one
  // session used to vanish from the list as soon as another conversation was
  // selected, which reads as data loss. `all` asks for every session's tasks.
  try {
    const payload = await runAssessments({ action: 'list', all: true })
    const rows: Array<{ id: string; objective: string; status: string; createdAt: string; endedAt?: string; stopped?: string; error?: string; goalProgress?: { met: number; total: number }; findingsCount?: number; permissionMode?: string }> = Array.isArray(payload?.tasks) ? payload.tasks : []
    for (const row of rows) {
      const before = assessmentPrev.get(row.id)
      if (before === 'running' && row.status !== 'running') {
        const label = row.status === 'done'
          ? t('agent.page.taskDoneToast')
          : row.status === 'failed' ? t('agent.page.taskFailedToast') : t('agent.page.taskCancelledToast')
        showToast(`✦ ${row.objective.slice(0, 60)} — ${label}`, 6000)
      }
      assessmentPrev.set(row.id, row.status)
    }
    assessmentRows.value = rows
  } catch { /* the indicator is cosmetic; a failed poll just keeps the last state */ }
}

async function copyMessage(text?: string) {
  const value = (text || '').trim()
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    const area = document.createElement('textarea')
    area.value = value
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    try { document.execCommand('copy') } catch { }
    area.remove()
  }
  showToast(t('agent.page.copied'))
}
const active = computed(() => store.tasks.find(item => item.session_id===selectedId.value && ['agent','compact'].includes(item.kind || '') && ['running','pending'].includes(item.state)))

/** Self-reported progress of the running task, keyed by session. */
const progressBySession = computed(() => {
  const map: Record<string, { percent: number; note: string; phase: string }> = {}
  for (const row of store.tasks) {
    if (!row.session_id || typeof row.progress !== 'number') continue
    if (!['running', 'pending'].includes(row.state)) continue
    const percent = Math.max(0, Math.min(100, Math.round(Number(row.progress) || 0)))
    map[row.session_id] = { percent, note: row.note || '', phase: row.phase || '' }
  }
  return map
})
const activeProgress = computed(() => (selectedId.value ? progressBySession.value[selectedId.value] || null : null))

/** Short-lived banner: "a run finished while you were looking elsewhere". */
const doneBanner = ref('')
let doneBannerTimer: ReturnType<typeof setTimeout> | undefined
function notifyDone(title: string) {
  doneBanner.value = t('agent.page.runFinished', { title })
  if (doneBannerTimer) clearTimeout(doneBannerTimer)
  doneBannerTimer = setTimeout(() => { doneBanner.value = '' }, 6000)
}

/**
 * The plan a planning run submitted, if this session has one. It stays on the
 * task row, so reopening the session still offers the Build button.
 */
/** The folder the current build was told to use, until the send consumes it. */
const pendingBuildDir = ref('')
const currentPlan = computed<{ title: string; markdown: string; steps: number; demo: string; diagram: string; openQuestions: string[]; project: string } | null>(() => {
  const rows = store.tasks.filter(item => item.session_id === selectedId.value && item.plan)
  if (!rows.length) return null
  const raw = rows[rows.length - 1].plan || ''
  try {
    const parsed = JSON.parse(raw)
    if (!parsed?.markdown) return null
    return {
      title: parsed.title || 'Plan',
      markdown: String(parsed.markdown),
      steps: Number(parsed.steps) || 0,
      demo: parsed.demo_html || '',
      diagram: typeof parsed.diagram === 'string' ? parsed.diagram : '',
      openQuestions: Array.isArray(parsed.open_questions) ? parsed.open_questions.map(String) : [],
      project: typeof parsed.project === 'string' ? parsed.project : '',
    }
  } catch { return null }
})
const { planOpen, planSteps, rejectedSteps, isRejected, toggleStep, buildPlan } = usePlanCard({
  currentPlan,
  busy,
  // The composable only asks whether a run is in flight; passing the task row
  // itself made the parameter type narrower than any truthy value.
  active: computed(() => Boolean(active.value)),
  send: async (text: string) => {
    // Keep the picked folder on the session so the tree and the next turn agree
    // with what the build used. A cancelled pick never reaches here.
    const target = pendingBuildDir.value
    if (target) { workdir.value = target; pendingBuildDir.value = '' }
    await send(text, undefined, target || undefined)
  },
  askWorkspace: async (project: string) => {
    const chosen = await askBuildWorkspace(project)
    pendingBuildDir.value = chosen || ''
    return chosen
  },
  t: (key, named) => t(key, named as Record<string, unknown>),
})
/**
 * Reviewing a plan before building it.
 *
 * A plan is a list of steps, and the useful review is per step: "do these four,
 * not that one". Rejected steps are not deleted — they are handed to the executor
 * as open questions, so the run starts with the disagreement on the record
 * instead of silently skipping work the user actually wanted discussed.
 */
type PlanStep = { n: number; text: string }
// The alias also keeps `>>` out of the SFC parser, which reads it as a shift.
/** Long prompts and replies are clamped to four lines until asked for more. */
const expandedTurns = ref<Set<string>>(new Set())
function toggleTurn(id: string) {
  const next = new Set(expandedTurns.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedTurns.value = next
  // Re-measure after the clamp class changes: collapsing restores the overflow.
  void nextTick(() => {
    const el = document.querySelector(`[data-turn-id="${CSS.escape(id)}"]`)
    measureBubble(el, id)
  })
}

/**
 * Which bubbles are actually cut off at four lines.
 *
 * The button used to appear above 420 characters, which is a guess at the
 * rendered height and wrong in both directions: a wide bubble fits 420 in two
 * lines and got a button that did nothing, a narrow one wrapped the same text
 * into six lines with no way to open it. The element knows, so measure it.
 */
const clampedOverflow = ref<Set<string>>(new Set())
let overflowObserver: ResizeObserver | null = null

function measureBubble(el: Element | null, id: string): void {
  if (!(el instanceof HTMLElement)) return
  // An expanded bubble is unclamped, so it can never overflow: only measure the
  // clamped state, or the button would vanish the moment you opened it.
  if (expandedTurns.value.has(id)) return
  const overflowing = el.scrollHeight - el.clientHeight > 1
  const has = clampedOverflow.value.has(id)
  if (overflowing === has) return
  const next = new Set(clampedOverflow.value)
  if (overflowing) next.add(id)
  else next.delete(id)
  clampedOverflow.value = next
}

/**
 * Vue ref callback for the message body. Runs on mount and on re-render, which
 * is what makes this survive a turn being replaced by the next one.
 */
function watchBubble(el: Element | ComponentPublicInstance | null, id: string): void {
  if (!(el instanceof HTMLElement)) return
  // The ref callback can fire before layout, when both heights are 0. Measure
  // now and again after paint, so the button appears on the first render of a
  // long message rather than only after something else re-renders.
  measureBubble(el, id)
  void nextTick(() => measureBubble(el, id))
  if (typeof ResizeObserver === 'function' && !overflowObserver) {
    overflowObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement
        const key = target.dataset.turnId
        if (key) measureBubble(target, key)
      }
    })
  }
  overflowObserver?.observe(el)
}

onUnmounted(() => {
  overflowObserver?.disconnect()
  overflowObserver = null
})

const runningTasks = computed(() => store.tasks.filter(item => item.session_id === selectedId.value && ['running', 'pending'].includes(item.state) && ['agent', 'compact', 'tool', 'subagent'].includes(item.kind || '')))
const todos = computed<Array<{ content: string; status: string }>>(() => {
  const rows = store.tasks
    .filter(item => item.session_id === selectedId.value && item.kind === 'tool' && (item.prompt || '').trim() === 'todowrite')
    .sort((a, b) => (a.started_at || '').localeCompare(b.started_at || '') || a.task_id.localeCompare(b.task_id))
  const last = rows[rows.length - 1]
  if (!last) return []
  const parse = (raw?: string): any[] => { try { const value = JSON.parse(raw || ''); return Array.isArray(value?.todos) ? value.todos : [] } catch { return [] } }
  const list = parse(last.result).length ? parse(last.result) : parse(last.args)
  return list.filter((item: any) => item && typeof item.content === 'string' && item.status !== 'cancelled')
})
const todoDone = computed(() => todos.value.filter(item => item.status === 'completed').length)
const todoOpen = ref(true)
watch([todos, todoDone], () => {
  todoOpen.value = !(todos.value.length > 0 && todoDone.value === todos.value.length)
})

const contextUsage = ref<ContextUsage | null>(null)
async function fetchContextUsage() {
  if (!selectedId.value) { contextUsage.value = null; return }
  try {
    // 'MOCR' is the sentinel for "let the router pick the model" — it is not a model name, and
    // asking for its window matched nothing and returned the fallback, so the meter read 128k
    // no matter which model actually ran. Omitting the parameter lets the agent answer with the
    // model it is really using.
    const requested = modelId.value && modelId.value !== 'MOCR' ? modelId.value : ''
    const query = `session_id=${encodeURIComponent(selectedId.value)}`
      + (requested ? `&model_id=${encodeURIComponent(requested)}` : '')
    const response = await fetch(`/api/agent/context?${query}`)
    if (response.ok) contextUsage.value = await response.json()
  } catch { }
}
let ctxTimer: ReturnType<typeof setTimeout> | null = null
function scheduleContextUsage() { if (ctxTimer) clearTimeout(ctxTimer); ctxTimer = setTimeout(() => void fetchContextUsage(), 800) }
/** Compact token count; the rule lives with the window match that also prints it. */
const fmtK = formatTokens
const ctxRows = computed(() => {
  const breakdown = contextUsage.value?.breakdown || {}
  const k = (value: unknown) => fmtK(Number(value) || 0)
  return [
    { key: 'system', label: t('agent.page.contextSystemPrompt'), value: k(breakdown.system) },
    { key: 'tools', label: t('agent.page.contextTools'), value: k(breakdown.tools) },
    { key: 'conversation', label: t('agent.page.contextConversation'), value: k(breakdown.conversation) },
    { key: 'mcp', label: 'MCP', value: k(breakdown.mcp) },
    { key: 'skills', label: t('agent.page.contextSkills'), value: k(breakdown.skills) },
  ]
})
/**
 * Where the window number came from.
 *
 * The meter divides by a window it did not measure, and that number can come from four
 * places: a value typed in the provider catalogue, one the provider reported, a guess from
 * the model's name, or the global fallback. Showing only the quotient hid that — 128K for
 * a 1M model looked like a measurement rather than a default. The row names the model it
 * was matched against and which of the four it was.
 */
const ctxMatch = computed(() => windowMatch(contextUsage.value, (key) => t(`agent.page.${key}`)))
const contextSummary = computed(() => {
  const done = store.tasks.filter(item => item.kind === 'compact' && item.session_id === selectedId.value && item.state === 'done' && (item.result || '').trim())
  return done.length ? done.reduce((latest, item) => (item.started_at || '') >= (latest.started_at || '') ? item : latest) : null
})
const CTX_RING_RADIUS = 8
const CTX_RING_CIRCUMFERENCE = 2 * Math.PI * CTX_RING_RADIUS
const contextRatio = computed(() => {
  const limit = Number(contextUsage.value?.window) || 0
  if (!limit) return null
  return Math.max(0, Math.min(1, (Number(contextUsage.value?.tokens) || 0) / limit))
})
const contextRingColor = computed(() => {
  const ratio = contextRatio.value
  if (ratio === null) return ''
  if (ratio > 0.95) return 'var(--md-error)'
  if (ratio > 0.8) return 'var(--md-warning)'
  return 'var(--md-primary)'
})
const stateName = (value: string) => ({ pending: t('agent.page.statePending'), running: t('agent.page.stateRunning'), done: t('agent.page.stateDone'), failed: t('agent.page.stateFailed'), cancelled: t('agent.page.stateCancelled') })[value] || value
const time = (value?: string) => value ? new Date(value).toLocaleString() : ''

/**
 * Short stamp for the session list.
 *
 * `time()` renders a full `toLocaleString`, which in this locale is
 * "2026/11/22 13:25:50" — 19 characters spent on a column that only has room for about
 * five. The demo's list shows `16:04` for today, `昨天` for yesterday and a weekday name
 * before that, which is what a 44px row can actually carry.
 *
 * Kept separate from `time()` rather than replacing it: the message bubbles and the
 * context-summary header show an exact timestamp on purpose, and shortening those would
 * lose information the reader wants.
 */
function shortTime(value?: string) {
  if (!value) return ''
  const at = new Date(value)
  if (Number.isNaN(at.getTime())) return ''
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const ts = at.getTime()
  const day = 86_400_000
  if (ts >= startOfToday) {
    return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  }
  if (ts >= startOfToday - day) return t('agent.page.yesterday')
  if (ts >= startOfToday - day * 6) {
    return t(`agent.page.weekday.${at.getDay()}`)
  }
  return `${at.getMonth() + 1}/${at.getDate()}`
}

const turnFinished = (turn: TaskRow) => ['done', 'failed', 'cancelled'].includes(turn.state)

/**
 * The intent ledger the agent wrote on this turn, as the gate will read it.
 *
 * Two sources, newest wins: the turn row's own `intent` column (what the agent
 * recorded), and any `intent` tool step the agent ran (what it said out loud).
 * Reading both means the strip is still right for turns recorded before the
 * column existed.
 */
function turnIntents(turn: TaskRow): { intents: any[]; rate: number; approach: string; review: any } {
  const fromRow = parseStepJson(turn.intent)
  if (fromRow && Array.isArray(fromRow.intents)) {
    return {
      intents: fromRow.intents,
      rate: Number(fromRow.completionRate) || 0,
      approach: String(fromRow.approach || ''),
      review: parseStepJson(turn.review) || null,
    }
  }
  let latest: any = null
  for (const step of steps(turn)) {
    if ((step.prompt || '').trim() !== 'intent') continue
    const parsed = parseStepJson(step.args) || parseStepJson(step.result)
    if (parsed && Array.isArray(parsed.intents)) latest = parsed
  }
  if (!latest) return { intents: [], rate: 0, approach: '', review: parseStepJson(turn.review) || null }
  const intents = latest.intents
  const score = intents.reduce((sum: number, row: any) => sum + (row.status === 'done' ? 1 : row.status === 'in_progress' ? 0.5 : 0), 0)
  return {
    intents,
    rate: intents.length ? Math.round((score / intents.length) * 100) : 0,
    approach: String(latest.approach || ''),
    review: parseStepJson(turn.review) || null,
  }
}

/**
 * The task a steer message belongs to: the running one.
 *
 * Steering only means something while a task is in flight — the agent drains
 * the queue at its next tool boundary, so a finished task would never read it.
 * Returning null when nothing runs is what lets the composer fall back to
 * "start the next turn" instead of offering an amendment nobody will apply.
 */
const steerTarget = computed<TaskRow | null>(() => {
  return store.tasks.find(item => item.session_id === selectedId.value
    && (item.kind === 'agent' || item.kind === 'agent_session')
    && (item.state === 'running' || item.state === 'pending')) || null
})

/** What the box does right now: a comment on the run, or the next message. */
const composerKind = computed(() => composerMode(!!steerTarget.value))

const steerBusy = ref(false)
const steerNotice = ref('')
/** The queue as the executor reports it, not as this tab remembers sending it. */
const steerEntries = ref<SteerEntry[]>([])
/** Polling the agent's queue while a run is in flight. */
let steerTimer: ReturnType<typeof setInterval> | null = null

/**
 * Re-read the agent's queue.
 *
 * Called on a timer while a task runs, because the drain is the agent's decision:
 * a queued line disappears from its queue when it is applied, and the strip has
 * to stop showing it at that moment rather than after the next send.
 */
async function refreshSteerQueue(): Promise<void> {
  const target = steerTarget.value
  if (!target) {
    if (steerEntries.value.length) steerEntries.value = []
    return
  }
  try {
    const reply = await store.steerQueue(target.task_id)
    const next = Array.isArray(reply.pending) ? reply.pending : []
    // Entries that left the queue were delivered: say so once, so the reader
    // knows the amendment landed instead of wondering where their line went.
    if (deliveredIds(steerEntries.value, next).length && !steerNotice.value) {
      steerNotice.value = t('agent.page.steerApplied')
      window.setTimeout(() => { steerNotice.value = '' }, 4000)
    }
    steerEntries.value = next
  } catch {
    // A 409/503 means the task moved to another executor or ended. The next
    // tick will see it; there is nothing to show the reader here.
  }
}

/**
 * Send one amendment.
 *
 * The button calls this with no argument, so it has to read the merged composer
 * (`draft`). Enter goes through `send()`, which has already cleared the box and
 * passes the text explicitly. Keeping those two paths distinct also avoids
 * erasing anything the user typed while the request was in flight.
 */
async function sendSteer(text?: string): Promise<void> {
  const target = steerTarget.value
  const fromBox = text === undefined
  const line = (text ?? draft.value).trim()
  if (!target || !line) return
  if (fromBox) draft.value = ''
  steerBusy.value = true
  steerNotice.value = ''
  try {
    const reply = await store.steerTask(target.task_id, line, target.session_id || '')
    steerEntries.value = Array.isArray(reply.pending) ? reply.pending : []
    steerNotice.value = t('agent.page.steerQueued')
    window.setTimeout(() => { steerNotice.value = '' }, 4000)
  } catch (error: any) {
    // A task that ended between the click and the request is a fact, not a
    // failure: say it finished and put the line back so it can be sent as a
    // normal message instead of being lost. Do not overwrite newer typing.
    if (!draft.value.trim()) draft.value = line
    steerNotice.value = error?.message || String(error)
    void store.reloadTasks().catch(() => {})
  } finally {
    steerBusy.value = false
  }
}

/**
 * Withdraw one queued instruction, while it is still waiting.
 *
 * Losing the race is not a failure: if the drain picked the entry up between the click and
 * the request, the text was applied, which is what the user wanted from the message even
 * though the undo did not happen. That case says so in the notice instead of showing the
 * server's conflict payload, which used to land in the composer as a JSON blob.
 */
async function withdrawSteer(id: string): Promise<void> {
  const target = steerTarget.value
  if (!target || !id) return
  try {
    const reply = await store.unsteerTask(target.task_id, id)
    steerEntries.value = Array.isArray(reply.pending) ? reply.pending : []
    if (reply.removed === false) {
      steerNotice.value = t('agent.page.steerAlreadyApplied')
      window.setTimeout(() => { steerNotice.value = '' }, 4000)
    }
  } catch (error: any) {
    steerNotice.value = error?.message || String(error)
  }
}

/** Everything waiting above the box: amendments first, then the next message. */
const queuedStrip = computed<QueuedRow[]>(() => queuedRows(steerEntries.value, queuedMessages.value))

// A different conversation is a different queue. Carrying entries across would
// put another session's instruction under this one's textarea.
watch(selectedId, () => { steerEntries.value = [] })

// When the run ends the agent closes its queue, and anything still in it is
// dropped rather than applied to the next task in the session — the queue is
// per task, and a finished task has nothing left to amend. Say how many were
// dropped instead of letting the entry look as if it is still pending.
watch(steerTarget, (next, previous) => {
  if (next?.task_id === previous?.task_id) return
  const dropped = steerEntries.value
  steerEntries.value = []
  if (!next && dropped.length) {
    steerNotice.value = t('agent.page.steerDropped', { n: dropped.length })
    window.setTimeout(() => { steerNotice.value = '' }, 6000)
  }
})

const turnStateIcon = (state: string) => ({ done: '✓', cancelled: '⊘', failed: '✕' } as Record<string, string>)[state] || '•'
function turnDuration(turn: TaskRow): string {
  const start = Date.parse(turn.started_at || '')
  const end = Date.parse(turn.ended_at || '')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return ''
  const total = Math.round((end - start) / 1000)
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`
}

function looksLikeDirectory(path: string): boolean {
  return /[\\/]$/.test(path) || !/\.[A-Za-z0-9]{1,10}$/.test(path)
}
async function openPath(path: string) {
  if (!path) return
  if (looksLikeDirectory(path)) {
    treeOpen.value = true
    await treeReload(path)
    return
  }
  await openFilePreview(path, { confirmDiscard: true })
}
/**
 * Raw URL for one artifact, for the inline preview.
 *
 * `/api/agent/file/raw` streams the bytes, which is what an <img>, the sandboxed frame and the
 * inlined SVG all need. It carries the executor so a session running on another machine reads
 * from that machine rather than from whatever this browser can reach.
 */
function artifactRawUrl(path: string): string {
  return `/api/agent/file/raw?${treeQuery({ path })}`
}
function modelInfo(step: TaskRow) {
  let actual = '', requested = '', reason = ''
  try {
    if (step.args) { const parsed = JSON.parse(step.args); actual = String(parsed.model || ''); requested = String(parsed.requested || ''); reason = String(parsed.fallback || '') }
  } catch { }
  return { actual, requested, reason, fellBack: !!actual && !!requested && actual !== requested }
}
function modelAnnotation(step: TaskRow): string {
  const info = modelInfo(step)
  if (info.fellBack) return t('agent.page.modelFallback', { requested: info.requested, actual: info.actual })
  return info.actual || String(step.prompt || '')
}
function modelReason(step: TaskRow): string { return modelInfo(step).reason }
function steps(turn: TaskRow) {
  return store.tasks.filter(item => item.task_id !== turn.task_id && item.session_id === turn.session_id &&
    item.parent_id === turn.task_id)
    .sort((a,b) => (a.started_at || '').localeCompare(b.started_at || '') || a.task_id.localeCompare(b.task_id))
}
function childSteps(parent: TaskRow | null) {
  if (!parent) return []
  return store.tasks.filter(item => item.task_id !== parent.task_id && item.session_id === parent.session_id &&
    item.parent_id === parent.task_id)
    .sort((a,b) => (a.started_at || '').localeCompare(b.started_at || '') || a.task_id.localeCompare(b.task_id))
}
// Every agent in this session, as a flat list with depth. The traversal lives in
// agentTree.ts so it can be tested: this component cannot mount without a
// running WebUI.
const agentTreeRows = computed(() => agentTree(store.tasks.filter(item => item.session_id === selectedId.value)))
const agentSessions = computed(() => agentTreeRows.value.filter(node => node.row.kind === 'subagent'))
function openSub(step: TaskRow) { subStack.value = [...subStack.value, step] }
/** Jump straight to any agent, without walking down from its parent. */
function focusAgent(step: TaskRow) { subStack.value = focusChain(store.tasks, step) }
/** Back to the main agent's transcript. */
function focusMain() { subStack.value = [] }
/**
 * A sub-agent's prompt, cut to something a chip can hold.
 *
 * The full prompt stays in the title attribute and in the view header, so
 * nothing is lost — but a strip of eight chips each showing a paragraph is not a
 * navigation control, it is a wall of text.
 */
/**
 * What to call a sub-agent chip.
 *
 * A tool step has its tool name in `prompt`, but a bare agent or compact task can have an empty
 * one. Falling back to `shortLabel` would print "subagent" over a top-level task, so the kind
 * and the id tail stand in — the same identity the step cards use.
 */
function shortLabel(prompt: string): string {
  const clean = String(prompt || '').replace(/\s+/g, ' ').trim()
  if (!clean) return t('agent.page.subagent')
  return clean.length > 26 ? clean.slice(0, 26) + '…' : clean
}
/**
 * Which lane a step belongs to, for the colour chip beside it.
 *
 * When one conversation mixes several agents, the reader has to be able to tell at a glance
 * who produced a line. A stable colour per agent is what makes that readable without labels
 * on every row: the main agent is the neutral one, and each sub-agent takes the next colour in
 * a fixed rotation, keyed by task id so a given worker keeps its colour across re-renders.
 */
const lanes = computed(() => laneColors(agentTreeRows.value.map((node) => node.row)))

/**
 * The lane a step is shown in.
 *
 * Inside a worker's own transcript the steps are that worker's reasoning and tool calls, so
 * their own `kind` is `think` or `tool` — not `subagent`. The lane therefore comes from *whose*
 * transcript is open, not from the step: `owner` is the sub-agent the view belongs to, and its
 * task id is what the colour map is keyed by. Passing the container explicitly keeps the
 * main conversation (no owner) unmarked.
 */
function lane(owner: TaskRow | null): { name: string; color: LaneColor } | null {
  if (!owner || owner.kind !== 'subagent') return null
  return { name: shortLabel(owner.prompt || ''), color: lanes.value.get(owner.task_id) || 'sky' }
}

/**
 * How many distinct agents a set of steps mixes. The chip is only worth drawing when there is
 * more than one — on a single-agent conversation it would be noise on every row.
 */
function mixesAgents(steps: TaskRow[]): boolean {
  return new Set(steps.map((step) => step.kind === 'subagent' ? step.task_id : 'main')).size > 1
}

function closeSub() { subStack.value = subStack.value.slice(0, -1) }
function clearSubs() { subStack.value = [] }
function subFinal(step: TaskRow | null): string {
  if (!step?.result) return ''
  let text = step.result
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed === 'string') text = parsed
    else if (parsed && typeof parsed.result === 'string') text = parsed.result
  } catch { }
  if (!text.trim()) return ''
  if (childSteps(step).some(child => child.kind === 'think' && (child.result || '').trim() === text.trim())) return ''
  return text
}
function friendlyError(message?: string) {
  if (!message) return ''
  if (/User denied permission for task/i.test(message)) return t('agent.page.permissionDeniedSubagent')
  if (/User denied permission for (\S+)/i.test(message)) return t('agent.page.permissionDeniedFor', { name: RegExp.$1 })
  if (/Permission request expired/i.test(message)) return t('agent.page.permissionExpired')
  return message
}
function stepLabel(step: TaskRow) {
  if (step.kind === 'subagent') return t('agent.page.subagent')
  if (step.kind === 'tool') return t('agent.page.tool')
  if (step.kind === 'think') return t('agent.page.model')
  return step.kind || t('agent.page.step')
}
function subChildCount(step: TaskRow) { return childSteps(step).length }
function finalAnswerStepId(turn: TaskRow): string {
  const answer = (turn.result || '').trim()
  if (!answer) return ''
  const matches = steps(turn).filter(step => step.kind === 'think' && (step.result || '').trim() === answer)
  return matches.length ? matches[matches.length - 1].task_id : ''
}
function workSteps(turn: TaskRow): TaskRow[] {
  const answerId = finalAnswerStepId(turn)
  return steps(turn).filter(step => step.task_id !== answerId)
}
function turnArtifacts(turn: TaskRow): Array<{ path: string; description: string }> {
  const found = new Map<string, { path: string; description: string }>()
  for (const step of steps(turn)) {
    if ((step.prompt || '').trim() !== 'report_artifacts') continue
    const parsed = parseStepJson(step.args) || parseStepJson(step.result)
    const list = Array.isArray(parsed?.artifacts) ? parsed.artifacts : []
    for (const item of list) {
      const raw = String(item?.path || '').trim()
      if (!raw) continue
      found.set(raw, { path: absolutePath(raw), description: String(item?.description || '').trim() })
    }
  }
  return [...found.values()]
}
/**
 * Delete one conversation from its row.
 *
 * `manage()` acts on `selectedId`, so calling it from a row would delete
 * whichever conversation happened to be open. This takes the id explicitly and
 * only touches the selection if the deleted one was open.
 */
async function deleteSessionRow(item: TaskRow) {
  if (busy.value) return
  const id = item.session_id
  if (!id) return
  const ok = await confirm({
    title: t('agent.page.deleteSession'),
    message: t('agent.page.deleteSessionMessage'),
    confirmLabel: t('agent.page.deletePermanently'),
    danger: true,
  })
  if (!ok) return
  busy.value = true
  try {
    await store.manageSession(id, 'delete')
    localStorage.removeItem(`0kay.agent.editor:${id}`)
    localStorage.removeItem(`0kay.agent.options:${id}`)
    if (selectedId.value === id) {
      selectedId.value = ''
      localStorage.removeItem('0kay.agent.selected')
    }
  } catch (e: any) {
    error.value = e?.message || String(e)
  } finally {
    busy.value = false
  }
}

async function manage(action: 'archive' | 'restore' | 'delete') {
  if (!session.value || busy.value) return
  if (action === 'delete') {
    const ok = await confirm({
      title: t('agent.page.deleteSession'),
      message: t('agent.page.deleteSessionMessage'),
      confirmLabel: t('agent.page.deletePermanently'),
      danger: true,
    })
    if (!ok) return
  }
  const target=selectedId.value
  busy.value=true
  try {
    rememberEditor(target)
    await store.manageSession(target, action)
    if(action==='delete') {localStorage.removeItem(`0kay.agent.editor:${target}`);localStorage.removeItem(`0kay.agent.options:${target}`)}
    if (action !== 'restore') { selectedId.value = ''; localStorage.removeItem('0kay.agent.selected') }
    else showArchived.value = false
  } catch (e: any) { error.value = e.message }
  finally {busy.value=false}
}
function choose(id: string) {
  rememberEditor()
  selectedId.value = id
  localStorage.setItem('0kay.agent.selected', id)
  // An open task belongs to one session. Switching sessions without closing it
  // left the task pane covering the new conversation, and the only way out was
  // the back button inside the pane — the session list could not navigate.
  if (taskSelectedId.value) closeTask()
}
async function create() {
  // Same rule: a new conversation is a different session, so an open task from
  // the previous one has to be left behind.
  if (taskSelectedId.value) closeTask()
  busy.value = true; error.value = ''
  try {
    // A click on 新对话 reuses the newest untouched empty session instead of
    // piling up another one — the old behavior left a new "新对话" behind
    // every time it was clicked without sending anything.
    const empty = [...store.sessions].reverse().find((session) =>
      session.prompt === t('agent.page.newChat') && session.state === 'done' && !store.sessionHasTurns(session.task_id))
    // `choose` takes a session id, and a session row's `task_id` is the id of the
    // row itself, not of the conversation. Passing the wrong one selected nothing,
    // which is why a click on 新对话 sometimes left the previous conversation open.
    if (empty?.session_id) { rememberEditor(); choose(empty.session_id); showArchived.value = false; return }
    const id=await store.createSession(t('agent.page.newChat'));rememberEditor();selectedId.value=id;localStorage.setItem('0kay.agent.selected',id);showArchived.value=false
  } catch (e: any) { error.value = e.message }
  finally { busy.value = false }
}
/**
 * Messages typed while the agent is still answering.
 *
 * They are not dropped and not interleaved: each one is appended to the queue and
 * sent as soon as the current answer finishes, in the order it was typed. That is
 * what the composer promises — "the agent is busy, your message is next".
 */

/*
 * The composer is one control with two jobs.
 *
 * While a run is in flight the textarea is an amendment to that run: `send()`
 * routes it to the steer queue, and the placeholder says when it will be
 * applied. When nothing runs it starts the next turn, and a message typed during
 * a run waits here as `queuedMessages` before being sent.
 *
 * The two used to be separate rows above the box, which made the composer look
 * like it had two personalities. Wording each mode is the whole difference.
 */

/** The placeholder, which names what a send will do rather than the agent's state. */
const composerHint = computed(() => composerPlaceholder(composerKind.value, {
  idle: t('agent.page.composerPlaceholder'),
  steer: t('agent.page.steerPlaceholder'),
  closed: t('agent.page.restoreToChat'),
  archived: session.value?.state === 'archived',
}))

/** Whether the send button does anything: one rule for both modes. */
const canSendNow = computed(() => canSend(composerKind.value, draft.value, {
  busy: busy.value,
  archived: session.value?.state === 'archived',
  attachments: attachments.value.length,
}))

/** Append a message to the queue; `flushQueue` sends it when the run ends. */
function queueMessage(text: string): void {
  const trimmed = text.trim()
  if (!trimmed) return
  queuedMessages.value = [...queuedMessages.value, trimmed]
}

/** Drain one queued message; the rest wait for the next quiet moment. */
async function flushQueue(): Promise<void> {
  if (busy.value || active.value) return
  const [next, ...rest] = queuedMessages.value
  if (!next) return
  queuedMessages.value = rest
  // Files were attached when the line was queued, not when it is drained. Pass
  // them explicitly and clear them here: send() only clears the box for a
  // direct send, so leaving them behind would attach them twice.
  const files = attachments.value
  attachments.value = []
  await send(next, files)
}

// The queue drains itself the moment the answer lands — no extra click.
watch(
  () => [active.value?.task_id, busy.value, queuedMessages.value.length] as const,
  () => { if (!active.value && !busy.value && queuedMessages.value.length) void flushQueue() },
)

async function send(override?: string, overrideAttachments?: Array<{ name: string; url: string; mime: string; size: number }>, overrideWorkdir?: string) {
  const text = override ?? draft.value
  if (override === undefined && text.trim()==='/compact') {await compact();return}
  const outgoing = overrideAttachments ?? attachments.value
  const hasAttachments = outgoing.length > 0
  // While a task is in flight the box is an amendment, not a new turn: it goes
  // to the agent's queue and is applied at its next tool boundary. Refusing it
  // (the old behaviour) made the box look broken the moment work started.
  //
  // An attachment cannot be an amendment — the running task already collected
  // its files — so a send that carries one waits for the next turn instead of
  // losing it. Steering only ever sends the text.
  if (override === undefined && composerKind.value === 'steer' && text.trim() && !hasAttachments) {
    draft.value = ''
    await sendSteer(text)
    return
  }
  // Typing while a request of this tab's own is in flight queues instead of
  // being refused: the next turn starts the moment this one lands.
  if (override === undefined && (busy.value || (composerKind.value === 'steer' && hasAttachments)) && (text.trim() || hasAttachments)) {
    queueMessage(text)
    draft.value = ''
    return
  }
  if ((!text.trim() && !hasAttachments) || busy.value || active.value || session.value?.state === 'archived') return
  busy.value = true; error.value = ''
  try {
    const requestOptions: Record<string, any> = options()
    // A build carries the folder the user just picked. It overrides the tab's
    // workdir without changing it: the session keeps working where it was, and
    // the build writes where it was told to.
    if (overrideWorkdir) requestOptions.workdir = overrideWorkdir
    const message = text.trim() || t('agent.page.attachedFilesFallback')
    const modeForTask=agentMode.value
    if (!session.value) {
      const id=await store.createSession(message.slice(0,60))
      localStorage.setItem(`0kay.agent.editor:${id}`,JSON.stringify({...requestOptions,draft:message,mode:modeForTask,kind:taskKind.value}))
      selectedId.value=id;localStorage.setItem('0kay.agent.selected',id)
    }
    const target = selectedId.value
    rememberEditor(target)
    if (hasAttachments) requestOptions.attachments = outgoing.map(item => ({ ...item }))
    await store.sendTask(target, message, modeForTask, requestOptions)
    if (override === undefined) {
      draft.value = ''
      attachments.value = []
      attachError.value = ''
    }
    rememberEditor(target);followLatest.value=true
    // Two reads, because a send changes two things at once: the task page (so the
    // conversation list gains its row) and this session's turns (so the transcript
    // shows the message). The incremental cursor does not carry a conversation
    // created after it was issued, and the turns cache held the pre-send page —
    // which is why neither appeared on its own.
    await store.reloadTasks().catch(() => {})
    await store.ensureSessionTurns(target, true).catch(() => {})
    await scrollBottom()
  } catch (e: any) { error.value = e.message }
  finally { busy.value = false }
}
async function stop() {
  // The button is rendered whenever the composer is in steer mode, so use that
  // same source for the target. Checking only `active` (which also requires a
  // specific kind) could show a stop button whose click did nothing at all.
  const target = active.value || steerTarget.value
  if (!target) return
  try { await store.cancelTask(target.task_id) } catch (e: any) { error.value = e.message }
}
async function stopAll() {
  const ids = runningTasks.value.map(item => item.task_id)
  if (!ids.length) return
  const ok = await confirm({
    title: t('agent.page.stopAll'),
    message: t('agent.page.stopAllMessage', { count: ids.length }),
    confirmLabel: t('agent.page.stop'),
    danger: true,
  })
  if (!ok) return
  const results = await Promise.allSettled(ids.map(id => store.cancelTask(id)))
  const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult | undefined
  if (failed) error.value = failed.reason?.message || String(failed.reason)
}
async function scrollBottom() { await nextTick(); if(followLatest.value) transcript.value?.scrollTo({top:transcript.value.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'}) }
async function jumpToLatest() {
  followLatest.value = true
  await nextTick()
  const element = transcript.value
  if (!element) return
  const instant = { top: element.scrollHeight, behavior: 'instant' as ScrollBehavior }
  element.scrollTo(instant)
  requestAnimationFrame(() => element.scrollTo({ top: element.scrollHeight, behavior: 'instant' as ScrollBehavior }))
}

const handledSteps = new Set<string>()
let seededSession = ''
let seededAt = 0
function parseStepJson(raw?: string): any { if (!raw) return null; try { return JSON.parse(raw) } catch { return null } }
function absolutePath(value: string): string {
  if (!value) return ''
  if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(value)) return value
  const base = workdir.value || executor.value?.host?.workdir || ''
  return base ? `${base.replace(/[\\/]+$/, '')}/${value.replace(/^[\\/]+/, '')}` : ''
}
function editedPaths(step: TaskRow): string[] {
  const args = parseStepJson(step.args) || {}
  const raw = parseStepJson(step.result)
  const inner = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw.data ?? raw) : {}
  const found: string[] = []
  const add = (value: unknown) => { if (typeof value === 'string' && value) found.push(value) }
  add(inner?.path)
  add(inner?.file)
  if (Array.isArray(inner?.files)) inner.files.forEach((file: any) => add(typeof file === 'string' ? file : file?.path))
  add(args?.filePath)
  if (Array.isArray(args?.patches)) args.patches.forEach((patch: any) => add(patch?.filePath))
  if (Array.isArray(inner?.patches)) inner.patches.forEach((patch: any) => add(patch?.filePath))
  return found
}
function ensureBrowserView() {
  if (!browserViewOpen.value) toggleBrowserView()
  else { void fetchBrowserStatus(); void fetchBrowserTabs(); refreshBrowserStream() }
}
function streamsWhileRunning(tool: string, args: any): boolean {
  return tool === 'write' && args?.stream !== false
}
function considerStep(step: TaskRow) {
  const tool = (step.prompt || '').trim()
  if (tool === 'browser') {
    const action = String((parseStepJson(step.args) || {})?.action || '').toLowerCase()
    if (!action || ['status', 'frame'].includes(action)) { handledSteps.add(step.task_id); return }
    ensureBrowserView()
    handledSteps.add(step.task_id)
    return
  }
  if (['write', 'edit', 'apply_patch', 'document', 'slides', 'research'].includes(tool)) {
    const path = editedPaths(step).map(absolutePath).find(Boolean)
    const settled = ['done', 'failed', 'cancelled'].includes(step.state)
    const live = streamsWhileRunning(tool, parseStepJson(step.args))
    if (path && (settled || live)) {
      handledSteps.add(step.task_id)
      void openFilePreview(path, { auto: true })
      if (live && !settled) startFileFollow(path, step.task_id)
      else if (tool === 'write') scheduleAutoClose()
    } else if (settled) handledSteps.add(step.task_id)
    refreshTreeSoon()
    return
  }
  handledSteps.add(step.task_id)
}
watch([selectedId, () => store.tasks.map(item => `${item.task_id}:${item.session_id}:${item.state}:${item.result?.length || 0}`).join('|')], () => {
  const sid = selectedId.value
  if (!sid) return
  if (seededSession !== sid) {
    seededSession = sid
    seededAt = Date.now()
    handledSteps.clear()
    for (const step of store.tasks) if (step.session_id === sid) handledSteps.add(step.task_id)
    return
  }
  for (const step of store.tasks) {
    if (step.kind !== 'tool' || step.session_id !== sid || handledSteps.has(step.task_id)) continue
    if (Date.parse(step.started_at || '') <= seededAt) { handledSteps.add(step.task_id); continue }
    considerStep(step)
  }
  if (followTask.value) {
    const owner = store.tasks.find(item => item.task_id === followTask.value)
    if (!owner || ['done', 'failed', 'cancelled'].includes(owner.state)) void settleFileFollow()
  }
})
watch(() => store.resetToken, () => { seededSession = ''; handledSteps.clear(); stopFileFollow(); cancelAutoClose() })
watch(() => store.tasks.filter(item=>item.session_id===selectedId.value).map(item => `${item.task_id}:${item.state}:${item.result?.length}`).join('|'), scrollBottom)
watch(() => store.tasks.filter(item => item.session_id === selectedId.value).map(item => `${item.task_id}:${item.state}:${item.result?.length}`).join('|'), scheduleContextUsage)
watch(selectedId, () => { void fetchContextUsage() })
watch(modelId, () => { void fetchContextUsage() })
onMounted(() => { void fetchContextUsage() })
watch(selectedId, () => { followLatest.value=true;void scrollBottom();closeBrowser();clearSubs();stopFileFollow();error.value='';cancelEdit();loadSuperseded(selectedId.value) })
watch(selectedId, loadOptions)
watch(executorId,()=>{hostUsage.value=null;workdir.value='';closeBrowser();fetchHost();void fetchBrowserStatus()},{flush:'sync'})
watch(hostOpen,fetchHost)
watch(selectedId,()=>{compactNotice.value=''})
watch([selectedId, () => store.resetToken], ([id]) => { if (id) void store.ensureSessionTurns(id) }, { immediate: true })
onMounted(() => { syncLocale(); store.connect(); loadOptions(); fetchModels();void fetchWorkspaces();hostTimer=setInterval(fetchHost,5000);workspaceTimer=setInterval(()=>{if(!document.hidden)void fetchWorkspaces()},5000);void fetchBrowserStatus();browserTimer=setInterval(()=>{if(!document.hidden)void fetchBrowserStatus()},5000);window.addEventListener('keydown',onEscape);loadSuperseded(selectedId.value);void pollAssessments();assessmentTimer=setInterval(()=>{if(!document.hidden)void pollAssessments()},6000);
  // The steer strip follows the agent's own queue, so it has to be read while
  // the run moves: the drain is the agent's decision, and the entry disappears
  // there, not when this tab next sends something.
  void refreshSteerQueue();
  steerTimer = setInterval(() => { if (!document.hidden && steerTarget.value) void refreshSteerQueue(); /* @steer-timer */ }, 2000)
  // Tooltips are position:fixed (the view is nested in overflow:hidden), so their
  // coordinates come from one delegated listener instead of per-control CSS.
  disposeHintPositioning = installHintPositioning()
})
onUnmounted(() => {stopFileFollow();cancelAutoClose();rememberEditor();closeBrowser();store.disconnect();if(hostTimer) clearInterval(hostTimer);if(workspaceTimer) clearInterval(workspaceTimer);if(browserTimer) clearInterval(browserTimer);if(browserViewTimer) clearInterval(browserViewTimer);if(browserStreamRetry) clearTimeout(browserStreamRetry);if(treeRefreshTimer) clearTimeout(treeRefreshTimer);if(searchTimer) clearTimeout(searchTimer);if(toastTimer) clearTimeout(toastTimer);if(ctxTimer) clearTimeout(ctxTimer);if(assessmentTimer) clearInterval(assessmentTimer);if(steerTimer) clearInterval(steerTimer);if(tasksTimer) clearInterval(tasksTimer);disposeHintPositioning?.();disposeHintPositioning=null;window.removeEventListener('keydown',onEscape)})
</script>

<template>
  <main class="workspace">
    <aside class="sessions" :style="{ width: sidebarWidth + 'px' }">
      <header>
        <h1>Agent</h1>
        <button class="new-chat" @click="create" :disabled="busy" :title="t('agent.page.newSession')">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          {{ t('agent.page.newChat') }}
        </button>
      </header>
      <div class="connection"><i :class="{online:store.onlineCount>0}" />{{ store.onlineCount }} {{ t('agent.page.executorsOnline') }} <IconButton variant="standard" size="xs" :label="t('agent.page.refresh')" @click="store.fetchAgents()">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </IconButton></div>
      <p v-if="doneBanner" class="run-banner" role="status" @click="doneBanner = ''">{{ doneBanner }}</p>
      <!-- One ButtonGroup instead of the hand-written .sidebar-mode. The badge rides on
           the item definition rather than an absolutely-positioned span. -->
      <ButtonGroup
        :model-value="sidebarTab"
        :items="sidebarTabItems"
        variant="connected"
        shape="round"
        stretch
        :label="t('agent.page.sidebarChats') + ' / ' + t('agent.page.tasksTitle')"
        class="sidebar-mode"
        @update:model-value="sidebarTab = $event as 'sessions' | 'tasks'"
      />
      <template v-if="sidebarTab === 'sessions'">
      <input v-model="search" :placeholder="t('agent.page.searchSessions')" :aria-label="t('agent.page.searchSessionsLabel')" />
      <ButtonGroup
        :model-value="source"
        :items="sourceItems"
        variant="connected"
        shape="round"
        stretch
        :label="t('agent.page.all')"
        class="filter-bar"
        @update:model-value="source = $event as 'all' | 'life' | 'user'"
      />
      <div class="sidebar-toggles">
        <label class="muted"><input v-model="showArchived" type="checkbox" /> {{ t('agent.page.showArchived') }}</label>
        <!-- Sort order is a two-state preference, not a scope choice: as a segmented control it
             carried the same visual weight as the two real scope controls above it. It is one
             button now, with the current order in its accessible name. -->
        <button
          type="button"
          class="order-btn md-state-layer"
          :aria-label="t('agent.page.sortOrder') + ': ' + (orderMode === 'manual' ? t('agent.page.manual') : t('agent.page.recent'))"
          :title="orderMode === 'manual' ? t('agent.page.manual') : t('agent.page.recent')"
          @click="setOrderMode(orderMode === 'manual' ? 'recent' : 'manual')"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
      <div class="session-list">
        <section v-if="search.trim()" class="ws-group">
          <header class="ws-head static"><span class="ws-title">{{ t('agent.page.searchResults') }}</span><span class="ws-count">{{ searchResults.length }}</span></header>
          <div class="ws-sessions">
            <div v-for="item in searchResults" :key="item.task_id" class="session-row" :class="{selected:selectedId===item.session_id}">
              <button class="session-card" @click="choose(item.session_id!)">
                <span v-if="sessionState(item)" class="session-state" :class="sessionState(item)" :title="sessionState(item) === 'running' ? t('agent.page.runRunning') : t('agent.page.runDone')" />
                <strong>{{ item.prompt || t('agent.page.untitledSession') }}</strong>
                <small>{{ snippetFor(item.session_id) || shortTime(item.started_at) }}</small>
              </button>
              <SessionRowActions
                :workspaces="workspaces"
                :disabled="busy"
                @fork="forkSession(item)"
                @move="moveSessionTo(item, $event)"
                @delete="deleteSessionRow(item)"
              />
            </div>
            <p v-if="!searchResults.length" class="muted ws-empty">{{ t('agent.page.noMatches') }}</p>
          </div>
        </section>

        <template v-else>
          <section v-for="group in sessionGroups.groups" :key="group.id" class="ws-group" :class="{collapsed:collapsed.has(group.id),'drag-source':dragWorkspace===group.id,'drag-over':dragOverId===group.id}" @dragover.prevent="onGroupDragOver(group.id)" @drop.prevent="onGroupDrop(group.id)" @dragend="onGroupDragEnd">
            <header class="ws-head" draggable="true" @dragstart="onGroupDragStart(group.id)">
              <button type="button" class="ws-toggle" @click="toggleGroup(group.id)" :aria-expanded="!collapsed.has(group.id)" :title="collapsed.has(group.id) ? t('agent.page.expand') : t('agent.page.collapse')"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
              <span class="ws-title" :title="group.path">{{ group.title }}<i v-if="!group.exists" class="ws-missing" :title="t('agent.page.missingDirectory')">!</i></span>
              <span class="ws-count">{{ group.sessions.length }}</span>
              <span class="ws-actions">
                <button class="md-state-layer" type="button" @click.stop="createIn(group.id)" :disabled="busy" :title="t('agent.page.newSessionHere')">+</button>
                <button class="md-state-layer" type="button" @click.stop="openRename(group)" :title="t('agent.page.rename')">✎</button>
                <button type="button" class="danger md-state-layer" @click.stop="deleteWorkspace(group)" :title="t('agent.page.removeWorkspace')">×</button>
              </span>
            </header>
            <div class="ws-sessions">
              <div v-for="item in visibleSessions(group)" :key="item.task_id" class="session-row" :class="{selected:selectedId===item.session_id}">
                <button class="session-card" @click="choose(item.session_id!)">
                  <span v-if="sessionState(item)" class="session-state" :class="sessionState(item)" :title="sessionState(item) === 'running' ? t('agent.page.runRunning') : t('agent.page.runDone')" />
                  <strong>{{ item.prompt || t('agent.page.untitledSession') }}</strong><small>{{ shortTime(item.started_at) }}</small>
                  <span v-if="progressBySession[item.session_id!]" class="session-progress" :title="progressBySession[item.session_id!].note"><i :style="{ width: progressBySession[item.session_id!].percent + '%' }" /></span>
                </button>
                <SessionRowActions
                  :workspaces="workspaces"
                  :disabled="busy"
                  @fork="forkSession(item)"
                  @move="moveSessionTo(item, $event)"
                  @delete="deleteSessionRow(item)"
                />
              </div>
              <button v-if="group.sessions.length > 5" class="ws-more" @click="toggleExpanded(group.id)">{{ isExpanded(group.id) ? t('agent.page.showLess') : t('agent.page.showMore') + ` (${group.sessions.length - 5})` }}</button>
              <p v-if="!group.sessions.length" class="muted ws-empty">{{ t('agent.page.noSessions') }}</p>
            </div>
          </section>

          <section v-if="sessionGroups.ungrouped.length" class="ws-group">
            <header class="ws-head static"><span class="ws-title">{{ t('agent.page.ungrouped') }}</span><span class="ws-count">{{ sessionGroups.ungrouped.length }}</span></header>
            <div class="ws-sessions">
              <div v-for="item in sessionGroups.ungrouped" :key="item.task_id" class="session-row" :class="{selected:selectedId===item.session_id}">
                <button class="session-card" @click="choose(item.session_id!)">
                  <span v-if="sessionState(item)" class="session-state" :class="sessionState(item)" :title="sessionState(item) === 'running' ? t('agent.page.runRunning') : t('agent.page.runDone')" />
                  <strong>{{ item.prompt || t('agent.page.untitledSession') }}</strong><small>{{ shortTime(item.started_at) }}</small>
                  <span v-if="progressBySession[item.session_id!]" class="session-progress" :title="progressBySession[item.session_id!].note"><i :style="{ width: progressBySession[item.session_id!].percent + '%' }" /></span>
                </button>
                <SessionRowActions
                  :workspaces="workspaces"
                  :disabled="busy"
                  @fork="forkSession(item)"
                  @move="moveSessionTo(item, $event)"
                  @delete="deleteSessionRow(item)"
                />
              </div>
            </div>
          </section>

          <button v-if="executor" class="ws-add" :disabled="busy" @click="addWorkspace()">+ {{ t('agent.page.addWorkspace') }}</button>
          <p v-if="!sessions.length && !workspaces.length" class="muted">{{ t('agent.page.noSessionsHint') }}</p>
          <p v-if="workspaceError" class="muted" role="alert">{{ workspaceError }}</p>
        </template>
      </div>
      </template>
      <div v-else class="session-list task-tab">
        <!-- The detail lives in the right pane now, so this column is the
             task list in both states: with nothing selected it is the full
             list, and with a task open it is the same list with a marker. -->
        <form v-if="taskShowNew" class="recon-taskform task-new-form" @submit.prevent="createTask">
          <div class="task-kind-switch" role="group" :aria-label="t('agent.page.taskKindLabel')">
            <button v-for="choice in taskKindChoices" :key="choice.value" type="button" class="task-kind-btn" :class="{ active: newTaskKind === choice.value }" :aria-pressed="newTaskKind === choice.value" @click="newTaskKind = choice.value">
              <b>{{ choice.label }}</b>
              <i>{{ choice.desc }}</i>
            </button>
          </div>
          <label>{{ t('agent.page.taskObjective') }}<textarea v-model="newTaskObjective" rows="2"></textarea></label>
          <label>{{ newTaskKind === 'engineering' ? t('agent.page.taskScopeEngineering') : t('agent.page.taskTargets') }}<textarea v-model="newTaskTargets" rows="3" :placeholder="newTaskPlaceholder"></textarea></label>
          <div class="task-opt-grid">
            <!-- Coverage is a recon idea: "what share of the target surface has been
                 proved". An engineering task changes a scope, it does not sweep it,
                 so the gate would be a number with no meaning behind it. -->
            <label v-if="newTaskKind !== 'engineering'">{{ t('agent.page.taskCoverageGate') }}<input v-model="newTaskCoverage" type="number" min="0" max="100" /></label>
            <label>{{ t('agent.page.taskRounds') }}<input v-model="newTaskRounds" type="number" min="1" max="48" :placeholder="t('agent.page.taskAuto')" /></label>
            <label>{{ t('agent.page.taskIntents') }}<input v-model="newTaskIntents" type="number" min="1" max="120" :placeholder="t('agent.page.taskAuto')" /></label>
            <label>{{ t('agent.page.taskConcurrency') }}<input v-model="newTaskConcurrency" type="number" min="1" max="6" :placeholder="t('agent.page.taskAuto')" /></label>
          </div>
          <label>{{ t('agent.page.taskModel') }}<AppSelect v-model="newTaskModel" :options="[{ value: '', label: t('agent.page.taskModelAuto') }, ...modelSelectOptions]" /></label>
          <!-- Permission is a task property, not a session one: the task keeps
               running after the conversation moves on, so the choice has to
               belong to the task and survive a resume. -->
          <div class="task-perm" role="group" :aria-label="t('agent.page.taskPermission')">
            <button type="button" class="task-perm-btn" :class="{ active: newTaskPermission === 'normal' }" :aria-pressed="newTaskPermission === 'normal'" @click="chooseTaskPermission('normal')">
              <b>{{ t('agent.page.taskPermNormal') }}</b>
              <i>{{ t('agent.page.taskPermNormalDesc') }}</i>
            </button>
            <button type="button" class="task-perm-btn" :class="{ active: newTaskPermission === 'full_access', danger: true }" :aria-pressed="newTaskPermission === 'full_access'" :disabled="permBusy" @click="chooseTaskPermission('full_access')">
              <b>{{ t('agent.page.taskPermFull') }}</b>
              <i>{{ t('agent.page.taskPermFullDesc') }}</i>
            </button>
          </div>
          <button type="submit" :disabled="taskCreating || !selectedId || !newTaskObjective.trim() || !newTaskTargets.trim()">{{ t('agent.page.taskCreate') }}</button>
        </form>
        <button type="button" class="recon-newtask-btn task-new-btn" @click="taskShowNew = !taskShowNew">{{ taskShowNew ? '✕' : '＋' }} {{ t('agent.page.taskNew') }}</button>
        <ul class="recon-items task-picklist">
          <li v-for="row in assessmentRowsFiltered" :key="row.id" class="recon-taskrow" :class="{ picked: row.id === taskSelectedId }" @click="openTask(row.id)">
            <div class="recon-taskrow-top">
              <span class="recon-badge" :class="row.status"><i class="recon-pillardot"></i>{{ t('agent.page.taskStatus_' + row.status) }}</span>
              <span v-if="row.permissionMode === 'full_access'" class="recon-badge perm" :title="t('agent.page.taskPermFull')">{{ t('agent.page.taskPermFull') }}</span>
            </div>
            <p>{{ row.objective }}</p>
            <div class="recon-taskrow-meta">
              <small v-if="row.goalProgress">{{ t('agent.page.taskGoalProgress') }} <b>{{ row.goalProgress.met }}/{{ row.goalProgress.total }}</b></small>
              <small>{{ row.createdAt.slice(5, 16).replace('T', ' ') }}</small>
            </div>
          </li>
        </ul>
        <p v-if="!assessmentRows.length" class="tree-msg">{{ t('agent.page.reconNoTasks') }}</p>
      </div>
      <div
        class="sidebar-resizer"
        :class="{ active: sidebarResizing }"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('agent.page.sidebarWidth')"
        :title="t('agent.page.sidebarWidth') + ' — ' + t('agent.page.sidebarResetWidth')"
        @pointerdown="startSidebarResize"
        @dblclick="onSidebarHandleDblClick"
      />
    </aside>

    <section class="conversation" :class="{ 'is-empty': isEmptyChat, 'is-task': showingTask }">

      <!-- 任务详情占满右栏。任务有层级（主 Agent → 子 Agent → 轮次 → 工具），
           284px 的侧栏放不下，只能横向滚动硬塞；而看任务时右栏本来就是空的。
           外层保留 task-tab 类，样式表里的 .task-tab .recon-* 规则继续生效。 -->
      <div v-if="showingTask" class="conversation-task task-tab">
        <!-- 任务详情：选中一个任务后列表就地换成详情（任务详情），← 返回列表。
             聊天列保持原样——看得见图，也看得见 agent 在干什么。 -->
        <div v-if="taskSelectedId" class="task-detail">
          <div class="recon-task-head">
            <button type="button" class="recon-back" :title="t('agent.page.taskClose')" :aria-label="t('agent.page.taskClose')" @click="closeTask">←</button>
            <div class="recon-task-headtext">
              <div class="recon-task-titleline">
                <strong class="recon-task-objective">{{ taskDetail?.state.objective || '…' }}</strong>
                <span v-if="taskDetail" class="recon-idchip" :title="taskDetail.state.id">{{ taskDetail.state.id.slice(3, 15) }}</span>
              </div>
              <div class="recon-task-chips">
                <span v-if="taskDetail" class="recon-badge" :class="taskDetail.state.status"><i class="recon-pillardot"></i>{{ t('agent.page.taskStatus_' + taskDetail.state.status) }}</span>
                <small v-if="taskDetail?.state.stopped" class="recon-task-stopped">{{ taskDetail.state.stopped }}</small>
              </div>
            </div>
            <button type="button" class="recon-back" :title="t('agent.page.refresh')" @click="onTasksRefresh()">⟳</button>
          </div>
          <p v-if="taskError" class="recon-error">{{ taskError }}</p>
          <p v-if="!taskDetail" class="tree-msg">…</p>
          <template v-if="taskDetail">
            <div class="recon-usage" :title="t('agent.page.taskUsageTotal')">
              <span class="recon-usage-label">{{ t('agent.page.taskUsageTotal') }}</span>
              <span class="recon-usage-item">{{ t('agent.page.taskUsageIn') }} <b>{{ fmtTokens(taskDetail.live?.usage?.inTokens || 0) }}</b></span>
              <span class="recon-usage-item">{{ t('agent.page.taskUsageOut') }} <b>{{ fmtTokens(taskDetail.live?.usage?.outTokens || 0) }}</b></span>
              <span class="recon-usage-item">{{ t('agent.page.taskUsageCalls') }} <b>{{ taskDetail.live?.usage?.llmCalls || 0 }}</b></span>
            </div>
            <!-- Every status has a forward move. A stopped task used to offer only
                 Delete: no way to start it again without retyping the objective, so
                 the panel dead-ended exactly when a person most wants to retry. -->
            <div class="recon-task-controls">
              <button v-if="taskDetail.state.status === 'running'" type="button" @click="controlTask('pause')">{{ t('agent.page.taskPause') }}</button>
              <button v-if="taskDetail.state.status === 'paused'" type="button" @click="controlTask('resume')">{{ t('agent.page.taskResume') }}</button>
              <button v-if="canRestartTask" type="button" class="primary" @click="controlTask('restart')">{{ t('agent.page.taskRestart') }}</button>
              <button v-if="taskDetail.state.status === 'running' || taskDetail.state.status === 'paused'" type="button" class="danger" @click="controlTask('cancel')">{{ t('agent.page.taskStop') }}</button>
              <button type="button" class="danger" @click="deleteTask(taskDetail.state.id)">{{ t('agent.page.taskDelete') }}</button>
            </div>
            <form class="recon-hintform" @submit.prevent="sendHint">
              <input v-model="hintDraft" :placeholder="t('agent.page.taskHint')" />
              <button type="submit" :disabled="!hintDraft.trim()">{{ t('agent.page.taskSend') }}</button>
            </form>
            <!-- Ten task tabs, from Tabs instead of a hand-written row of buttons.
                 The list is derived so the craft tab only exists for craft tasks and
                 the badge counts come from the same source as the panels. -->
            <Tabs
              v-model="taskDetailTab"
              :tabs="taskTabs"
              variant="primary"
              :label="t('agent.page.taskTabOverview')"
              class="recon-tabs"
            />
            <!-- 会话：the conversation tree — planner rounds, worker intents, system events -->
            <template v-if="taskDetailTab === 'sessions'">
              <!-- Two states: the list, and one session opened as its own view.
                   A person clicking an agent expects to be inside that agent's
                   conversation and to come back, the way a chat list opens a
                   chat — not a panel that expands under the row. -->
              <template v-if="!openedSession">
                <div class="recon-sesslist-head">
                  <span class="recon-sesslist-title">{{ t('agent.page.taskSessList') }}</span>
                  <small class="recon-sesslist-usage">{{ t('agent.page.taskUsageTotal') }} · in {{ fmtTokens(taskDetail.live?.usage?.inTokens || 0) }} · out {{ fmtTokens(taskDetail.live?.usage?.outTokens || 0) }}</small>
                </div>
                <div class="recon-sessgroup">
                  <h5>⓿ 主 Agent</h5>
                  <button type="button" class="recon-sessitem" @click="openSession({ id: 'main', kind: 'main' })">
                    主 Agent · 编排
                  </button>
                </div>
                <div class="recon-sessgroup">
                  <h5>◉ 规划 Planner</h5>
                  <button v-for="entry in taskPlannerRows" :key="entry.id" type="button" class="recon-sessitem" @click="openSession({ id: entry.id, kind: 'planner', round: entry.round })">
                    规划 Planner · 态势研判 #{{ entry.round }}
                  </button>
                </div>
                <div v-if="taskRetestRows.length" class="recon-sessgroup">
                  <h5>◍ 复测 Retest <b>{{ taskRetestRows.length }}</b></h5>
                  <button v-for="entry in taskRetestRows" :key="entry.id" type="button" class="recon-sessitem" @click="openSession({ id: entry.id, kind: 'retest', refId: entry.refId, title: entry.title })">
                    <span class="recon-sesstext">{{ entry.title }}</span>
                  </button>
                </div>
                <div class="recon-sessgroup">
                  <h5>((•)) Workers <b>{{ taskWorkerRows.length }}</b></h5>
                  <button v-for="entry in taskWorkerRows" :key="entry.id" type="button" class="recon-sessitem" @click="openSession({ id: entry.id, kind: 'worker', refId: entry.refId, title: entry.title, num: entry.num, status: entry.status })">
                    <span class="recon-sessmark" :class="entry.status">{{ entry.status === 'done' ? '✓' : entry.status === 'running' ? '⟳' : entry.status === 'blocked' ? '✕' : entry.status === 'paused' ? '❚❚' : '○' }}</span>
                    <span class="recon-sessnum">#{{ entry.num }}</span>
                    <span class="recon-sesstext">{{ entry.title }}</span>
                    <span v-if="entry.status === 'running'" class="recon-livebadge">• {{ t('agent.page.taskLive') }}</span>
                  </button>
                </div>
              </template>

              <!-- One session, as its own page: a header with the way back, then
                   the transcript for that lane alone. -->
              <template v-else>
                <div class="session-view-head">
                  <button type="button" class="session-back" :aria-label="t('agent.page.sessionBack')" @click="closeSession">←</button>
                  <div class="session-view-title">
                    <b>{{ sessionTitle }}</b>
                    <small v-if="openedSession.kind !== 'main'">{{ t('agent.page.taskPlanRound', { n: openedSession.round || 0 }) }}</small>
                  </div>
                </div>

                <div v-if="openedSession.kind === 'main'" class="session-view-body">
                  <div class="main-console">
                    <p v-if="!taskMainTurns.length" class="muted">{{ t('agent.page.taskMainEmpty') }}</p>
                    <div v-for="(turn, i) in taskMainTurns" :key="i" class="main-turn" :class="'from-' + turn.from">
                      <span class="main-turn-who">{{ turn.from === 'operator' ? t('agent.page.taskMainYou') : t('agent.page.taskMainAgent') }}</span>
                      <p>{{ turn.text }}</p>
                    </div>
                  </div>
                  <form class="main-composer" @submit.prevent="sendHint">
                    <textarea v-model="hintDraft" rows="2" :placeholder="t('agent.page.taskMainPlaceholder')" @keydown.enter.exact.prevent="sendHint" />
                    <button type="submit" :disabled="!hintDraft.trim()">{{ t('agent.page.taskSend') }}</button>
                  </form>
                </div>

                <div v-else-if="openedSession.kind === 'retest'" class="session-view-body">
                  <p class="session-view-intent">{{ openedSession.title }}</p>
                  <p v-if="!openedSession.refId" class="tree-msg">{{ t('agent.page.taskRetestNoRecord') }}</p>
                  <ul v-else class="retest-history">
                    <li v-for="retest in (findingRetests[openedSession.refId] || [])" :key="retest.id" :class="'is-' + (retest.verdict || retest.status)">
                      <span class="retest-verdict">{{ retest.verdict ? t('agent.page.taskRetestVerdict_' + retest.verdict) : t('agent.page.taskRetestStatus_' + retest.status) }}</span>
                      <span class="retest-when">{{ retest.createdAt.slice(0, 16).replace('T', ' ') }}</span>
                      <p v-if="retest.summary" class="retest-summary">{{ retest.summary }}</p>
                      <pre v-if="retest.evidence" class="retest-evidence">{{ retest.evidence }}</pre>
                      <p v-if="retest.error" class="retest-error">{{ retest.error }}</p>
                    </li>
                  </ul>
                </div>

                <div v-else-if="openedSession.kind === 'planner'" class="session-view-body">
                  <!-- The same console shape as the main agent: a planner round is a
                       conversation with the model that wrote that round's plan, so a
                       person can read it and steer it the same way. -->
                  <div class="main-console">
                    <p v-if="!taskPlannerTurns.length" class="muted">{{ t('agent.page.taskPlannerEmpty') }}</p>
                    <div v-for="(turn, i) in taskPlannerTurns" :key="i" class="main-turn" :class="'from-' + turn.from">
                      <span class="main-turn-who">{{ turn.from === 'operator' ? t('agent.page.taskMainYou') : t('agent.page.taskMainAgent') }}</span>
                      <p>{{ turn.text }}</p>
                    </div>
                  </div>
                  <form class="main-composer" @submit.prevent="sendHint">
                    <textarea v-model="hintDraft" rows="2" :placeholder="t('agent.page.taskPlannerPlaceholder')" @keydown.enter.exact.prevent="sendHint" />
                    <button type="submit" :disabled="!hintDraft.trim()">{{ t('agent.page.taskSend') }}</button>
                  </form>
                </div>

                <div v-else class="session-view-body">
                  <p v-if="openedSession.title" class="session-view-intent">{{ openedSession.title }}</p>
                  <p v-if="taskTraceLoading" class="tree-msg">…</p>
                  <p v-else-if="!taskTraceSteps.length" class="tree-msg">{{ t('agent.page.taskNoTrace') }}</p>
                  <!-- Tool calls, the way an agent transcript shows them: the tool
                       name, the command it ran, the result it got back. A step the
                       worker reported without naming a tool stays a sentence,
                       because drawing it as a call would invent structure. -->
                  <ul v-else class="tool-steps">
                    <li v-for="(step, i) in taskTraceSteps" :key="i" class="tool-step" :class="{ fail: !step.ok, plain: !step.tool || step.tool === 'step' }">
                      <template v-if="step.tool && step.tool !== 'step'">
                        <div class="tool-step-head">
                          <span class="tool-step-name">{{ step.tool }}</span>
                          <span class="tool-step-status">{{ step.ok ? '✓' : '✕' }}</span>
                        </div>
                        <pre class="tool-step-cmd">{{ step.action }}</pre>
                        <pre v-if="step.detail" class="tool-step-out">{{ step.detail }}</pre>
                      </template>
                      <template v-else>
                        <span class="tool-step-status">{{ step.ok ? '✓' : '✕' }}</span>
                        <span class="tool-step-text">{{ step.action }}<i v-if="step.detail">{{ step.detail }}</i></span>
                      </template>
                    </li>
                  </ul>
                  <!-- A worker lane takes input too. What a person types here reaches
                       the task as a whole (the same channel as the main console), so
                       the composer says so rather than implying it addresses one
                       worker alone. -->
                  <form class="main-composer" @submit.prevent="sendHint">
                    <textarea v-model="hintDraft" rows="2" :placeholder="t('agent.page.taskWorkerPlaceholder')" @keydown.enter.exact.prevent="sendHint" />
                    <button type="submit" :disabled="!hintDraft.trim()">{{ t('agent.page.taskSend') }}</button>
                  </form>
                </div>
              </template>
            </template>

            <!-- 计划评审 -->
            <template v-else-if="taskDetailTab === 'plans'">
              <p v-if="!taskReviews.length" class="muted">{{ t('agent.page.taskPlansEmpty') }}</p>
              <ul v-else class="plan-reviews">
                <li v-for="review in taskReviews" :key="review.round" class="plan-review" :class="'is-' + review.verdict">
                  <header class="plan-review-head">
                    <span class="plan-review-round">{{ t('agent.page.taskPlanRound', { n: review.round }) }}</span>
                    <span class="plan-review-verdict">{{ t('agent.page.taskPlanVerdict_' + review.verdict) }}</span>
                    <span v-if="review.revised" class="plan-review-revised">{{ t('agent.page.taskPlanRevised') }}</span>
                  </header>
                  <ol class="plan-review-steps">
                    <li v-for="step in review.plan" :key="step.id"><span class="plan-step-id">{{ step.id }}</span>{{ step.text }}<i v-if="step.needs.length" class="plan-step-needs">← {{ step.needs.join(', ') }}</i></li>
                  </ol>
                  <ul v-if="review.dimensions.length" class="plan-review-dims">
                    <li v-for="dim in review.dimensions" :key="dim.id" :class="'is-' + dim.verdict">
                      <b>{{ dim.id }}</b><span>{{ dim.verdict }}</span><i v-if="dim.note">{{ dim.note }}</i>
                    </li>
                  </ul>
                  <p v-if="review.revision" class="plan-review-revision">{{ review.revision }}</p>
                  <p v-if="review.error" class="plan-review-error">{{ review.error }}</p>
                </li>
              </ul>
            </template>

            <!-- 总览 -->
            <template v-else-if="taskDetailTab === 'overview'">
              <div v-if="taskDetail.live" class="recon-coverage">
                <div class="recon-coverage-line">
                  <span>{{ t('agent.page.reconCoverage') }}</span>
                  <span><b>{{ taskDetail.live.coverage.tested }}</b> / {{ taskDetail.live.coverage.scope.denominator || taskDetail.live.coverage.total }} <em>{{ t('agent.page.reconTested') }}</em><i v-if="taskPercent != null" class="recon-pct"> · {{ taskPercent }}%</i></span>
                </div>
                <div class="recon-bar" role="progressbar" :aria-valuenow="taskPercent || 0" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: (taskPercent || 0) + '%' }"></span></div>
              </div>
              <section v-if="taskDetail.live?.goals.length" class="recon-block">
                <h4>{{ t('agent.page.reconGoals') }} <b>{{ taskDetail.live.goals.filter((goal) => goal.status === 'met').length }}/{{ taskDetail.live.goals.length }}</b></h4>
                <ul class="recon-items">
                  <li v-for="goal in taskDetail.live.goals" :key="goal.id" class="recon-item goal" :class="{ met: goal.status === 'met' }"><i class="recon-dot" />{{ goal.text }}</li>
                </ul>
              </section>
              <section v-if="taskDetail.live?.openIntents.length" class="recon-block">
                <h4>{{ t('agent.page.reconIntents') }} <b>{{ taskDetail.live.openIntents.length }}</b></h4>
                <ul class="recon-items">
                  <li v-for="intent in taskDetail.live.openIntents" :key="intent.id" class="recon-item"><i class="recon-dot" />{{ intent.text }}</li>
                </ul>
              </section>
            </template>
            <!-- 探索链路：the layered graph, drawn from the session fetch -->
            <template v-else-if="taskDetailTab === 'graph'">
              <div class="recon-legend">
                <span class="recon-legend-spacer"></span>
                <button type="button" :title="t('agent.page.reconFit')" @click="reconFit()">⤢</button>
                <button type="button" title="−" @click="reconZoom = Math.max(0.25, reconZoom / 1.2)">−</button>
                <button type="button" title="+" @click="reconZoom = Math.min(3, reconZoom * 1.2)">＋</button>
              </div>
              <div
                class="recon-canvas"
                @pointerdown="onReconCanvasDown"
                @pointermove="onReconCanvasMove"
                @pointerup="onReconCanvasUp"
                @pointercancel="onReconCanvasUp"
                @wheel="onReconCanvasWheel"
              >
                <svg v-if="taskLayout" :width="Math.max(taskLayout.width * reconZoom + 40, 200)" :height="Math.max(taskLayout.height * reconZoom + 40, 120)" role="img" :aria-label="t('agent.page.taskTabGraph')">
                  <g :transform="`translate(${reconPan.x + 20},${reconPan.y + 20}) scale(${reconZoom})`">
                    <path v-for="(edge, i) in taskLayout.edges" :key="i" class="recon-edge" :class="edge.rel" :d="edge.d" />
                    <text v-for="(edge, i) in taskLayout.edges" :key="'l' + i" class="recon-edge-label" :class="edge.rel" :x="edge.lx" :y="edge.ly">{{ edge.label }}</text>
                    <g v-for="node in taskLayout.nodes" :key="node.id" class="recon-node" :class="[node.kind, node.status]" :transform="`translate(${node.x},${node.y})`">
                      <title>{{ node.kind }} · {{ node.status }} — {{ node.text }}</title>
                      <rect :width="RECON_NODE_W" :height="RECON_NODE_H" rx="8" />
                      <text :y="15"><tspan x="8">{{ node.l1 }}</tspan></text>
                      <text :y="27"><tspan x="8">{{ node.l2 }}</tspan></text>
                    </g>
                  </g>
                </svg>
                <p v-else class="tree-msg">{{ t('agent.page.reconEmpty') }}</p>
              </div>
            </template>
            <!-- 播报板 -->
            <template v-else-if="taskDetailTab === 'board'">
              <ul class="recon-items">
                <li v-for="(entry, i) in taskBoard" :key="i" class="recon-item activity">
                  <i class="recon-dot" :class="entry.kind"></i>
                  <div><p>{{ entry.text }}</p><small>{{ entry.kind }} · #{{ entry.round }}</small></div>
                </li>
              </ul>
            </template>
            <!-- 发现 -->
            <template v-else-if="taskDetailTab === 'findings'">
              <div class="retest-head">
                <span class="retest-title">{{ t('agent.page.taskFindingsTitle') }}</span>
                <button type="button" class="retest-refresh" @click="loadFindings">{{ t('agent.page.taskFindingsRefresh') }}</button>
              </div>
              <p v-if="retestError" class="retest-error">{{ retestError }}</p>
              <p v-if="!taskFindings.length" class="tree-msg">{{ t('agent.page.reconNoFindings') }}</p>
              <ul v-else class="retest-list">
                <li v-for="finding in taskFindings" :key="finding.id" class="retest-finding">
                  <div class="retest-finding-top">
                    <span class="retest-finding-text">{{ finding.text }}</span>
                    <button type="button" class="retest-start" :disabled="!!retestBusy" @click="startRetest(finding.id)">
                      {{ retestBusy === finding.id ? t('agent.page.taskRetestRunning') : t('agent.page.taskRetestStart') }}
                    </button>
                  </div>
                  <p v-if="finding.assets.length" class="retest-assets">{{ finding.assets.join(' · ') }}</p>
                  <button v-if="!findingRetests[finding.id]" type="button" class="retest-history-toggle" @click="loadRetests(finding.id)">{{ t('agent.page.taskRetestHistory') }}</button>
                  <ul v-else class="retest-history">
                    <li v-for="retest in findingRetests[finding.id]" :key="retest.id" :class="'is-' + (retest.verdict || retest.status)">
                      <span class="retest-verdict">{{ retest.verdict ? t('agent.page.taskRetestVerdict_' + retest.verdict) : t('agent.page.taskRetestStatus_' + retest.status) }}</span>
                      <span class="retest-when">{{ retest.createdAt.slice(0, 16).replace('T', ' ') }}</span>
                      <p v-if="retest.summary" class="retest-summary">{{ retest.summary }}</p>
                      <pre v-if="retest.evidence" class="retest-evidence">{{ retest.evidence }}</pre>
                      <p v-if="retest.error" class="retest-error">{{ retest.error }}</p>
                    </li>
                  </ul>
                </li>
              </ul>
              <p class="retest-note">{{ t('agent.page.taskRetestNote') }}</p>
            </template>
            <!-- 测试资产 -->
            <template v-else-if="taskDetailTab === 'assets'">
              <div class="recon-coverage">
                <div class="recon-coverage-line">
                  <span>{{ t('agent.page.reconCoverage') }}</span>
                  <span><b>{{ taskAssetsTested.length }}</b> / {{ taskAssets.length }} <em>{{ t('agent.page.reconTested') }}</em></span>
                </div>
                <div class="recon-bar" role="progressbar" :aria-valuenow="taskAssets.length ? Math.round((taskAssetsTested.length / taskAssets.length) * 100) : 0" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: (taskAssets.length ? Math.round((taskAssetsTested.length / taskAssets.length) * 100) : 0) + '%' }"></span></div>
              </div>
              <section class="recon-block">
                <h4>{{ t('agent.page.taskTested') }} <b>{{ taskAssetsTested.length }}</b></h4>
                <ul class="recon-items">
                  <li v-for="asset in taskAssetsTested.slice(0, RECON_LIMIT)" :key="asset.id" class="recon-item goal"><i class="recon-dot" />{{ asset.kind }}:{{ asset.key }}</li>
                </ul>
              </section>
              <section class="recon-block">
                <h4>{{ t('agent.page.taskUntested') }} <b>{{ taskAssetsUntested.length }}</b></h4>
                <ul class="recon-items">
                  <li v-for="asset in taskAssetsUntested.slice(0, RECON_LIMIT)" :key="asset.id" class="recon-item"><i class="recon-dot" />{{ asset.kind }}:{{ asset.key }}</li>
                </ul>
              </section>
            </template>
            <!-- 拦截审批 -->
            <template v-else-if="taskDetailTab === 'approvals'">
              <p v-if="!taskApprovals.length" class="tree-msg">{{ t('agent.page.taskApprovalsEmpty') }}</p>
              <ul v-else class="recon-items">
                <li v-for="approval in taskApprovals" :key="approval.id" class="recon-taskrow">
                  <div class="recon-taskrow-top"><span class="recon-badge intent">{{ approval.tool }}</span></div>
                  <pre v-if="approval.args" class="recon-approval-args">{{ approval.args }}</pre>
                  <div class="recon-task-controls">
                    <button type="button" @click="decideApproval(approval.id, true)">{{ t('agent.page.taskAllow') }}</button>
                    <button type="button" class="danger" @click="decideApproval(approval.id, false)">{{ t('agent.page.taskDeny') }}</button>
                  </div>
                </li>
              </ul>
            </template>
            <!-- 复刻项目：Study → Build → Check → Ready。
                 阶段、三宽度检查、差异清单、变更请求、留档都来自任务自己的
                 craft.json，和规划器每轮读到的是同一份状态。 -->
            <template v-else-if="taskDetailTab === 'craft'">
              <div class="craft-pane">
                <p v-if="craftError" class="recon-error">{{ craftError }}</p>
                <div class="craft-head">
                  <div class="craft-headline">
                    <strong>{{ craft?.objective || taskDetail.state.objective }}</strong>
                    <span class="craft-mode" :class="craft?.mode">{{ craft?.mode === 'deep' ? t('agent.page.craftModeDeep') : t('agent.page.craftModeClean') }}</span>
                  </div>
                  <div class="recon-task-controls">
                    <button type="button" :disabled="craftBusy" @click="craftRefresh()">⟳ {{ t('agent.page.refresh') }}</button>
                    <button type="button" :disabled="!craft?.paths.report" @click="craftOpenReport()">{{ t('agent.page.craftReport') }}</button>
                    <button type="button" :disabled="!craft?.paths.entry" @click="craftOpenApp()">{{ t('agent.page.craftPreviewApp') }}</button>
                  </div>
                </div>

                <ol class="craft-stages">
                  <li v-for="stage in craftStages" :key="stage.id" :class="{ active: stage.active, done: stage.done }">
                    <i class="craft-stage-dot" />
                    <span>{{ t('agent.page.craftStage_' + stage.id) }}</span>
                  </li>
                </ol>

                <div class="craft-scores">
                  <div class="craft-score" :class="craftTone(craftLatest?.overall)"><small>{{ t('agent.page.craftOverall') }}</small><b>{{ craftPercent(craftLatest?.overall) }}</b></div>
                  <div class="craft-score"><small>{{ t('agent.page.craftElementScore') }}</small><b>{{ craftPercent(craftLatest?.element) }}</b></div>
                  <div class="craft-score"><small>{{ t('agent.page.craftPixelScore') }}</small><b>{{ craftPercent(craftLatest?.pixel) }}</b></div>
                  <div class="craft-score"><small>{{ t('agent.page.craftRound') }}</small><b>{{ craft?.round ?? 0 }}</b></div>
                  <div class="craft-score"><small>{{ t('agent.page.craftThreshold') }}</small><b>{{ craft?.threshold ?? 95 }}%</b></div>
                  <div class="craft-score"><small>{{ t('agent.page.craftConfidence') }}</small><b>{{ craftPercent(craftLatest?.confidence) }}</b></div>
                </div>

                <section class="recon-block craft-block">
                  <h4>{{ t('agent.page.craftWidths') }} <b>{{ craftChecklist.length }}</b></h4>
                  <p v-if="!craftHasStudy" class="tree-msg">{{ t('agent.page.craftEmpty') }}</p>
                  <ul v-else class="craft-checks">
                    <li v-for="row in craftChecklist" :key="row.width" :class="{ pass: row.pass }">
                      <span class="craft-width">{{ row.width }} px</span>
                      <span class="craft-mini">{{ t('agent.page.craftElementScore') }} <b>{{ row.element }}%</b></span>
                      <span class="craft-mini">{{ t('agent.page.craftPixelScore') }} <b>{{ craftPercent(row.pixel) }}</b></span>
                      <span class="craft-mini">{{ t('agent.page.craftDifferences') }} <b>{{ row.differences }}</b></span>
                      <span class="craft-verdict">{{ row.pass ? t('agent.page.craftPass') : t('agent.page.craftFail') }}</span>
                    </li>
                  </ul>
                  <p v-if="craftHasStudy && !craftChecklist.length" class="tree-msg">{{ t('agent.page.craftNoCheckYet') }}</p>
                </section>

                <section class="recon-block craft-block">
                  <h4>{{ t('agent.page.craftDifferences') }} <b>{{ craftDifferenceTotal }}</b></h4>
                  <p v-if="!craftDifferences.length" class="tree-msg">{{ t('agent.page.craftNoDifferences') }}</p>
                  <ul v-else class="craft-diffs">
                    <li v-for="(diff, index) in craftDifferences.slice(0, 40)" :key="index">
                      <span class="recon-badge intent">{{ diff.kind }}</span>
                      <span class="craft-diff-width">{{ diff.width }}px</span>
                      <code class="craft-diff-path">{{ diff.path }}</code>
                      <span class="craft-diff-values">{{ diff.original || '—' }} → {{ diff.rebuilt || '—' }}<i v-if="diff.delta != null"> ({{ diff.delta }}px)</i></span>
                    </li>
                    <li v-if="craftDifferenceTotal > 40" class="tree-msg">{{ t('agent.page.craftMore', { n: craftDifferenceTotal - 40 }) }}</li>
                  </ul>
                </section>

                <section class="recon-block craft-block">
                  <h4>{{ t('agent.page.craftInbox') }} <b>{{ craftInbox.length }}</b></h4>
                  <form class="craft-form" @submit.prevent="craftRequest()">
                    <input v-model="craftRequestText" :placeholder="t('agent.page.craftInboxPlaceholder')" :disabled="craftBusy" />
                    <button type="submit" :disabled="craftBusy || !craftRequestText.trim()">{{ t('agent.page.craftSendRequest') }}</button>
                  </form>
                  <ul class="craft-inbox">
                    <li v-for="item in craftInbox" :key="item.id">
                      <span>{{ item.text }}</span>
                      <small>#{{ item.round }}</small>
                      <button type="button" :disabled="craftBusy" @click="craftApply(item.id)">{{ t('agent.page.craftApply') }}</button>
                    </li>
                  </ul>
                </section>

                <section class="recon-block craft-block">
                  <h4>{{ t('agent.page.craftActions') }}</h4>
                  <div class="craft-actions">
                    <label><span>{{ t('agent.page.craftStudyUrl') }}</span><input v-model="craftStudyUrl" :placeholder="craft?.target || 'https://…'" /></label>
                    <div class="craft-mode-switch">
                      <button type="button" :class="{ active: craft?.mode !== 'deep' }" :disabled="craftBusy" @click="craftSetMode('clean_room')">{{ t('agent.page.craftModeClean') }}</button>
                      <button type="button" :class="{ active: craft?.mode === 'deep' }" :disabled="craftBusy" @click="craftSetMode('deep')">{{ t('agent.page.craftModeDeep') }}</button>
                    </div>
                    <button type="button" :disabled="craftBusy" @click="craftStudy()">{{ t('agent.page.craftStudyBtn') }}</button>
                  </div>
                  <div class="craft-actions">
                    <label class="grow"><span>{{ t('agent.page.craftBuildNote') }}</span><input v-model="craftBuildNote" :placeholder="t('agent.page.craftBuildNote')" /></label>
                    <button type="button" :disabled="craftBusy || !craftHasStudy" @click="craftBuild()">{{ t('agent.page.craftBuildBtn') }}</button>
                    <button type="button" class="primary" :disabled="craftBusy || !craftCanCheck" @click="craftCheck()">{{ t('agent.page.craftCheckBtn') }}</button>
                  </div>
                  <div class="craft-actions">
                    <label><span>{{ t('agent.page.craftThreshold') }}</span><input v-model="craftThresholdDraft" type="number" min="0" max="100" :placeholder="String(craft?.threshold ?? 95)" /></label>
                    <button type="button" :disabled="craftBusy" @click="craftSetThreshold()">{{ t('agent.page.craftThresholdBtn') }}</button>
                    <button type="button" :disabled="craftBusy" @click="craftReady()">{{ t('agent.page.craftReadyBtn') }}</button>
                  </div>
                </section>

                <section class="recon-block craft-block">
                  <h4>{{ t('agent.page.craftArtifacts') }} <b>{{ craftArtifacts.length }}</b></h4>
                  <ul class="craft-artifacts">
                    <li v-for="row in craftArtifacts.slice(0, 60)" :key="row.file">
                      <span class="craft-art-kind">{{ row.kind }}</span>
                      <code>{{ row.file }}</code>
                      <small>{{ craftBytes(row.bytes) }}</small>
                      <button type="button" @click="craftOpen(row)">{{ t('agent.page.craftOpen') }}</button>
                    </li>
                  </ul>
                </section>

                <section v-if="craftLimitations.length" class="recon-block craft-block">
                  <h4>{{ t('agent.page.craftLimitations') }}</h4>
                  <ul class="recon-items craft-limits">
                    <li v-for="(line, index) in craftLimitations.slice(-8)" :key="index" class="recon-item"><i class="recon-dot" />{{ line }}</li>
                  </ul>
                </section>
              </div>
            </template>
            <!-- 报告 -->
            <template v-else>
              <div class="recon-task-controls">
                <button type="button" :disabled="taskReportBusy" @click="generateTaskReport(false)">{{ t('agent.page.taskReportGenerate') }}</button>
                <button type="button" :disabled="taskReportBusy" @click="generateTaskReport(true)">{{ t('agent.page.taskReportSave') }}</button>
              </div>
              <pre v-if="taskReport" class="recon-report">{{ taskReport }}</pre>
            </template>
          </template>
        </div>
      </div>
      <header v-if="!showingTask && !isEmptyChat" class="conversation-header">
        <div class="conversation-heading"><h2>{{ session?.prompt || t('agent.page.conversationTitle') }}</h2><p>{{ session && isLife(session) ? t('agent.page.lifeSessionSubtitle') : t('agent.page.ongoingSubtitle') }}</p></div>
        <!-- Live sub-agents, one click from the conversation. A child that is still
             running is the thing a reader most wants to check, and it used to be
             reachable only by scrolling to the card that spawned it. -->
        <!-- Collapsed by default: a run with six workers filled the whole header with chips
             and pushed the session title out of view. The count is the part a reader needs at a
             glance; the names are what they open it for. -->
        <div class="conversation-actions">
          <span class="browser-status" :class="{on:browserStatus?.running,off:browserStatus&&!browserStatus.enabled}" :title="browserTooltip"><i aria-hidden="true" />{{ browserLabel }}</span>
          <span v-if="active" class="running">{{ t('agent.page.running') }}<template v-if="activeProgress"> · {{ activeProgress.percent }}%<template v-if="activeProgress.note"> — {{ activeProgress.note }}</template></template></span>
          <div v-if="session" class="session-actions">
            <button type="button" class="icon-btn" :disabled="!!active" :title="session.state === 'archived' ? t('agent.page.restore') : t('agent.page.archive')" @click="manage(session.state === 'archived' ? 'restore' : 'archive')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 7h16M6 7v11a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7M9.5 11h5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <button type="button" class="icon-btn danger" :disabled="!!active" :title="t('agent.page.delete')" @click="manage('delete')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M8 7l1 12h6l1-12" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          </div>
        </div>
      </header>
          <nav v-if="agentSessions.length" class="agent-chips-row" :class="{ open: chipsOpen }" :aria-label="t('agent.page.agentsInTurn')">
            <button
              type="button"
              class="agent-chips-label md-state-layer"
              :aria-expanded="chipsOpen"
              :title="chipsOpen ? t('agent.page.collapseAgents') : t('agent.page.expandAgents')"
              @click="chipsOpen = !chipsOpen"
            >
              <span class="agent-chips-toggle" :class="{ open: chipsOpen }" aria-hidden="true">▸</span>
              {{ t('agent.page.agentsCount', { n: agentSessions.length }) }}
            </button>
            <!-- One row per agent, indented by depth. A sub-agent can spawn sub-agents, and a
                 flat run of chips made a grandchild look like a sibling; the indent is what says
                 which agent handed the work to which. -->
            <div v-if="chipsOpen" class="agent-chips-list">
              <button
                v-for="node in agentSessions"
                :key="node.row.task_id"
                type="button"
                class="agent-chip"
                :class="[node.row.state, lane(node.row) ? 'lane-' + lane(node.row)!.color : '', { nested: node.depth > 1 }]"
                :style="{ marginLeft: (node.depth - 1) * 14 + 'px' }"
                :title="node.row.prompt"
                @click="focusAgent(node.row)"
              >
                <span class="agent-chip-dot" aria-hidden="true" />
                <span class="agent-chip-text">{{ shortLabel(node.row.prompt || '') }}</span>
                <span v-if="node.children" class="agent-chip-kids">{{ node.children }}</span>
              </button>
            </div>
          </nav>

      <div v-if="!showingTask && (error || store.error)" class="error error-bar" role="alert"><span class="error-text">{{ error || store.error }}</span><button type="button" class="error-close" :aria-label="t('agent.page.close')" :title="t('agent.page.close')" @click="dismissError"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button></div>
      <div v-if="!showingTask" ref="transcript" class="transcript" @scroll.passive="onTranscriptScroll" @dragenter="onDragEnter" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDropFiles">
        <Transition name="view-swap" mode="out-in">
        <div v-if="activeSub" key="sub" class="sub-view">
          <header class="sub-view-header">
            <button type="button" @click="closeSub">← {{ subStack.length > 1 ? t('agent.page.backOneLevel') : t('agent.page.backToChat') }}</button>
            <div>
              <h3>{{ t('agent.page.subagent') }}</h3>
              <p class="muted">{{ activeSub.prompt }}</p>
            </div>
            <span :class="activeSub.state">{{ stateName(activeSub.state) }}</span>
          </header>
          <nav class="agent-switch" :aria-label="t('agent.page.agentsInTurn')">
            <!-- This strip only renders while a sub-agent is open, so main is never
                 the current one here; it is still listed because it is the way back. -->
            <button type="button" class="agent-switch-item" @click="focusMain">{{ t('agent.page.mainAgent') }}</button>
            <button
              v-for="node in agentSessions"
              :key="node.row.task_id"
              type="button"
              class="agent-switch-item"
              :class="{ chosen: activeSub.task_id === node.row.task_id }"
              :title="node.row.prompt"
              @click="focusAgent(node.row)"
            >
              <span class="agent-switch-dot" :class="[node.row.state, 'lane-' + (lane(node.row)?.color || 'sky')]" aria-hidden="true">●</span>
              <span class="agent-switch-label" :style="{ paddingLeft: (node.depth - 1) * 12 + 'px' }">{{ shortLabel(node.row.prompt || '') }}</span>
            </button>
          </nav>
          <div class="sub-view-body">
            <div class="bubble user sub-brief"><div class="message-head"><b>{{ t('agent.page.subagentBrief') }}</b><time>{{ time(activeSub.started_at) }}</time></div><div class="message-text">{{ activeSub.prompt }}</div></div>
            <template v-for="step in childSteps(activeSub)" :key="step.task_id">
              <div v-if="step.kind === 'think' && (step.result || step.reasoning || step.state === 'running' || step.error)" class="agent-speech" :class="lane(activeSub) ? 'lane-' + lane(activeSub)!.color : ''"><small v-if="modelAnnotation(step)" class="muted model-annotation" :class="{fallback: modelInfo(step).fellBack}" :title="modelReason(step)">{{ modelAnnotation(step) }}</small><ThinkChain v-if="step.reasoning" :reasoning="step.reasoning" :open="step.state === 'running' && !step.result" :running="step.state === 'running' && !step.result" :started-at="step.started_at" :label="t('agent.page.reasoning')" /><template v-if="step.result"><MarkdownContent :content="step.result" :file-url="artifactRawUrl" @open="openPath" /><span v-if="step.state === 'running'" class="running"> ▍</span></template><small v-else-if="step.state === 'running'" class="muted">{{ t('agent.page.subagentDrafting') }}</small><p v-if="step.error" class="error">{{ friendlyError(step.error) }}</p></div>
              <div v-else-if="step.kind === 'subagent'" class="subagent-card nested">
                <button type="button" class="subagent-card-head" @click="openSub(step)"><span :class="step.state">●</span><strong>{{ t('agent.page.subagent') }}</strong><span class="subagent-prompt">{{ step.prompt }}</span><small>{{ stateName(step.state) }}</small><span class="subagent-chevron" aria-hidden="true">▸</span></button>
              </div>
              <ToolStepCard v-else-if="step.kind === 'tool'" :step="step" :executor-id="executor?.plugin_id" :format-error="friendlyError" @open="(path) => openFilePreview(path, { confirmDiscard: true })" />
              <details v-else-if="step.kind !== 'think'"><summary><span :class="step.state">●</span> {{ stepLabel(step) }} · {{ step.prompt }} <small>{{ stateName(step.state) }}</small></summary><pre>{{ step.result || step.error || (step.state === 'running' ? t('agent.page.executing') : t('agent.page.completedNoOutput')) }}</pre></details>
            </template>
            <div v-if="subFinal(activeSub)" class="agent-speech"><MarkdownContent :content="subFinal(activeSub)" :file-url="artifactRawUrl" @open="openPath" /></div>
            <p v-if="activeSub.error" class="error">{{ friendlyError(activeSub.error) }}</p>
            <p v-if="!childSteps(activeSub).length && !subFinal(activeSub) && !activeSub.error" class="muted">{{ activeSub.state === 'running' ? t('agent.page.subagentRunning') : t('agent.page.noChildSteps') }}</p>
          </div>
        </div>
        <div v-else key="main" class="main-view">
        <div v-if="turnsLoading" class="turns-skeleton" role="status" :aria-label="t('agent.page.loading')">
          <div class="skeleton-row right"><span class="skeleton-bar user" /></div>
          <div class="skeleton-row"><span class="skeleton-bar agent" /></div>
          <div class="skeleton-row right"><span class="skeleton-bar user short" /></div>
          <div class="skeleton-row"><span class="skeleton-bar agent long" /></div>
        </div>
        <div v-else-if="!turns.length && !contextSummary" class="welcome"><h2>{{ t('agent.page.welcomeTitle') }}</h2><p>{{ t('agent.page.welcomeBody') }}</p><p>{{ t('agent.page.welcomeLife') }}</p><div class="welcome-suggestions" role="list"><button v-for="(key, i) in ['sug1', 'sug2', 'sug3']" :key="key" type="button" role="listitem" class="welcome-suggestion md-state-layer" @click="useSuggestion(key)">{{ t(`agent.page.${key}`) }}</button></div></div>
        <article v-if="contextSummary" class="context-summary">
          <div class="context-summary-head"><strong>{{ t('agent.page.contextSummary') }}</strong><time>{{ time(contextSummary.started_at) }}</time></div>
          <MarkdownContent :content="contextSummary.result || ''" :file-url="artifactRawUrl" @open="openPath" />
        </article>
        <button v-if="store.hasOlderTurns(selectedId)" class="load-earlier" type="button" @click="store.olderSessionTurns(selectedId)">{{ t('agent.page.loadEarlier') }}</button>
        <article v-for="turn in visibleTurns" :key="turn.task_id" class="turn">
          <div class="bubble user" :class="{ editing: editingId === turn.task_id }"><div class="message-head"><b>{{ isLife(turn) ? 'LIFE' : t('agent.page.you') }}</b><time>{{ time(turn.started_at) }}</time></div>
                        <template v-if="editingId === turn.task_id">
              <textarea ref="editArea" v-model="editDraft" class="bubble-edit" rows="3" :aria-label="t('agent.page.edit')" @keydown.esc.prevent="cancelEdit" @keydown.ctrl.enter.prevent="submitEdit(turn)" @keydown.meta.enter.prevent="submitEdit(turn)" />
              <div class="bubble-edit-actions">
                <button type="button" class="bubble-action" @click="cancelEdit">{{ t('agent.page.cancel') }}</button>
                <button type="button" class="bubble-action primary" :disabled="!editDraft.trim() || busy" @click="submitEdit(turn)">{{ t('agent.page.editSend') }}</button>
              </div>
            </template>
            <template v-else>
              <div
                :ref="(el) => watchBubble(el, turn.task_id)"
                class="message-text"
                :data-turn-id="turn.task_id"
                :class="{ clamped: !expandedTurns.has(turn.task_id) }"
              >{{ turn.prompt?.replace(/^\[thinking_intensity=\w+\]\s*/, '') }}</div>
              <button
                v-if="clampedOverflow.has(turn.task_id) || expandedTurns.has(turn.task_id)"
                type="button"
                class="expand-toggle"
                @click="toggleTurn(turn.task_id)"
              >{{ expandedTurns.has(turn.task_id) ? t('agent.page.collapse') : t('agent.page.expand') }}</button>
                            <div v-if="turn.attachments?.length" class="bubble-files">
                <a v-for="(file, index) in turn.attachments" :key="`${file.url}-${index}`" class="bubble-file" :href="safeUrl(file.url) || undefined" target="_blank" rel="noopener" :title="file.name">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M16.5 6.5 8.9 14.1a2.5 2.5 0 0 0 3.5 3.5l7.6-7.6a4.5 4.5 0 0 0-6.4-6.4l-8.3 8.3a6.5 6.5 0 0 0 9.2 9.2l5.6-5.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
                  <span class="bubble-file-name">{{ file.name }}</span>
                  <small v-if="file.size">{{ humanSize(file.size) }}</small>
                </a>
              </div>
            </template>
          </div>
          <div v-if="editingId !== turn.task_id" class="turn-actions end">
            <button v-if="canEdit(turn)" type="button" class="bubble-action" :title="t('agent.page.editHint')" @click="startEdit(turn)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16v4z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>{{ t('agent.page.edit') }}
            </button>
            <button type="button" class="bubble-action" @click="copyMessage(turn.prompt)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
              <span class="bubble-action-label">{{ t('agent.page.copy') }}</span>
            </button>
          </div>
          <div class="bubble agent"><div class="message-head"><b>Agent</b><span :class="turn.state">{{ stateName(turn.state) }}</span></div>
            <details v-if="workSteps(turn).length" class="turn-collapse" :open="!turnFinished(turn)">
              <summary>
                <span class="turn-collapse-icon" :class="turn.state" aria-hidden="true">{{ turnStateIcon(turn.state) }}</span>
                <span class="turn-collapse-state">{{ stateName(turn.state) }}</span>
                <template v-if="turnDuration(turn)"><span class="turn-collapse-dot" aria-hidden="true">·</span>{{ turnDuration(turn) }}</template>
                <span class="turn-collapse-count">{{ workSteps(turn).length }} {{ t('agent.page.steps') }}</span>
              </summary>
            <div class="steps"><template v-for="step in workSteps(turn)" :key="step.task_id">
              <div v-if="step.kind === 'think' && (step.result || step.reasoning || step.state === 'running' || step.error)" class="agent-speech"><small v-if="modelAnnotation(step)" class="muted model-annotation" :class="{fallback: modelInfo(step).fellBack}" :title="modelReason(step)">{{ modelAnnotation(step) }}</small><ThinkChain v-if="step.reasoning" :reasoning="step.reasoning" :open="step.state === 'running' && !step.result" :running="step.state === 'running' && !step.result" :started-at="step.started_at" :label="t('agent.page.reasoning')" /><template v-if="step.result"><MarkdownContent :content="step.result" :file-url="artifactRawUrl" @open="openPath" /><span v-if="step.state === 'running'" class="running"> ▍</span></template><small v-else-if="step.state === 'running'" class="muted">{{ t('agent.page.agentDrafting') }}</small><p v-if="step.error" class="error">{{ friendlyError(step.error) }}</p></div>
              <div v-else-if="step.kind === 'subagent'" class="subagent-card">
                <button type="button" class="subagent-card-head" @click="openSub(step)">
                  <span :class="step.state">●</span>
                  <strong>{{ t('agent.page.subagent') }}</strong>
                  <span class="subagent-prompt">{{ step.prompt }}</span>
                  <small>{{ stateName(step.state) }}<template v-if="subChildCount(step)"> · {{ subChildCount(step) }} {{ t('agent.page.steps') }}</template></small>
                  <span class="subagent-chevron" aria-hidden="true">▸</span>
                </button>
                <p v-if="step.error" class="error subagent-card-error">{{ friendlyError(step.error) }}</p>
              </div>
              <ToolStepCard v-else-if="step.kind === 'tool'" :step="step" :executor-id="executor?.plugin_id" :format-error="friendlyError" @open="openPath" />
              <details v-else-if="step.kind !== 'think'"><summary><span :class="step.state">●</span> {{ stepLabel(step) }} · {{ step.prompt }} <small>{{ stateName(step.state) }}</small></summary><pre>{{ step.result || step.error || (step.state === 'running' ? t('agent.page.executing') : t('agent.page.completedNoOutput')) }}</pre></details>
            </template></div>
            </details>
            <MarkdownContent v-if="turn.result" :content="turn.result" :file-url="artifactRawUrl" @open="openPath" />
            <ArtifactPreview
              v-if="turnArtifacts(turn).length"
              :items="turnArtifacts(turn)"
              :raw-url="artifactRawUrl"
              :on-open="openPath"
            />
            <div v-if="turn.error" class="error">{{ friendlyError(turn.error) }}</div>
            <p v-if="['running','pending'].includes(turn.state)" class="muted">{{ t('agent.page.agentProcessing') }}</p>
            <!-- A finished turn with nothing in it used to render as a bordered box
                 holding only its own header: an empty card in the transcript. Saying
                 so is shorter than the box and answers the question the box raised. -->
            <p v-else-if="turnFinished(turn) && !turn.result && !turn.error && !turnArtifacts(turn).length && !workSteps(turn).length" class="muted">{{ t('agent.page.completedNoOutput') }}</p>
          </div>
          <div v-if="turn.result" class="turn-actions start">
            <button type="button" class="bubble-action" @click="copyMessage(turn.result)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
              <span class="bubble-action-label">{{ t('agent.page.copy') }}</span>
            </button>
          </div>
        </article>
        </div>
        </Transition>
        <Transition name="toast">
          <div v-if="toast" class="copy-toast" role="status" aria-live="polite">{{ toast }}</div>
        </Transition>
        <button v-if="!followLatest && !activeSub" type="button" class="jump-latest" :aria-label="t('agent.page.jumpLatest')" :title="t('agent.page.jumpLatest')" @click="jumpToLatest">↓ {{ t('agent.page.jumpLatest') }}</button>
      </div>
      <section v-if="!showingTask && !activeSub && currentPlan" class="plan-card" :class="{ collapsed: !planOpen }">
        <header class="plan-head">
          <span class="plan-dot" aria-hidden="true" />
          <strong>{{ t('agent.page.planReady') }}</strong>
          <span class="plan-meta">{{ currentPlan.title }}<template v-if="currentPlan.steps"> · {{ t('agent.page.planSteps', { n: currentPlan.steps }) }}</template></span>
          <span class="plan-actions">
            <button type="button" class="plan-btn primary" :disabled="!!active || busy" @click="buildPlan">{{ t('agent.page.planBuild') }}</button>
            <button type="button" class="plan-btn" @click="planOpen = !planOpen">{{ planOpen ? t('agent.page.planHide') : t('agent.page.planShow') }}</button>
          </span>
        </header>
        <div v-if="planOpen" class="plan-body">
          <ul v-if="planSteps.length" class="plan-review" :aria-label="t('agent.page.planReview')">
            <li v-for="step in planSteps" :key="step.n" :class="{ rejected: isRejected(step.n) }">
              <label>
                <input type="checkbox" :checked="!isRejected(step.n)" @change="toggleStep(step.n)" />
                <span class="plan-step-n">{{ step.n }}</span>
                <span>{{ step.text }}</span>
              </label>
            </li>
          </ul>
          <MarkdownContent :content="currentPlan.markdown" :file-url="artifactRawUrl" />
          <figure v-if="currentPlan.diagram" class="plan-diagram">
            <figcaption>{{ t('agent.page.planDiagram') }}</figcaption>
            <pre>{{ currentPlan.diagram }}</pre>
          </figure>
          <ul v-if="currentPlan.openQuestions.length" class="plan-questions">
            <li v-for="(question, index) in currentPlan.openQuestions" :key="index">{{ question }}</li>
          </ul>
          <iframe v-if="currentPlan.demo" class="plan-demo" sandbox="" :srcdoc="currentPlan.demo" :title="currentPlan.title" />
        </div>
      </section>
      <form v-if="!showingTask && !activeSub" class="composer" :class="{ dropping }" @submit.prevent="send()" @dragenter="onDragEnter" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDropFiles">
        <ul v-if="queuedStrip.length" class="queued" :aria-label="t('agent.page.queuedTitle')">
          <li v-for="row in queuedStrip" :key="row.key" :class="row.kind">
            <span class="queued-n" :class="row.kind">{{ row.kind === 'steer' ? '↩' : row.n }}</span>
            <span class="queued-text">{{ row.text }}</span>
            <span class="queued-kind">{{ row.kind === 'steer' ? t('agent.page.queuedSteer') : t('agent.page.queuedNext') }}</span>
            <button type="button" :title="t('agent.page.queuedRemove')" :aria-label="t('agent.page.queuedRemove')" @click="row.kind === 'steer' ? withdrawSteer(row.id || '') : dropQueued(Number(row.n) - 1)">✕</button>
          </li>
        </ul>
        <div v-if="dropping" class="drop-veil" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          <span>{{ t('agent.page.dropToUpload') }}</span>
        </div>
        <section v-if="todos.length" class="todo-panel" :class="{ collapsed: !todoOpen }" :aria-label="t('agent.page.todoList')">
          <header>
            <button type="button" class="todo-toggle" :aria-expanded="todoOpen" @click="todoOpen = !todoOpen">
              <strong>{{ t('agent.page.todo') }}</strong>
              <span>{{ todoDone }}/{{ todos.length }}</span>
              <span class="todo-caret" aria-hidden="true">▸</span>
            </button>
          </header>
          <ul>
            <li v-for="(item, index) in todos" :key="index" :class="item.status">
              <span class="todo-mark" aria-hidden="true">{{ item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '◐' : '○' }}</span>
              <span class="todo-text">{{ item.content }}</span>
            </li>
          </ul>
        </section>
        <div v-if="compactNotice" class="compact-notice" :class="{ running: compacting }"><LoadingIndicator v-if="compacting" :size="24" />{{ compactNotice }}</div>
        <div class="options-collapse" :class="{ open: optionsOpen }">
        <div class="execution-options">
          <label>{{ t('agent.page.executor') }}<AppSelect v-model="executorId" :aria-label="t('agent.page.executor')" :disabled="!!active || busy" :options="[{value:'',label:t('agent.page.autoExecutor')},...store.agents.map(agent=>({value:agent.plugin_id,label:`${agent.host?.hostname || agent.name} · ${agent.plugin_id}`,disabled:!store.isHealthy(agent)}))]" /></label>
          <label>{{ t('agent.page.workspace') }}<button type="button" class="workspace-select" :disabled="!!active || busy || !executor" :title="workdir || executor?.host?.workdir" @click="browse(workdir || executor?.host?.workdir || '')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg> {{ workdir || t('agent.page.selectFolder') }}</button></label>
          <label v-if="taskKind === 'agent'">{{ t('agent.page.agentSubKind') }}<AppSelect v-model="agentSubKind" :aria-label="t('agent.page.agentSubKind')" :disabled="!!active || busy" :options="subKindOptions" /></label>
        </div>
        </div>
        <input ref="fileInput" type="file" multiple hidden @change="onFilesPicked" />
        <div ref="composerInput" class="composer-input">
          <Teleport to="body">
            <Transition name="slash-menu">
            <div v-if="slashOpen" class="slash-menu" :style="slashMenuStyle" role="listbox" :aria-label="t('agent.page.skillsAndCommands')">
              <button v-for="(item, index) in slashItems" :key="item.name" type="button" class="slash-item" :class="{ active: index === slashIndex }" role="option" :aria-selected="index === slashIndex" @mousedown.prevent="applySlash(item)" @mouseenter="slashIndex = index">
                <span class="slash-name">/{{ item.name }}</span>
                <span class="slash-desc">{{ item.description }}</span>
              </button>
            </div>
            </Transition>
          </Teleport>
          <div v-if="attachments.length || attachError" class="attach-chips">
            <span v-for="(file, index) in attachments" :key="index" class="attach-chip" :title="`${file.mime} · ${file.size} B`">
              <span class="attach-chip-name">{{ file.name }}</span>
              <button type="button" :aria-label="t('agent.page.removeAttachment')" @click="removeAttachment(index)">×</button>
            </span>
            <span v-if="attachError" class="attach-error">{{ attachError }}</span>
          </div>
          <div v-if="steerNotice" class="steer-notice" role="status">{{ steerNotice }}</div>
          <textarea ref="composerArea" v-model="draft" :disabled="busy || session?.state === 'archived'" :placeholder="composerHint" :aria-label="t('agent.page.composerAria')" :class="{ steering: composerKind === 'steer' }" @keydown="onComposerKey" @paste="onPaste" />
          <div class="composer-actions">
            <button type="button" class="attach-fly fly" :disabled="!!active || busy || uploading || session?.state === 'archived'" :aria-label="t('agent.page.addAttachment')" @click="pickFiles">
              <LoadingIndicator v-if="uploading" :size="24" />
              <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M16.5 6.5 8.9 14.1a2.5 2.5 0 0 0 3.5 3.5l7.6-7.6a4.5 4.5 0 0 0-6.4-6.4l-8.3 8.3a6.5 6.5 0 0 0 9.2 9.2l5.6-5.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="hint right"><b>{{ t('agent.page.addAttachment') }}</b><i>{{ uploading ? t('agent.page.uploading') : t('agent.page.attachHint') }}</i></span>
            </button>
            <button v-if="composerKind === 'steer'" type="button" class="send-fly fly" :disabled="steerBusy || !canSendNow" :aria-label="t('agent.page.steerSend')" @click="sendSteer()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M21.5 2.5 10.8 13.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M21.5 2.5 14.5 21.5l-3.7-8.3-8.3-3.7 19-7z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
              <span class="hint right"><b>{{ t('agent.page.steerSend') }}</b><i>{{ t('agent.page.tipSteer') }}</i></span>
            </button>
            <button v-else type="submit" class="send-fly fly" :disabled="!canSendNow" :aria-label="t('agent.page.send')">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M21.5 2.5 10.8 13.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M21.5 2.5 14.5 21.5l-3.7-8.3-8.3-3.7 19-7z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
              <span class="hint right"><b>{{ t('agent.page.send') }}</b><i>{{ t('agent.page.tipSend') }}</i></span>
            </button>
            <button v-if="composerKind === 'steer'" type="button" class="send-fly fly stop" @click="stop" :aria-label="t('agent.page.stop')" :title="t('agent.page.stop')">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>
            </button>
            <button v-if="runningTasks.length > 1" type="button" class="send-fly fly stop-all" @click="stopAll" :aria-label="t('agent.page.stopAll')" :title="t('agent.page.stopAll')">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="5" y="8" width="14" height="9" rx="2" fill="currentColor"/><path d="M8 5h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            </button>
          </div>
        </div>
        <footer class="composer-footer">
          <div class="footer-status">
            <div v-if="contextUsage" class="ctx-usage" tabindex="0" :aria-label="t('agent.page.contextUsage')"><svg class="ctx-ring" viewBox="0 0 20 20" aria-hidden="true"><circle class="ctx-track" cx="10" cy="10" r="8"/><circle v-if="contextRatio !== null" class="ctx-arc" cx="10" cy="10" r="8" :stroke="contextRingColor" :stroke-dasharray="`${(contextRatio * CTX_RING_CIRCUMFERENCE).toFixed(2)} ${CTX_RING_CIRCUMFERENCE.toFixed(2)}`"/></svg><span class="ctx-value">{{ fmtK(contextUsage.tokens) }}</span><div class="ctx-tip" role="tooltip"><strong>{{ t('agent.page.contextUsage') }}</strong><div class="ctx-used"><b>{{ fmtK(contextUsage.tokens) }}</b><span>/ {{ fmtK(contextUsage.window) }}</span><i v-if="contextRatio !== null">{{ Math.round(contextRatio * 100) }}%</i></div><div class="ctx-row" v-for="row in ctxRows" :key="row.key"><span>{{ row.label }}</span><span>{{ row.value }}</span></div></div></div>
            <span class="connection-hint"><LoadingIndicator v-if="active?.kind === 'compact'" :size="24" /><i v-else :class="{online:store.onlineCount>0}" />{{ active?.kind === 'compact' ? t('agent.page.compacting') : store.onlineCount ? t('agent.page.executorOnline') : t('agent.page.executorOffline') }}</span>
          </div>
          <div class="footer-actions">
            <!-- One ButtonGroup for the three execution strategies. The old buttons kept
                 their description in a hover-only span, which a touch or keyboard user
                 never saw; the visible hint line below says it for everyone. -->
            <div class="mode-switch-wrap">
              <ButtonGroup
                :model-value="taskKind"
                :items="kindChoiceItems"
                variant="connected"
                shape="round"
                :label="t('agent.page.taskKind')"
                class="mode-switch"
                @update:model-value="taskKind = $event as 'plan' | 'agent' | 'work'"
              />
              <span class="mode-hint md-type-label-small muted">{{ activeKindHint }}</span>
            </div>
            <span class="footer-sep" aria-hidden="true" />
                        <button type="button" class="ct" :class="{ on: permissionMode === 'full_access' }" :disabled="!!active || busy || permBusy" :aria-pressed="permissionMode === 'full_access'" :aria-label="t('agent.page.permissions')" @click="togglePermission">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3l7 3v5.5c0 4.3-2.9 7.6-7 9.5-4.1-1.9-7-5.2-7-9.5V6l7-3z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path v-if="permissionMode === 'full_access'" d="M9 12l2.2 2.2L15.5 10" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="hint right"><b>{{ t('agent.page.permissions') }} · {{ permissionMode === 'full_access' ? t('agent.page.permFullAccess') : t('agent.page.permNormal') }}</b><i>{{ t('agent.page.tipPermission') }}</i></span>
            </button>
            <ModelThinkingPicker compact :model-id="modelId" :intensity="intensity" :models="modelOptions" :disabled="!!active || busy" @update:model-id="modelId = $event" @update:intensity="intensity = $event" @open="fetchModels" />
            <button type="button" class="ct" :class="{ on: optionsOpen }" :aria-expanded="optionsOpen" :aria-label="t('agent.page.settings')" @click="optionsOpen = !optionsOpen">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" stroke="currentColor" stroke-width="1.6"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 13.6H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="hint right"><b>{{ t('agent.page.settings') }}</b><i>{{ t('agent.page.tipSettings') }}</i></span>
            </button>
          </div>
        </footer>
      </form>
    </section>
     <DirectoryDialog :open="browserOpen" :busy="browserBusy" :error="browserError"
       :path="directory.path" :parent="directory.parent" :dirs="directory.directories"
       :roots="directory.roots" :default-dir="executor?.host?.workdir || ''"
       :hostname="executor?.host?.hostname || ''" :folder="folderName"
       @browse="browse" @create="createFolder" @select="selectDirectory" @close="closeBrowser" />
        <div v-if="renameOpen" class="directory-backdrop" @click.self="cancelRename">
      <section class="directory-dialog rename-dialog" role="dialog" aria-modal="true" :aria-label="t('agent.page.rename')" @keydown="onRenameKey">
        <h2>{{ t('agent.page.rename') }}</h2>
        <input ref="renameInput" v-model="renameValue" :placeholder="t('agent.page.workspaceName')" :aria-label="t('agent.page.workspaceName')" @keydown.enter.prevent="confirmRename" />
        <footer>
          <button type="button" @click="cancelRename">{{ t('agent.page.cancel') }}</button>
          <button type="button" :disabled="!renameValue.trim()" @click="confirmRename">{{ t('agent.page.rename') }}</button>
        </footer>
      </section>
    </div>
    <aside class="dock" :class="{open:dockOpen}" :aria-label="t('agent.page.contextTools')">
      <button type="button" class="dock-btn dock-toggle md-state-layer" :aria-expanded="dockOpen" @click="toggleDock" :aria-label="t(dockOpen ? 'agent.page.hideDock' : 'agent.page.showDock')">
        <svg v-if="!dockOpen" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1.5" stroke="currentColor" stroke-width="1.7"/><rect x="14" y="4" width="6" height="6" rx="1.5" stroke="currentColor" stroke-width="1.7"/><rect x="4" y="14" width="6" height="6" rx="1.5" stroke="currentColor" stroke-width="1.7"/><rect x="14" y="14" width="6" height="6" rx="1.5" stroke="currentColor" stroke-width="1.7"/></svg>
        <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
        <span class="hint left"><b>{{ t('agent.page.contextTools') }}</b><i>{{ t('agent.page.tipDock') }}</i></span>
      </button>
      <button type="button" class="dock-btn md-state-layer" :class="{active:browserViewOpen}" :disabled="!browserStatus?.running" @click="toggleBrowserView" :aria-label="t('agent.page.browserView')">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="4" width="18" height="15" rx="2.5" stroke="currentColor" stroke-width="1.7"/><path d="M3 8.5h18" stroke="currentColor" stroke-width="1.7"/><circle cx="6.2" cy="6.3" r=".7" fill="currentColor"/><circle cx="8.7" cy="6.3" r=".7" fill="currentColor"/></svg>
        <span class="dock-dot" :class="{on:browserStatus?.running}" />
        <span class="hint left"><b>{{ t('agent.page.browserView') }}</b><i>{{ t('agent.page.tipBrowser') }}</i></span>
      </button>
      <button type="button" class="dock-btn md-state-layer" :class="{active:treeOpen}" @click="toggleTree" :aria-label="t('agent.page.projectTree')">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
        <span class="hint left"><b>{{ t('agent.page.projectTree') }}</b><i>{{ t('agent.page.tipTree') }}</i></span>
      </button>
      <button type="button" class="dock-btn md-state-layer" :class="{active:gitOpen}" :disabled="!gitRoot" @click="gitOpen=!gitOpen" :aria-label="t('agent.page.gitTitle')">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="6" cy="6" r="2.4" stroke="currentColor" stroke-width="1.7"/><circle cx="6" cy="18" r="2.4" stroke="currentColor" stroke-width="1.7"/><circle cx="18" cy="8" r="2.4" stroke="currentColor" stroke-width="1.7"/><path d="M6 8.4v7.2M18 10.4c0 3-2.4 3.6-6 3.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
        <span class="hint left"><b>{{ t('agent.page.gitTitle') }}</b><i>{{ t('agent.page.tipGit') }}</i></span>
      </button>
      <button type="button" class="dock-btn md-state-layer" :class="{active:termOpen}" @click="toggleTerm" :aria-label="t('agent.page.terminal')">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5" stroke="currentColor" stroke-width="1.7"/><path d="M7.5 9l3 3-3 3M13 15h4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span class="hint left"><b>{{ t('agent.page.terminal') }}</b><i>{{ t('agent.page.tipTerm') }}</i></span>
      </button>
      <button type="button" class="dock-btn md-state-layer" :class="{active:usageOpen}" @click="toggleUsage" :aria-label="t('agent.page.contextUsage')">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span class="hint left"><b>{{ t('agent.page.contextUsage') }}</b><i>{{ t('agent.page.tipUsage') }}</i></span>
      </button>
      <!-- The intent ledger, promoted out of the transcript into the session rail: it describes
           the whole conversation, not the message it happens to sit under. -->
      <button type="button" class="dock-btn md-state-layer" :class="{active:intentOpen}" :disabled="!currentIntent" @click="intentOpen=!intentOpen" :aria-label="t('agent.page.intentTitle')">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M4.5 6.2l1 1 2-2M4.5 12.2l1 1 2-2M4.5 18.2l1 1 2-2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span v-if="currentIntent" class="dock-dot" :class="{on: currentIntent.rate >= 100}" />
      </button>
      <button type="button" class="dock-btn md-state-layer" :class="{active:hostOpen}" @click="hostOpen=!hostOpen" :aria-label="t('agent.page.host')">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M8 20h8M12 16v4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
        <span class="hint left"><b>{{ t('agent.page.host') }}</b><i>{{ t('agent.page.tipHost') }}</i></span>
      </button>
    </aside>

    <GitPanel v-if="gitOpen" :root="gitRoot" @close="gitOpen=false" />

    <Transition name="browser-panel">
    <section v-if="browserViewOpen" class="browser-panel" :style="panelStyle">
      <div class="browser-toolbar" @pointerdown="onToolbarDown">
        <span class="browser-grab" aria-hidden="true">⠿</span>
        <button type="button" :disabled="!browserStatus?.running || !browserStatus?.canGoBack || browserBusyAction" :title="t('agent.page.back')" @click="postBrowserAction({ action: 'back' })">◀</button>
        <button type="button" :disabled="!browserStatus?.running || !browserStatus?.canGoForward || browserBusyAction" :title="t('agent.page.forward')" @click="postBrowserAction({ action: 'forward' })">▶</button>
        <button type="button" :disabled="!browserStatus?.running || browserBusyAction" :title="t('agent.page.browserReload')" @click="postBrowserAction({ action: 'reload' })">⟳</button>
        <form class="browser-url" @submit.prevent="browserGoto">
          <span class="browser-lock" :class="{on:browserStatus?.running}">●</span>
          <input v-model="browserUrlInput" :placeholder="browserStatus?.url || 'about:blank'" @focus="browserUrlFocused = true" @blur="browserUrlFocused = false" />
        </form>
        <button type="button" :title="t('agent.page.close')" @click="toggleBrowserView">✕</button>
      </div>
      <div v-if="browserTabs.length" class="browser-tabbar">
        <button v-for="tab in browserTabs" :key="tab.id" type="button" class="browser-tab" :class="{active:tab.active}" :title="tab.url" @click="browserActivateTab(tab.id)">
          <span class="browser-tab-title">{{ tab.title || tab.url || 'about:blank' }}</span>
          <span class="browser-tab-close" :title="t('agent.page.closeTab')" @click.stop="browserCloseTab(tab.id)">✕</span>
        </button>
        <button type="button" class="browser-tab-new" :title="t('agent.page.newTab')" @click="browserNewTab">+</button>
      </div>
      <div class="browser-viewport" tabindex="0" @wheel="onViewWheel" @pointerdown="onViewDown" @pointermove="onViewMove" @pointerup="onViewUp" @keydown="onViewKey" @contextmenu.prevent>
        <img v-if="browserStreamSrc" ref="browserImg" :src="browserStreamSrc" alt="browser viewport" draggable="false" @error="onBrowserStreamError" />
        <p v-else class="browser-empty">{{ browserStatus?.error || (browserStatus?.running ? t('agent.page.connecting') : t('agent.page.browserNotRunning')) }}</p>
      </div>
      <span class="browser-resize" :title="t('agent.page.resize')" @pointerdown="onResizeDown"></span>
    </section>
    </Transition>

    <Transition name="browser-panel">
    <section v-if="treeOpen" class="tree-panel" :style="treePanelStyle">
      <div class="browser-toolbar" @pointerdown="onTreeDown">
        <span class="browser-grab" aria-hidden="true">⠿</span>
        <strong class="tree-title">{{ t('agent.page.projectTree') }}</strong>
        <button type="button" :title="t('agent.page.workspaceRootAction')" @click="treeReload(treeRootPathFor())"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 11l8-7 8 7M6 10v9h12v-9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button type="button" :title="t('agent.page.refresh')" @click="treeReload(treeRootPath)"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button type="button" :title="t('agent.page.close')" @click="treeOpen=false"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
      </div>
      <div class="tree-crumb" :title="treeRootPath || executor?.host?.workdir || ''">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
        <span>{{ treeRootPath || executor?.host?.workdir || t('agent.page.workspaceRoot') }}</span>
      </div>
      <div class="tree-body">
        <div class="tree-list" role="tree">
          <div v-if="treeLoading" class="tree-state"><LoadingIndicator :size="24" />{{ t('agent.page.loading') }}</div>
          <div v-else-if="treeError" class="tree-state error">{{ treeError }}</div>
          <template v-else>
            <button v-for="row in treeRows" :key="row.path" type="button" class="tree-row md-state-layer" :class="{dir:row.dir,sel:fileData?.path===row.path}" :style="{ paddingLeft: (10 + row.depth * 16) + 'px' }" :title="row.path" @click="treeToggle(row)">
              <span class="tree-chev" :class="{open:row.expanded}">
                <LoadingIndicator v-if="row.loading" :size="24" />
                <svg v-else-if="row.dir" width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </span>
              <span class="tree-icon" :class="fileKind(row.name, row.dir)">
                <svg v-if="row.dir" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="currentColor" opacity=".16"/><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
                <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 3h7l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" fill="currentColor" opacity=".14"/><path d="M13 3v5h5M6 3h7l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
              </span>
              <span class="tree-name">{{ row.name }}</span>
            </button>
            <div v-if="!treeRows.length" class="tree-state">{{ t('agent.page.emptyFolder') }}</div>
          </template>
        </div>
      </div>
      <span class="browser-resize" :title="t('agent.page.resize')" @pointerdown="onTreeResizeDown"></span>
    </section>
    </Transition>

    <Transition name="browser-panel">
    <section v-if="intentOpen" class="usage-panel intent-panel" :style="intentPanelStyle">
      <div class="browser-toolbar" @pointerdown="onUsageDown">
        <span class="browser-grab" aria-hidden="true">⠿</span>
        <strong class="tree-title">{{ t('agent.page.intentTitle') }}</strong>
        <button type="button" :title="t('agent.page.close')" @click="intentOpen=false">✕</button>
      </div>
      <div class="usage-body intent-body">
        <!-- Reuses the strip's own rendering so the panel and the inline copy can never
             disagree about what the ledger says. -->
        <IntentStrip
          v-if="currentIntent"
          :intents="currentIntent.intents"
          :rate="currentIntent.rate"
          :approach="currentIntent.approach"
          :review="currentIntent.review"
          :can-edit="intentEditable"
          :saving="intentSaving"
          @save="saveIntents"
        />
        <p v-else class="tree-msg">{{ t('agent.page.intentEmpty') }}</p>
        <p v-if="intentSaveError" class="intent-save-error">{{ intentSaveError }}</p>
        <small v-if="intentTurnLabel" class="muted intent-stamp">{{ t('agent.page.intentUpdatedAt') }} {{ intentTurnLabel }}</small>
      </div>
      <span class="browser-resize" :title="t('agent.page.resize')" @pointerdown="onUsageResizeDown"></span>
    </section>
    </Transition>

    <Transition name="browser-panel">
    <section v-if="usageOpen" class="usage-panel" :style="usagePanelStyle">
      <div class="browser-toolbar" @pointerdown="onUsageDown">
        <span class="browser-grab" aria-hidden="true">⠿</span>
        <strong class="tree-title">{{ t('agent.page.contextUsage') }}</strong>
        <button type="button" :title="t('agent.page.refresh')" @click="fetchContextUsage()">⟳</button>
        <button type="button" :title="t('agent.page.close')" @click="usageOpen=false">✕</button>
      </div>
      <div class="usage-body">
        <div class="usage-big"><b>{{ fmtK(contextUsage?.tokens || 0) }}</b><span>{{ t('agent.page.tokensUsed') }}</span></div>
        <!-- The window the meter divides by, and how it was matched. Without this the
             panel showed a denominator with no provenance. -->
        <div v-if="ctxMatch" class="ctx-match panel" :class="{ fallback: ctxMatch.fallback }">
          <span class="ctx-match-model" :title="ctxMatch.model">{{ ctxMatch.model }}</span>
          <span class="ctx-match-window">{{ ctxMatch.window }}</span>
          <span class="ctx-match-source">{{ ctxMatch.source }}</span>
        </div>
        <div class="ctx-row" v-for="row in ctxRows" :key="row.key"><span>{{ row.label }}</span><span>{{ row.value }}</span></div>
        <p v-if="!ctxRows.length" class="tree-msg">{{ t('agent.page.noData') }}</p>
      </div>
      <span class="browser-resize" :title="t('agent.page.resize')" @pointerdown="onUsageResizeDown"></span>
    </section>
    </Transition>

    <Transition name="browser-panel">
    <section v-if="hostOpen" class="host-window" :style="hostPanelStyle">
      <div class="browser-toolbar" @pointerdown="onHostDown">
        <span class="browser-grab" aria-hidden="true">⠿</span>
        <strong class="tree-title">{{ t('agent.page.host') }}</strong>
        <button type="button" :title="t('agent.page.refresh')" @click="fetchHost()">⟳</button>
        <button type="button" :title="t('agent.page.close')" @click="hostOpen=false">✕</button>
      </div>
      <div class="host-body">
        <template v-if="executor">
          <div class="host-head">
            <span class="host-name">{{ executor.host?.hostname || executor.name }}</span>
            <span class="host-status" :class="store.isHealthy(executor) ? 'ok' : 'off'">{{ store.isHealthy(executor) ? t('agent.page.online') : t('agent.page.offline') }}</span>
          </div>
          <div class="usage-rings">
            <div class="usage-metric"><div class="usage-ring" :style="ringStyle(cpuDisplay)"><b>{{ Math.round(cpuDisplay) }}%</b></div><span>CPU</span></div>
            <div class="usage-metric"><div class="usage-ring" :style="ringStyle(memDisplay)"><b>{{ Math.round(memDisplay) }}%</b></div><span>{{ t('agent.page.memory') }}</span></div>
            <small class="host-sampled">{{ hostUsage ? t('agent.page.sampled') + ' ' + time(hostUsage.sampled_at) : t('agent.page.sampling') }}</small>
          </div>
          <dl class="host-details">
            <div><dt>{{ t('agent.page.address') }}</dt><dd>{{ executor.address }}</dd></div>
            <div><dt>{{ t('agent.page.os') }}</dt><dd>{{ executor.host?.os || '—' }} / {{ executor.host?.arch || '—' }}</dd></div>
            <div><dt>CPU</dt><dd>{{ executor.host?.cpu_model || '—' }} · {{ executor.host?.cpu_cores || '—' }} {{ t('agent.page.cores') }}</dd></div>
            <div><dt>{{ t('agent.page.memory') }}</dt><dd>{{ gib(executor.host?.memory_available_bytes) }} / {{ gib(executor.host?.memory_total_bytes) }}</dd></div>
            <div><dt>{{ t('agent.page.activeTasks') }}</dt><dd>{{ executor.active_tasks }}</dd></div>
            <div><dt>{{ t('agent.page.heartbeat') }}</dt><dd>{{ executor.last_heartbeat_age_seconds }}s</dd></div>
            <div><dt>{{ t('agent.page.workdir') }}</dt><dd>{{ executor.host?.workdir || '—' }}</dd></div>
          </dl>
        </template>
        <p v-else class="host-empty">{{ t('agent.page.noHostInfo') }}</p>
      </div>
      <span class="browser-resize" :title="t('agent.page.resize')" @pointerdown="onHostResizeDown"></span>
    </section>
    </Transition>

    <Transition name="browser-panel">
    <section v-if="fileOpen" class="file-panel" :style="filePanelStyle" @pointerdown="cancelAutoClose" @wheel.passive="cancelAutoClose" @keydown="cancelAutoClose">
      <div class="browser-toolbar" @pointerdown="onFileDown">
        <span class="browser-grab" aria-hidden="true">⠿</span>
        <strong class="tree-title" :title="fileData?.path">{{ baseName(fileData?.path) || t('agent.page.file') }}</strong>
        <span v-if="fileFollowing" class="file-live" :title="t('agent.page.streaming')"><span class="file-live-dot" aria-hidden="true"></span>{{ t('agent.page.streaming') }}</span>
        <span v-if="fileDirty" class="file-dirty" :title="t('agent.page.unsaved')" aria-hidden="true"></span>
        <button v-if="isPlanFile(fileData?.path)" type="button" class="file-build-plan" :disabled="planBuilding || !!active || busy" :title="t('agent.page.planBuildHint')" @click="buildFromPlanFile">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 4l14 8-14 8V4z" fill="currentColor" opacity=".18"/><path d="M5 4l14 8-14 8V4z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
          {{ t('agent.page.planBuild') }}
        </button>
        <button v-if="fileView === 'markdown'" type="button" :title="mdSource ? t('agent.page.renderedPreview') : t('agent.page.viewSource')" @click="mdSource = !mdSource"><svg v-if="mdSource" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.6"/></svg><svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M8.5 6 3 12l5.5 6M15.5 6 21 12l-5.5 6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button v-if="fileEditable || fileDirty" type="button" :disabled="!fileDirty || fileSaving" :title="t('agent.page.saveShortcut')" @click="saveFile"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 3h11l3 3v15H5V3z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M8 3v6h8M8 21v-7h8v7" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg></button>
        <button type="button" :disabled="!fileData || fileLoading" :title="t('agent.page.reload')" @click="reloadFile"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button type="button" :title="t('agent.page.close')" @click="closeFilePanel"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
      </div>
      <p v-if="fileLoading" class="tree-msg">{{ t('agent.page.loading') }}</p>
      <p v-else-if="fileError" class="tree-msg error">{{ fileError }}</p>
      <FileViewer v-else-if="fileData" v-model="fileDraft" :path="fileData.path" :view="fileView" :bytes="fileBytes" :mime="fileMime" :text="fileText" :md-source="mdSource" @keydown="onFileEditorKey" />
      <p v-else class="tree-msg">{{ t('agent.page.noFile') }}</p>
      <footer v-if="fileData" class="file-foot">
        <span :title="fileData.path">{{ fileData.path }}</span>
        <small v-if="fileNotice" class="file-saved">{{ fileNotice }}</small>
        <small v-else-if="fileEditable && fileDirty" class="file-unsaved">{{ t('agent.page.unsaved') }}</small>
        <small v-else-if="fileByteLength">{{ humanSize(fileByteLength) }}</small>
        <small v-else-if="fileData.totalLines">{{ fileData.totalLines }} {{ t('agent.page.lines') }}</small>
      </footer>
      <span class="browser-resize" :title="t('agent.page.resize')" @pointerdown="onFileResizeDown"></span>
    </section>
    </Transition>

    <Transition name="browser-panel">
    <section v-if="termOpen" class="term-panel" :style="termPanelStyle">
      <div class="browser-toolbar" @pointerdown="onTermDown">
        <span class="browser-grab" aria-hidden="true">⠿</span>
        <strong class="tree-title">{{ t('agent.page.terminal') }}</strong>
        <div class="term-exec">
          <AppSelect :model-value="termExecutorId" :aria-label="t('agent.page.executor')" :options="executorOptions" :placeholder="t('agent.page.chooseExecutor')" @change="termChangeExecutor" />
        </div>
        <button type="button" :title="t('agent.page.clear')" @click="termClear"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button type="button" :title="t('agent.page.close')" @click="termOpen=false"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
      </div>
      <div ref="termBody" class="term-body">
        <p v-if="!termLines.length" class="term-hint">{{ t('agent.page.terminalHint') }}</p>
        <div v-for="(line, index) in termLines" :key="index" class="term-line" :class="line.kind">{{ line.text }}</div>
        <div v-if="termBusy" class="term-line note term-running"><LoadingIndicator :size="24" />{{ t('agent.page.terminalRunning') }}</div>
      </div>
      <form class="term-input" @submit.prevent="termRun">
        <span class="term-prompt" aria-hidden="true">❯</span>
        <input v-model="termInput" :disabled="termBusy" spellcheck="false" autocomplete="off" autocapitalize="off" :aria-label="t('agent.page.command')" :placeholder="termBusy ? t('agent.page.commandRunning') : t('agent.page.typeCommand')" @keydown="termKey" />
        <button type="submit" :disabled="termBusy || !termInput.trim()">{{ t('agent.page.run') }}</button>
      </form>
      <span class="browser-resize" :title="t('agent.page.resize')" @pointerdown="onTermResizeDown"></span>
    </section>
    </Transition>
  </main>
</template>

<style scoped src="./styles/agents-page.css"></style>
