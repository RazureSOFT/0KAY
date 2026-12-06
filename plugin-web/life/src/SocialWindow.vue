<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { i18n } from '@0kay/host'
import { FLASH_MS } from './kit'

const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named ?? {})

interface Msg { id: string; conversation: string; kind: string; peer_id: string; peer_name: string; direction: string; text: string; media: string[]; at: string }
interface Conv { conversation: string; kind: string; peer_id: string; name: string; adapter_id: string; last_text: string; last_direction: string; last_at: string }

const conversations = ref<Conv[]>([])
const active = ref('')
const messages = ref<Msg[]>([])
const draft = ref('')
const sending = ref(false)
const scroller = ref<HTMLElement | null>(null)

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
function fitPanel(p: { x: number; y: number; w: number; h: number }) {
  const vw = window.innerWidth || 1280
  const vh = window.innerHeight || 800
  const w = clamp(p.w, 280, Math.max(280, vw - 16))
  const h = clamp(p.h, 220, Math.max(220, vh - 16))
  return { w, h, x: clamp(p.x, 0, Math.max(0, vw - 90)), y: clamp(p.y, 0, Math.max(0, vh - 40)) }
}
function loadFloat(key: string, dp: { x: number; y: number }, ds: { w: number; h: number }) {
  try { const p = JSON.parse(localStorage.getItem(key) || 'null'); if (p && typeof p.x === 'number') return fitPanel({ ...ds, ...p }) } catch { }
  const vw = window.innerWidth || 1280
  const vh = window.innerHeight || 800
  return { x: Math.max(16, vw - ds.w - dp.x), y: dp.y, w: Math.min(ds.w, vw - 16), h: Math.min(ds.h, vh - 16) }
}
function useFloating(key: string, dp: { x: number; y: number }, ds: { w: number; h: number }) {
  const s = ref(loadFloat(key, dp, ds))
  const style = computed(() => ({ translate: `${s.value.x}px ${s.value.y}px`, width: `${s.value.w}px`, height: `${s.value.h}px` }))
  const save = () => { try { localStorage.setItem(key, JSON.stringify(s.value)) } catch { } }
  function startDrag(e: PointerEvent) {
    ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
    const sx = e.clientX, sy = e.clientY, ox = s.value.x, oy = s.value.y
    const move = (ev: PointerEvent) => { s.value = { ...s.value, x: Math.max(0, Math.min(window.innerWidth - 90, ox + ev.clientX - sx)), y: Math.max(0, Math.min(window.innerHeight - 40, oy + ev.clientY - sy)) } }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); save() }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  function startResize(e: PointerEvent) {
    e.stopPropagation()
    const sx = e.clientX, sy = e.clientY, ow = s.value.w, oh = s.value.h
    const move = (ev: PointerEvent) => { s.value = { ...s.value, w: Math.min(Math.max(280, ow + ev.clientX - sx), Math.max(280, window.innerWidth - 16)), h: Math.min(Math.max(220, oh + ev.clientY - sy), Math.max(220, window.innerHeight - 16)) } }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); save() }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  onMounted(() => { const refit = () => { s.value = fitPanel(s.value); save() }; window.addEventListener('resize', refit); onUnmounted(() => window.removeEventListener('resize', refit)) })
  return { s, style, startDrag, startResize }
}

const listOpen = ref(false)
const chatOpen = ref(false)
const { style: listStyle, startDrag: dragList, startResize: resizeList } =
  useFloating('0kay.life.social.list', { x: 12, y: 64 }, { w: 340, h: 460 })
const { style: chatStyle, startDrag: dragChat, startResize: resizeChat } =
  useFloating('0kay.life.social.chat', { x: 344, y: 64 }, { w: 380, h: 520 })

const onChatPage = ref(location.pathname === '/')
function syncRoute() { onChatPage.value = location.pathname === '/' }
// Module-level single install: the component remounts on every chat-page
// visit, and re-wrapping history each time stacked another wrapper around the
// native methods forever.
let historyHooked = false
function hookHistory() {
  if (historyHooked) return
  historyHooked = true
  const push = history.pushState, replace = history.replaceState
  history.pushState = function (...a: any[]) { const r = push.apply(history, a as any); window.dispatchEvent(new Event('0kay:location')); return r }
  history.replaceState = function (...a: any[]) { const r = replace.apply(history, a as any); window.dispatchEvent(new Event('0kay:location')); return r }
}
hookHistory()

