import { reactive } from 'vue'
import { i18n } from '@0kay/host'
import { steerReply } from './composerMode'

export interface AgentInfo {
  plugin_id: string
  name: string
  version: string
  address: string
  status: string
  active_tasks: number
  missing_dependencies?: string[]
  last_heartbeat_age_seconds: number
  host?: {
    hostname?: string
    os?: string
    arch?: string
    cpu_model?: string
    cpu_cores?: number
    memory_total_bytes?: number
    memory_available_bytes?: number
    workdir?: string
  } | null
}

/** One interjection waiting in the agent's queue. */
export interface SteerEntry {
  id: string
  text: string
  createdAt?: number
}

export interface SteerReply {
  queued: number
  pending?: SteerEntry[]
  id?: string
  removed?: boolean
  /** True when the instruction was withdrawn; false when the drain had already applied it. */
  applied?: boolean
  reason?: string
}

export interface TaskRow {
  task_id: string
  caller_id?: string
  prompt?: string
  args?: string
  agent_id?: string
  state: string
  started_at?: string
  ended_at?: string
  result?: string
  error?: string
  reasoning?: string
  session_id?: string
  kind?: string
  parent_id?: string
  /** The agent's own completeness estimate (0-100) and current action. */
  progress?: number
  phase?: string
  note?: string
  /** JSON: {title, markdown, steps, demo_html} submitted by the plan tool. */
  plan?: string
  /** JSON: {intents, completionRate, approach} — the agent's intent ledger. */
  intent?: string
  /** JSON: the last gate verdict (pass/reject) as returned to the agent. */
  review?: string
  attachments?: Array<{ name: string; url: string; mime?: string; size?: number }>
}