const popup = ref(false)
const collapsed = ref(false)
const count = ref(0)
const popupConv = ref('')
const seen: Record<string, string> = {}
let primed = false
let timer: ReturnType<typeof setInterval> | undefined

async function api(action: string, payload: Record<string, unknown> = {}) {
  const r = await fetch('/api/life/companion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, payload }) })
  if (!r.ok) throw new Error(await r.text())
  return r.json()
}

async function poll() {
  try {
    const res = await api('chat_conversations', { limit: 100 })
    const list: Conv[] = res.conversations || []
    conversations.value = list
    let newest = ''
    for (const c of list) {
      const prev = seen[c.conversation]
      if (primed && c.last_direction === 'out' && prev !== undefined && c.last_at !== prev) { if (!newest || c.last_at > newest) { newest = c.last_at; popupConv.value = c.conversation } }
    }
    if (primed && newest) { popup.value = true; collapsed.value = false; count.value += 1 }
    for (const c of list) seen[c.conversation] = c.last_at
    primed = true
  } catch { }
}

async function loadMessages() {
  if (!active.value) { messages.value = []; return }
  try {
    const res = await api('chat_messages', { conversation: active.value, limit: 200 })
    const next: Msg[] = res.messages || []
    const grew = next.length !== messages.value.length
    const fresh = messages.value.length === 0
    const follow = fresh || nearBottom()
    messages.value = next
    if (grew && follow) scrollEnd()
  } catch { }
}
function nearBottom(): boolean {
  const el = scroller.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < 80
}
function scrollEnd() { nextTick(() => { const el = scroller.value; if (el) el.scrollTop = el.scrollHeight }) }

function title(c: Conv | undefined): string { return c ? (c.name || (c.kind === 'group' ? t('life.chat.groupPrefix', { id: c.peer_id }) : c.peer_id)) : '' }
function avatarUrl(c: Conv | undefined): string {
  if (!c || !c.peer_id || c.conversation.startsWith('bili')) return ''
  return c.kind === 'group' ? `https://p.qlogo.cn/gh/${c.peer_id}/${c.peer_id}/100` : `https://q1.qlogo.cn/g?b=qq&nk=${c.peer_id}&s=100`
}
function timeOf(iso: string): string { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }
function mediaLabel(kind: string): string { const m: Record<string, string> = { image: t('life.chat.image'), record: t('life.chat.voice'), video: t('life.chat.video'), face: t('life.chat.face') }; return m[kind] || t('life.chat.media') }
const activeConv = computed(() => conversations.value.find((c) => c.conversation === active.value) || null)

function pick(conv: string) { active.value = conv; messages.value = []; sendError.value = ''; void loadMessages(); chatOpen.value = true }
const sendError = ref('')
async function send() {
  const text = draft.value.trim()
  if (!text || sending.value || !active.value) return
  sending.value = true
  try {
    const adapter = activeConv.value?.adapter_id || ''
    const res = await api('chat_send', { conversation: active.value, text, adapter_id: adapter })
    if (res && res.ok === false) throw new Error(res.error || t('life.chat.sendFailed'))
    draft.value = ''; sendError.value = ''; await loadMessages()
  } catch (e: any) {
    const message = String(e?.message || '').trim() || t('life.chat.sendFailed')
    sendError.value = message
    setTimeout(() => { if (sendError.value === message) sendError.value = '' }, FLASH_MS)
 } finally { sending.value = false }
}
function openPopup() { popup.value = false; count.value = 0; pick(popupConv.value) }

const dialogEl = ref<HTMLElement | null>(null)
const dialogOpen = computed(() => popup.value && !collapsed.value)
watch(dialogOpen, (open) => {
  if (!open) return
  nextTick(() => dialogEl.value?.focus())
})

onMounted(() => {
  void poll()
  timer = setInterval(() => { void poll(); if (chatOpen.value) void loadMessages() }, 2500)
  window.addEventListener('0kay:location', syncRoute)
  window.addEventListener('popstate', syncRoute)
  syncRoute()
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
  window.removeEventListener('0kay:location', syncRoute)
  window.removeEventListener('popstate', syncRoute)
})
</script>

<template>
    <aside v-if="onChatPage" class="dock" :aria-label="t('life.chat.dockAria')">
    <button type="button" class="dock-btn" :class="{ active: listOpen }" :title="t('life.chat.tab')" @click="listOpen = !listOpen">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
    </button>
    <button type="button" class="dock-btn" :class="{ active: chatOpen }" :title="t('life.chat.title')" @click="chatOpen = !chatOpen">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 5h16v11H8l-4 3V5z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
    </button>
  </aside>

    <Transition name="lsw-fade">
    <section v-if="listOpen" class="panel" :style="listStyle" :aria-label="t('life.chat.listAria')">
      <div class="toolbar" @pointerdown="dragList">
        <span class="grab" aria-hidden="true">⠿</span>
        <strong>{{ t('life.chat.tab') }}</strong>
        <span class="count">{{ conversations.length }}</span>
        <button type="button" :title="t('life.chat.collapse')" @click="listOpen = false">✕</button>
      </div>
      <div class="list-body">
        <p v-if="!conversations.length" class="muted pad">{{ t('life.chat.noConversations') }}</p>
        <button v-for="c in conversations" :key="c.conversation" class="row" :class="{ selected: c.conversation === active }" @click="pick(c.conversation)">
          <span class="avatar" :class="c.kind">
            <img v-if="avatarUrl(c)" :src="avatarUrl(c)" :alt="title(c)" loading="lazy" @error="($event.target as HTMLImageElement).style.display='none'" />
            <span class="fb">{{ c.kind === 'group' ? t('life.chat.groupInitial') : (title(c).slice(0, 1) || '?') }}</span>
          </span>
          <span class="row-main">
            <span class="row-top"><strong>{{ title(c) }}</strong><small>{{ timeOf(c.last_at) }}</small></span>
            <span class="row-sub"><span v-if="c.last_direction === 'out'" class="me">{{ t('life.chat.me') }}:</span> {{ c.last_text || t('life.chat.mediaOnly') }}</span>
          </span>
        </button>
      </div>
      <div class="resize" @pointerdown="resizeList" />
    </section>
  </Transition>

    <Transition name="lsw-fade">
    <section v-if="chatOpen" class="panel" :style="chatStyle" :aria-label="t('life.chat.chatAria')">
    <div class="toolbar" @pointerdown="dragChat">
      <span class="grab" aria-hidden="true">⠿</span>
      <span class="avatar sm" :class="activeConv?.kind">
        <img v-if="avatarUrl(activeConv)" :src="avatarUrl(activeConv)" :alt="title(activeConv)" @error="($event.target as HTMLImageElement).style.display='none'" />
        <span class="fb">{{ activeConv ? (activeConv.kind === 'group' ? t('life.chat.groupInitial') : title(activeConv).slice(0, 1)) : '?' }}</span>
      </span>
      <strong>{{ title(activeConv) || t('life.chat.pickConversation') }}</strong>
      <button type="button" :title="t('life.chat.collapse')" @click="chatOpen = false">✕</button>
    </div>
    <div ref="scroller" class="thread">
      <p v-if="!active" class="muted pad">{{ t('life.chat.pickConversation') }}</p>
      <p v-else-if="!messages.length" class="muted pad">{{ t('life.chat.noMessages') }}</p>
      <div v-for="m in messages" :key="m.id" class="msg" :class="m.direction">
        <div class="bubble">
          <span v-if="m.direction === 'in' && m.peer_name" class="sender">{{ m.peer_name }}</span>
          <span v-if="m.text" class="text">{{ m.text }}</span>
          <span v-for="md in m.media" :key="md" class="chip">{{ mediaLabel(md) }}</span>
          <span class="time">{{ timeOf(m.at) }}</span>
        </div>
      </div>
    </div>
    <footer v-if="active" class="composer">
      <p v-if="sendError" class="send-error" role="alert">{{ sendError }}</p>
      <textarea v-model="draft" rows="1" :placeholder="t('life.chat.placeholder')" @keydown.enter.exact.prevent="send" />
      <button :disabled="sending || !draft.trim()" @click="send">{{ sending ? t('life.chat.sending') : t('life.chat.send') }}</button>
    </footer>
    <div class="resize" @pointerdown="resizeChat" />
    </section>
  </Transition>

    <Transition name="lsw-fade">
    <div v-if="popup && !collapsed" class="lsw-scrim" @click.self="collapsed = true" @keydown.esc="collapsed = true">
      <section ref="dialogEl" class="lsw-dialog" role="dialog" aria-modal="true" tabindex="-1" :aria-label="t('life.chat.replied')">
        <header>
          <div><span class="lsw-eyebrow">L.I.F.E · SOCIAL</span><h2>{{ t('life.chat.replied') }}</h2></div>
          <button @click="collapsed = true">{{ t('life.chat.later') }}</button>
        </header>
        <p class="lsw-meta">{{ title(conversations.find((c) => c.conversation === popupConv)) }}</p>
        <p class="lsw-body">{{ conversations.find((c) => c.conversation === popupConv)?.last_text || t('life.chat.mediaOnly') }}</p>
        <footer><button class="lsw-primary" @click="openPopup">{{ t('life.chat.open') }}</button></footer>
      </section>
    </div>
  </Transition>
  <Transition name="lsw-fab">
    <button v-if="popup && collapsed" class="lsw-fab" @click="collapsed = false">
      {{ t('life.chat.replied') }}<span v-if="count > 1" class="lsw-badge">{{ count }}</span>
    </button>
  </Transition>
</template>

<style scoped>
.muted { color: var(--md-on-surface-variant); font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking); }
.pad { padding: 14px; }

.dock { position: fixed; right: 16px; top: 76px; z-index: var(--z-panel, 3000); display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 10px 8px; border-radius:var(--md-shape-xl); background: var(--md-surface-container-low); box-shadow: var(--shadow-1); }
.dock-btn { position: relative; width: 42px; height: 42px; display: grid; place-items: center; border: 0; border-radius:var(--md-shape-large); background: transparent; color: var(--md-on-surface-variant); cursor: pointer; transition:background-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),transform var(--spring-spatial); }
.dock-btn:hover { background: var(--md-secondary-container); color: var(--md-on-surface); transform: translateY(-1px); }
.dock-btn:active { transform: scale(.94); }
.dock-btn.active { background: color-mix(in srgb, var(--md-primary) 18%, transparent); color: var(--md-primary); }
.dock-btn:focus-visible { outline: 2px solid var(--md-primary); outline-offset: 2px; }

.panel { position: fixed; left: 0; top: 0; z-index: var(--z-panel, 3000); display: flex; flex-direction: column; border: 1px solid var(--md-outline-variant); border-radius:var(--md-shape-large); overflow: hidden; background: var(--md-surface-container-low); box-shadow: var(--shadow-4); color: var(--md-on-surface); }
.toolbar { display: flex; align-items: center; gap: 6px; padding: 7px 9px; background: var(--md-surface-container-high); color: var(--md-on-surface); cursor: grab; touch-action: none; user-select: none; flex: 0 0 auto; }
.toolbar:active { cursor: grabbing; }
.toolbar .grab { font:var(--md-type-body-medium-font); line-height: 1; color: var(--md-on-surface-variant); padding: 0 2px; cursor: grab;letter-spacing:var(--md-type-body-medium-tracking); }
.toolbar strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font:var(--md-type-body-small-emphasized-font); font-weight: var(--md-type-weight-medium);letter-spacing:var(--md-type-body-small-emphasized-tracking); }
.toolbar .count { flex: none; min-width: 20px; height: 20px; padding: 0 6px; display: inline-flex; align-items: center; justify-content: center; border-radius:var(--md-shape-full); background: var(--md-surface-container-highest); color: var(--md-on-surface-variant); font:var(--md-type-label-small-emphasized-font); font-weight: var(--md-type-weight-bold);letter-spacing:var(--md-type-label-small-emphasized-tracking); }
.toolbar button { width: 28px; height: 28px; padding: 0; display: inline-grid; place-items: center; border: 0; border-radius:var(--md-shape-small); font:var(--md-type-label-medium-font); line-height: 1; color: var(--md-on-surface-variant); background: transparent; cursor: pointer; flex-shrink: 0;letter-spacing:var(--md-type-label-medium-tracking); }