function createStore() {
  const s = reactive({
    agents: [] as AgentInfo[],
    tasks: [] as TaskRow[],
    sessions: [] as TaskRow[],
    /** One-line notices pushed by the agent's session tool, carried on the task stream. */
    toasts: [] as Array<{ id: string; text: string; level: string }>,
    onlineCount: 0,
    loading: false,
    error: '',
    resetToken: 0,
  })

  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight: Promise<void> | null = null
  let queuedRefresh: Promise<void> | null = null
  let taskCursor = ''
  const taskCache = new Map<string, TaskRow>()
  let taskEvents: EventSource | null = null
  let streaming = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectDelay = 1000
  const turnsLoaded = new Set<string>()
  const turnsMore = reactive<Record<string, string>>({})
  const turnsPending = reactive<Record<string, boolean>>({})

  function pushToastFromRow(row: TaskRow): void {
    let text = row.prompt || ''
    let level = 'info'
    try {
      const payload = row.result ? JSON.parse(row.result) : null
      if (payload?.text) text = String(payload.text)
      if (payload?.level) level = String(payload.level)
    } catch { /* the prompt line is the fallback */ }
    if (!text) return
    s.toasts.push({ id: row.task_id, text, level })
    if (s.toasts.length > 20) s.toasts.splice(0, s.toasts.length - 20)
  }

  function dismissToast(id: string): void {
    const index = s.toasts.findIndex((toast) => toast.id === id)
    if (index >= 0) s.toasts.splice(index, 1)
  }

  /** Whether a session carries at least one real agent turn (a sent message). */
  function sessionHasTurns(id: string): boolean {
    for (const row of taskCache.values()) {
      if (row.session_id === id && row.kind === 'agent') return true
    }
    return false
  }

  /** Notification rows are UI moments, not task history — they become toasts and never enter the cache. */
  function splitNotifications(rows: TaskRow[]): TaskRow[] {
    const kept: TaskRow[] = []
    for (const row of rows || []) {
      if (row.kind === 'notification') pushToastFromRow(row)
      else kept.push(row)
    }
    return kept
  }

  /**
   * Pull every task from scratch.
   *
   * The incremental cursor is what keeps the stream cheap, but a cursor only
   * carries what changed since it was issued. A conversation created after the
   * cursor was set is invisible to it until the stream happens to mention it, so
   * a send into a new conversation showed nothing: the transcript stayed empty
   * and the session had no row. Clearing the cursor forces a full page.
   */
  async function reloadTasks(): Promise<void> {
    taskCursor = ''
    try {
      const response = await fetch('/api/tasks?incremental=1&cursor=', { signal: AbortSignal.timeout(8000) })
      if (!response.ok) return
      applyTasks(await response.json())
    } catch {
      // A failed reload leaves the last known state; the stream will catch up.
    }
  }

  function recompute() {
    const rows = [...taskCache.values()].sort((a, b) => (b.started_at || '').localeCompare(a.started_at || '') || a.task_id.localeCompare(b.task_id))
    s.tasks = rows.filter((task) => task.kind !== 'agent_session')
    s.sessions = rows.filter((task) => task.kind === 'agent_session')
  }

  function mergeTasks(rows: TaskRow[]) {
    for (const row of splitNotifications(rows)) taskCache.set(row.task_id, row)
    recompute()
  }

  function applyTasks(tdata: any) {
    if (tdata.reset) {
      taskCache.clear()
      turnsLoaded.clear()
      for (const key of Object.keys(turnsMore)) delete turnsMore[key]
      s.resetToken++
    }
    for (const id of tdata.removed || []) taskCache.delete(id)
    for (const row of splitNotifications(tdata.tasks || [])) taskCache.set(row.task_id, row)
    taskCursor = tdata.cursor || ''
    recompute()
  }

  function streamTasks() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    taskEvents?.close()
    streaming = false
    taskEvents = new EventSource(`/api/tasks/events?cursor=${encodeURIComponent(taskCursor)}`)
    taskEvents.onopen = () => { streaming = true; reconnectDelay = 1000 }
    const scheduleReconnect = () => {
      streaming = false
      taskEvents?.close()
      taskEvents = null
      if (reconnectTimer) return
      reconnectTimer = setTimeout(() => { reconnectTimer = null; streamTasks() }, reconnectDelay)
      reconnectDelay = Math.min(reconnectDelay * 2, 30000)
    }
    taskEvents.onerror = scheduleReconnect
    taskEvents.addEventListener('tasks', (event) => { try { applyTasks(JSON.parse((event as MessageEvent).data)) } catch { } })
  }

  function fetchAgents(): Promise<void> {
    if (inFlight) {
      if (!queuedRefresh) queuedRefresh = inFlight.then(() => { queuedRefresh = null; return fetchAgents() })
      return queuedRefresh
    }
    inFlight = refresh().finally(() => { inFlight = null })
    return inFlight
  }

  async function refresh() {
    s.loading = true
    s.error = ''
    try {
      const res = await fetch('/api/agents', { signal: AbortSignal.timeout(8000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      s.agents = data.agents || []
      s.onlineCount = data.online_count ?? s.agents.length
    } catch (e: any) {
      s.error = e.message || 'failed'
    }
    if (!streaming) {
      try {
        const tres = await fetch(`/api/tasks?incremental=1&cursor=${encodeURIComponent(taskCursor)}`, { signal: AbortSignal.timeout(8000) })
        if (!tres.ok) throw new Error(i18n.global.t('agent.store.tasksHttp', { status: tres.status }))
        const tdata = await tres.json()
        applyTasks(tdata)
      } catch (e: any) { s.error = e.message || i18n.global.t('agent.store.refreshTasksFailed') }
    }
    s.loading = false
  }

  function connect() {
    void fetchAgents().then(() => { if (timer) streamTasks() })
    if (timer) clearInterval(timer)
    timer = setInterval(() => { if (!document.hidden && !inFlight) void fetchAgents() }, 2000)
  }

  function disconnect() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    taskEvents?.close()
    taskEvents = null
    streaming = false
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  function isHealthy(a: AgentInfo) {
    return !a.missing_dependencies?.length && (a.status === 'PLUGIN_STATUS_HEALTHY' || a.status === 'HEALTHY')
  }

  async function createSession(title: string): Promise<string> {
    const response = await fetch('/api/agent/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) })
    if (!response.ok) throw new Error(await response.text())
    const body = await response.json()
    await fetchAgents()
    return body.session_id
  }
  async function manageSession(session_id: string, action: 'archive' | 'restore' | 'delete' | 'rename', title?: string) {
    const response = await fetch('/api/agent/sessions', { method: action === 'delete' ? 'DELETE' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id, action, title }) })
    if (!response.ok) throw new Error(await response.text())
    await fetchAgents()
  }
  async function fetchSessionTurns(session_id: string, before = ''): Promise<{ more: boolean; next: string }> {
    const url = `/api/agent/sessions/${encodeURIComponent(session_id)}/turns?limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json()
    mergeTasks(data.tasks || [])
    return { more: !!data.more, next: data.next || '' }
  }

  /**
   * Load a session's turns, once.
   *
   * `reload` exists because "once" is wrong after a send: the cache was keeping
   * the pre-send page forever, so a conversation that gained its first turn still
   * rendered empty until a reload. The cache is right for navigation and wrong
   * for a mutation, and the caller knows which it is.
   */
  async function ensureSessionTurns(session_id: string, reload = false): Promise<void> {
    if (!session_id) return
    if (!reload && turnsLoaded.has(session_id)) return
    turnsLoaded.add(session_id)
    turnsPending[session_id] = true
    try {
      const page = await fetchSessionTurns(session_id)
      turnsMore[session_id] = page.more ? page.next : ''
    } catch {
      turnsLoaded.delete(session_id)
    } finally {
      turnsPending[session_id] = false
    }
  }

  async function olderSessionTurns(session_id: string): Promise<void> {
    const before = turnsMore[session_id]
    if (!session_id || !before) return
    try {
      const page = await fetchSessionTurns(session_id, before)
      turnsMore[session_id] = page.more ? page.next : ''
    } catch { }
  }

  function hasOlderTurns(session_id?: string): boolean {
    return !!(session_id && turnsMore[session_id])
  }

  async function sendTask(session_id: string, prompt: string, agent_type: string, options: Record<string, string> = {}) {
    const response = await fetch('/api/agent/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id, prompt, agent_type, ...options }) })
    const body = await response.text()
    await fetchAgents()
    if (!response.ok) {
      let message = body
      try { message = JSON.parse(body).message || body } catch { }
      throw new Error(message)
    }
  }
  /**
   * Say something to a task that is already running.
   *
   * The agent applies it at its next tool boundary, so this resolves as soon as
   * the text is queued. A 409 means the task finished in the meantime, which is
   * a fact the caller should show rather than hide.
   */
  /** One instruction waiting at the agent's next tool boundary. */
  async function steerTask(task_id: string, text: string, session_id = ''): Promise<SteerReply> {
    const response = await fetch(`/api/tasks/${encodeURIComponent(task_id)}/steer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id, text, session_id }),
    })
    const body = await response.text()
    if (!response.ok) {
      let message = body
      try { message = JSON.parse(body).message || body } catch { }
      throw new Error(message)
    }
    return steerReply(body)
  }

  /**
   * What the agent still has queued for a task.
   *
   * The list comes from the executor, not from a local copy of what this tab
   * sent: the queue is the agent's, and another window or the task itself may
   * have changed it since.
   */
  async function steerQueue(task_id: string): Promise<SteerReply> {
    const response = await fetch(`/api/tasks/${encodeURIComponent(task_id)}/steer`, { signal: AbortSignal.timeout(8000) })
    const body = await response.text()
    if (!response.ok) {
      let message = body
      try { message = JSON.parse(body).message || body } catch { }
      throw new Error(message)
    }
    return steerReply(body)
  }

  /** Take back one queued instruction, before the drain delivers it. */
  async function unsteerTask(task_id: string, id: string): Promise<SteerReply> {
    const response = await fetch(`/api/tasks/${encodeURIComponent(task_id)}/steer`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    const body = await response.text()
    if (!response.ok) {
      let message = body
      try { message = JSON.parse(body).message || body } catch { }
      throw new Error(message)
    }
    return steerReply(body)
  }

  /**
   * One pull that does not depend on the event stream being healthy.
   *
   * Kept incremental (no reset) so stopping does not clear the transcript
   * cache or move the reader's scroll position.
   */
  async function pullTasks(): Promise<void> {
    try {
      const response = await fetch(`/api/tasks?incremental=1&cursor=${encodeURIComponent(taskCursor)}`, { signal: AbortSignal.timeout(8000) })
      if (response.ok) applyTasks(await response.json())
    } catch {
      // The next poll or the stream will catch up.
    }
  }

  /**
   * Stop a task and show it stopped on the same tick as the click.
   *
   * The stream is normally the source of task state, but a click is a promise
   * to the person who clicked: waiting for a round trip and a later stream tick
   * makes the button look dead. Mark the row cancelled locally first, then ask
   * the server, then read the real state back. A failed request rolls back by
   * reading rather than by guessing what the server still thinks.
   */
  async function cancelTask(task_id: string) {
    const row = taskCache.get(task_id)
    if (row) {
      taskCache.set(task_id, { ...row, state: 'cancelled' })
      recompute()
    }
    try {
      const response = await fetch('/api/tasks/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ task_id }) })
      if (!response.ok) throw new Error(await response.text())
      const body = await response.json()
      if (!body.success) throw new Error(body.message)
    } catch (error) {
      await pullTasks()
      throw error
    }
    await pullTasks()
    await fetchAgents()
  }

  /**
   * Write a human's version of the intent ledger back onto a turn.
   *
   * The agent owns this list while it runs; a person gets to correct it because
   * a wrong row would otherwise be counted against the turn forever. The reply
   * is the ledger as the server now holds it, so the panel renders that rather
   * than what this tab typed.
   */
  async function saveIntents(
    task_id: string,
    intents: Array<Record<string, unknown>>,
    approach: string,
    session_id = '',
  ): Promise<{ intents?: TaskRow['intent']; completionRate?: number }> {
    const response = await fetch(`/api/tasks/${encodeURIComponent(task_id)}/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id, session_id, intents, approach }),
    })
    const body = await response.text()
    if (!response.ok) {
      let message = body
      try { message = JSON.parse(body).message || body } catch { }
      throw new Error(message)
    }
    await pullTasks()
    return body ? JSON.parse(body) : {}
  }

  return Object.assign(s, {
    fetchAgents,
    connect,
    disconnect,
    isHealthy,
    createSession,
    manageSession,
    sendTask,
    cancelTask,
    steerTask,
    steerQueue,
    unsteerTask,
    saveIntents,
    ensureSessionTurns,
    reloadTasks,
    olderSessionTurns,
    hasOlderTurns,
    turnsPending,
    dismissToast,
    sessionHasTurns,
  })
}

const store = createStore()

export function useAgentsStore() {
  return store
}