#app .toolbar button { min-height: 0; }
.toolbar button:hover { background: var(--md-surface-container-highest); }

.list-body { flex: 1; min-height: 0; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 2px; }
.row { display: flex; gap: 10px; align-items: center; width: 100%; text-align: left; border: 0; background: transparent; color: inherit; font: inherit; padding: 8px 9px; border-radius:var(--md-shape-medium); cursor: pointer; }
.row:hover { background: var(--md-surface-container-high); }
.row.selected { background: var(--md-primary-container); color: var(--md-on-primary-container); }
.row-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.row-top { display: flex; justify-content: space-between; gap: 8px; }
.row-top strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--md-type-weight-bold); }
.row-top small { font:var(--md-type-label-small-font); opacity: .6; flex: 0 0 auto;letter-spacing:var(--md-type-label-small-tracking); }
.row-sub { font:var(--md-type-body-small-font); opacity: .75; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;letter-spacing:var(--md-type-body-small-tracking); }
.me { color: var(--md-primary); font-weight: var(--md-type-weight-bold); }
.row.selected .me { color: inherit; opacity: .85; }

.avatar { position: relative; width: 38px; height: 38px; flex: 0 0 38px; border-radius:var(--md-shape-full); overflow: hidden; background: var(--md-primary); color: var(--md-on-primary, #fff); display: flex; align-items: center; justify-content: center; font-weight: var(--md-type-weight-bold); }
.avatar.group { border-radius:var(--md-shape-medium); }
.avatar.sm { width: 26px; height: 26px; flex-basis: 26px; }
.avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.fb { font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking); }

.thread { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; min-height: 0; }

.msg { display: flex; opacity: 1; transform: none; transition: opacity var(--duration-medium) var(--ease-emphasized-decel), transform var(--duration-medium) var(--ease-emphasized-decel); }
@starting-style { .msg { opacity: 0; transform: translateY(4px); } }
.msg.out { justify-content: flex-end; }
.bubble { max-width: 82%; background: var(--md-surface-container-low); border-radius:var(--md-shape-small) var(--md-shape-xl) var(--md-shape-xl) var(--md-shape-xl); padding: 8px 12px; display: flex; flex-direction: column; gap: 3px; box-shadow: var(--shadow-1); }
.msg.out .bubble { background: var(--md-primary-container); color: var(--md-on-primary-container); border-radius:var(--md-shape-xl) var(--md-shape-xl) var(--md-shape-small) var(--md-shape-xl); }
.sender { font:var(--md-type-label-small-emphasized-font); font-weight: var(--md-type-weight-bold); opacity: .75;letter-spacing:var(--md-type-label-small-emphasized-tracking); }
.text { white-space: pre-wrap; word-break: break-word; font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking); }
.chip { align-self: flex-start; font:var(--md-type-label-medium-font); padding: 1px 8px; border-radius:var(--md-shape-full); background: color-mix(in srgb, currentColor 16%, transparent);letter-spacing:var(--md-type-label-medium-tracking); }
.time { align-self: flex-end; font:var(--md-type-label-small-font); opacity: .6;letter-spacing:var(--md-type-label-small-tracking); }
.composer { display: flex; gap: 8px; padding: 8px 10px; border-top: 1px solid var(--md-outline-variant); align-items: flex-end; flex: 0 0 auto; flex-wrap: wrap; }
.send-error { flex: 1 0 100%; margin: 0; padding: 6px 10px; border-radius:var(--md-shape-small); background: var(--md-error-container); color: var(--md-on-error-container); font:var(--md-type-body-small-font); overflow-wrap: anywhere;letter-spacing:var(--md-type-body-small-tracking); }
.composer textarea { flex: 1; resize: none; min-height:48px; max-height: 110px; padding: 9px 12px; border-radius:var(--md-shape-medium); border: 1px solid var(--md-outline-variant); background: var(--md-surface-container-high); color: var(--md-on-surface); font: inherit; outline: none; }
.composer textarea:focus { border-color: var(--md-primary); }
.composer button { height: 38px; padding: 0 16px; border: 0; border-radius:var(--md-shape-medium); background: var(--md-primary); color: var(--md-on-primary, #fff); font-weight: var(--md-type-weight-bold); cursor: pointer; }
.composer button:disabled { opacity: .5; cursor: not-allowed; }
.resize { position: absolute; right: 1px; bottom: 1px; width: 16px; height: 16px; cursor: nwse-resize; touch-action: none; opacity: .5; background: repeating-linear-gradient(135deg, transparent 0 3px, var(--md-on-surface-variant) 3px 4px); }
.resize:hover { opacity: .85; }

.lsw-scrim { position: fixed; inset: 0; z-index: var(--z-modal, 4000); background: var(--md-scrim, color-mix(in srgb, #18132d 42%, transparent)); backdrop-filter: blur(6px); display: grid; place-items: center; padding: 20px; }
.lsw-dialog { width: min(560px, 100%); max-height: 85vh; overflow: auto; border-radius:var(--md-shape-xl); background: var(--md-surface); color: var(--md-on-surface); padding: 28px; box-shadow: 0 24px 70px #18132d33; outline: none; }
.lsw-dialog header { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
.lsw-eyebrow { font:var(--md-type-body-small-font); letter-spacing: 2px; color: var(--md-primary); font-weight: var(--md-type-weight-bold); }
.lsw-dialog h2 { font:var(--md-type-title-large-font); margin: 8px 0;letter-spacing:var(--md-type-title-large-tracking); }
.lsw-meta { font:var(--md-type-body-small-font); color: var(--md-on-surface-variant); overflow-wrap: anywhere; margin: 0;letter-spacing:var(--md-type-body-small-tracking); }
.lsw-body { margin: 16px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.lsw-dialog button { border: 0; border-radius:var(--md-shape-full); padding: 12px 20px; font: inherit; cursor: pointer; background: var(--md-secondary-container); color: var(--md-on-secondary-container); }
.lsw-dialog .lsw-primary { background: var(--md-primary); color: var(--md-on-primary, #fff); }
.lsw-dialog footer { display: flex; justify-content: flex-end; gap: 12px; margin-top: 20px; }
.lsw-fab { position: fixed; right: 24px; bottom: 24px; z-index: var(--z-toast, 6000); display: inline-flex; align-items: center; gap: 8px; border: 0; border-radius:var(--md-shape-full); padding: 12px 20px; background: var(--md-primary); color: var(--md-on-primary, #fff); font: inherit; font-weight: var(--md-type-weight-bold); cursor: pointer; box-shadow: var(--shadow-3); }
.lsw-badge { background: var(--md-error); color: var(--md-on-error, #fff); border-radius:var(--md-shape-full); padding: 0 8px; font:var(--md-type-body-small-font);letter-spacing:var(--md-type-body-small-tracking); }

.lsw-fade-enter-active { transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),transform var(--spring-spatial); }
.lsw-fade-leave-active { transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),transform var(--spring-spatial); }
.lsw-fade-enter-from, .lsw-fade-leave-to { opacity: 0; transform: translateY(-6px) scale(.99); }
.lsw-fab-enter-active { transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),transform var(--spring-spatial); }
.lsw-fab-leave-active { transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),transform var(--spring-spatial); }
.lsw-fab-enter-from, .lsw-fab-leave-to { opacity: 0; transform: translateY(12px) scale(.9); }
@media (prefers-reduced-motion: reduce) { .lsw-fade-enter-active, .lsw-fade-leave-active, .lsw-fab-enter-active, .lsw-fab-leave-active { transition-duration: 1ms; } .msg { transition: none; } }
/* md3-state-layer */
/* Same semantics as the host .md-state-layer (webui/src/styles/theme.css):
   an overlay at --md-state-hover/-focus/-pressed eased with the flat spring pair.
   ::after, not ::before: these elements already use ::before for decoration. */
.dock-btn, .composer textarea, .row, .composer button, .lsw-dialog button, .lsw-fab{position:relative;isolation:isolate}
.dock-btn::after, .composer textarea::after, .row::after, .composer button::after, .lsw-dialog button::after, .lsw-fab::after{content:'';position:absolute;inset:0;border-radius:inherit;background:currentColor;opacity:0;pointer-events:none;transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat)}
.dock-btn:hover::after, .composer textarea:hover::after, .row:hover::after, .composer button:hover::after, .lsw-dialog button:hover::after, .lsw-fab:hover::after{opacity:var(--md-state-hover)}
.dock-btn:focus-visible::after, .composer textarea:focus-visible::after, .row:focus-visible::after, .composer button:focus-visible::after, .lsw-dialog button:focus-visible::after, .lsw-fab:focus-visible::after{opacity:var(--md-state-focus)}
.dock-btn:focus-visible:hover::after, .composer textarea:focus-visible:hover::after, .row:focus-visible:hover::after, .composer button:focus-visible:hover::after, .lsw-dialog button:focus-visible:hover::after, .lsw-fab:focus-visible:hover::after{opacity:calc(var(--md-state-focus) + var(--md-state-hover) * 0.5)}
.dock-btn:active:not(:disabled)::after, .composer textarea:active:not(:disabled)::after, .row:active:not(:disabled)::after, .composer button:active:not(:disabled)::after, .lsw-dialog button:active:not(:disabled)::after, .lsw-fab:active:not(:disabled)::after{opacity:max(var(--md-state-pressed), calc(var(--md-state-focus) * 0.5 + var(--md-state-pressed)))}
@media (prefers-reduced-motion: reduce){.dock-btn::after, .composer textarea::after, .row::after, .composer button::after, .lsw-dialog button::after, .lsw-fab::after{transition:none}}
/* `.toolbar button` (28px) stays compact on purpose: it lives in a 34px strip and
   growing it to 48dp would push that strip out of the panel header. Its hit area is
   widened instead by the 8px row padding around it. */
.dock-btn,.row,.composer button,.lsw-dialog button,.lsw-fab{min-height:48px}
</style>
