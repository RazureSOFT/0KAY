<script setup lang="ts">
import { computed, ref, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useChatStore } from '../stores/chat'
import { useWizardStore } from '../stores/wizard'
import { useSettingsSectionsStore } from '../stores/settingsSections'
import { useConfirm } from '../composables/confirm'
import { toast } from '../composables/toast'
import {
  startWakeWord,
  stopWakeWord,
  setWakeMuted,
  startCall,
  endCall,
  setCallMuted,
  callStatus,
  wakeStatus,
  wakeHeard,
  type WakeFailure,
} from '../composables/wakeWord'
import MessageBubble from './MessageBubble.vue'

const { t, locale } = useI18n()
const chatStore = useChatStore()
const wizard = useWizardStore()
const settingsSections = useSettingsSectionsStore()
const { confirm } = useConfirm()

const inputText = ref('')
const chatContainer = ref<HTMLElement | null>(null)
const messageInput = ref<HTMLTextAreaElement | null>(null)
const pendingImages = ref<string[]>([])
const imageInput = ref<HTMLInputElement | null>(null)
const pendingFiles = ref<Array<{ name: string; url: string; mime?: string; size?: number }>>([])
const fileInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)

const wakeNames = ref<string[]>([])
const wakeBusy = ref(false)
const wakeActive = computed(() => wakeStatus.value === 'listening' || wakeStatus.value === 'woken' || wakeStatus.value === 'capturing')
const wakeTitle = computed(() => (wakeActive.value ? t('chat.wakeOnTitle') : t('chat.wakeOffTitle')))
const wakeLine = computed(() => {
  if (wakeStatus.value === 'capturing') {
    return wakeHeard.value ? t('chat.wakeHeardLine', { text: wakeHeard.value }) : t('chat.wakeCapturing')
  }
  if (wakeStatus.value === 'woken') return t('chat.wakeWoken')
  return t('chat.wakeListening', { name: wakeNames.value[0] || '' })
})

function lifeValue(key: string): string {
  const values = settingsSections.values['life'] as Record<string, unknown> | undefined
  const raw = values?.[key]
  return raw == null ? '' : String(raw)
}

function parseNicknames(): string[] {
  return lifeValue('wake_nickname')
    .split(/[,，、;；\s]+/)
    .map((name) => name.trim())
    .filter(Boolean)
}

function wakeFailure(reason: WakeFailure, detail?: string): void {
  const message =
    reason === 'no-nickname' ? t('chat.wakeNeedNickname')
    : reason === 'no-engine' ? t('chat.wakeNoEngine')
    : reason === 'mic-denied' ? t('chat.wakeMicDenied')
    : t('chat.wakeFailed', { detail: detail || 'unknown' })
  toast(message, 'error')
}

function sendVoice(text: string): void {
  const spoken = text.trim()
  if (!spoken) return
  if (chatStore.isTyping) {
    inputText.value = spoken
    void nextTick(autoResize)
    return
  }
  inputText.value = spoken
  sendMessage()
}

async function startListening(): Promise<void> {
  if (wakeBusy.value) return
  wakeBusy.value = true
  try {
    await settingsSections.loadValues('life')
    const names = parseNicknames()
    wakeNames.value = names
    if (!names.length) {
      wakeFailure('no-nickname')
      return
    }
    await startWakeWord({
      nicknames: names,
      language: lifeValue('asr_language') || 'zh',
      onWake: () => { messageInput.value?.focus() },
      onUtterance: sendVoice,
      onError: wakeFailure,
    })
  } finally {
    wakeBusy.value = false
  }
}

function toggleWake(): void {
  if (wakeActive.value) { stopWakeWord(); return }
  void startListening()
}

function autoResize() {
  const el = messageInput.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`
}

watch(inputText, () => nextTick(autoResize))

const NEAR_BOTTOM_PX = 80
const atBottom = ref(true)
let forceScroll = false

function onScroll() {
  const el = chatContainer.value
  if (!el) return
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX
}

function sendMessage() {
  if (chatStore.isTyping) return
  const text = inputText.value.trim()
  if (!text && pendingImages.value.length === 0 && pendingFiles.value.length === 0) return

  const images = [...pendingImages.value]
  const files = pendingFiles.value.map((file) => ({ ...file }))
  pendingImages.value = []
  pendingFiles.value = []
  forceScroll = true
  chatStore.sendMessage(text, images, files)
  inputText.value = ''
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    if (e.isComposing || e.keyCode === 229) return
    e.preventDefault()
    sendMessage()
  }
}

function openImagePicker() {
  imageInput.value?.click()
}

async function onImagePicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  uploading.value = true
  try {
    for (const f of files) {
      const url = await chatStore.uploadImage(f)
      pendingImages.value.push(url)
    }
  } catch (err) {
    console.error('image upload failed:', err)
    const failed = files.length === 1 ? files[0].name : ''
    toast(failed ? t('chat.uploadFailedNamed', { name: failed }) : t('chat.uploadFailed'), 'error')
  } finally {
    uploading.value = false
  }
}

function removePendingImage(url: string) {
  pendingImages.value = pendingImages.value.filter((u) => u !== url)
}

function openFilePicker() {
  fileInput.value?.click()
}

async function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  uploading.value = true
  try {
    for (const f of files) {
      pendingFiles.value.push(await chatStore.uploadFile(f))
    }
  } catch (err) {
    console.error('file upload failed:', err)
    const failed = files.length === 1 ? files[0].name : ''
    toast(failed ? t('chat.uploadFailedNamed', { name: failed }) : t('chat.uploadFailed'), 'error')
  } finally {
    uploading.value = false
  }
}

function removePendingFile(url: string) {
  pendingFiles.value = pendingFiles.value.filter((file) => file.url !== url)
}

async function onPaste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files || [])
  if (!files.length) return
  e.preventDefault()
  uploading.value = true
  try {
    for (const f of files) {
      if (f.type.startsWith('image/')) pendingImages.value.push(await chatStore.uploadImage(f))
      else pendingFiles.value.push(await chatStore.uploadFile(f))
    }
  } catch (err) {
    console.error('paste upload failed:', err)
    toast(t('chat.uploadFailed'), 'error')
  } finally {
    uploading.value = false
  }
}

async function clearChat() {
  const ok = await confirm({
    title: t('chat.clear'),
    message: t('chat.clearConfirm'),
    confirmLabel: t('chat.clear'),
    danger: true,
  })
  if (ok) chatStore.clearMessages()
}

function downloadHistory() {
  const messages = chatStore.messages
  if (!messages.length) return
  const personaName = wizard.persona.name || t('chat.defaultCharacter')
  const fmt = new Intl.DateTimeFormat(locale.value, {
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit',
  })
  const lines: string[] = []
  lines.push(`# ${t('chat.exportTitle')}`, '')
  lines.push(`- ${t('chat.defaultCharacter')}: ${personaName}`)
  lines.push(`- ${fmt.format(new Date())}`, '')
  for (const m of messages) {
    if (!m.content && !m.images?.length && !m.files?.length) continue
    const who = m.role === 'user' ? t('chat.you') : personaName
    lines.push(`## ${who} · ${fmt.format(m.timestamp)}`)
    if (m.content) lines.push('', m.content)
    if (m.images?.length) { lines.push(''); for (const u of m.images) lines.push(`![image](${u})`) }
    if (m.files?.length) { lines.push(''); for (const f of m.files) lines.push(`- [${f.name}](${f.url})`) }
    lines.push('')
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const a = document.createElement('a')
  a.href = url
  a.download = `0kay-chat-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.md`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

onMounted(() => {
  chatStore.restoreHistory()
  if (!chatStore.isConnected) chatStore.connect()
  void (async () => {
    await settingsSections.loadValues('life')
    if (lifeValue('wake_enabled') === 'true' && parseNicknames().length) void startListening()
  })()
})

let voiceBeforeCall: boolean | null = null

watch(() => chatStore.callMode, (live) => {
  if (!live) { endCall('hangup'); return }
  voiceBeforeCall = chatStore.voiceEnabled
  chatStore.setVoiceEnabled(true)
  void startCall({
    language: lifeValue('asr_language') || 'zh',
    onUtterance: (text) => { void chatStore.sendMessage(text) },
    onEnd: () => {
      if (voiceBeforeCall !== null) chatStore.setVoiceEnabled(voiceBeforeCall)
      voiceBeforeCall = null
      chatStore.endCall()
    },
  })
})

watch(() => chatStore.isTyping, (typing) => setCallMuted(typing || !chatStore.voiceEnabled), { immediate: true })

onUnmounted(() => {
  stopWakeWord()
  setWakeMuted(false)
  endCall('hangup')
})

watch(() => chatStore.isTyping, (typing) => setWakeMuted(typing), { immediate: true })

watch(
  () => chatStore.messages.length,
  async () => {
    await nextTick()
    const el = chatContainer.value
    if (!el) return
    if (atBottom.value || forceScroll) {
      el.scrollTop = el.scrollHeight
      atBottom.value = true
    }
    forceScroll = false
  }
)
</script>

<template>
  <div class="chat-panel">
    <div class="chat-container" ref="chatContainer" @scroll="onScroll">
      <div class="messages" role="log" aria-live="polite" aria-relevant="additions text">
        <div v-if="chatStore.messages.length === 0" class="empty-state">
          <div class="empty-icon">
            <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
              <circle cx="32" cy="32" r="28" stroke="currentColor" stroke-width="2" stroke-dasharray="4 4"/>
              <circle cx="32" cy="28" r="8" stroke="currentColor" stroke-width="2"/>
              <path d="M20 44C20 38 26 34 32 34C38 34 44 38 44 44" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </div>
          <h3>{{ t('chat.empty') }}</h3>
          <p>{{ t('chat.emptyHint', { name: wizard.persona.name || t('chat.defaultCharacter') }) }}</p>
        </div>

        <MessageBubble
          v-for="(message, i) in chatStore.messages"
          :key="message.id"
          :message="message"
          :streaming="chatStore.isTyping && i === chatStore.messages.length - 1"
        />

        <div v-if="chatStore.isTyping" class="typing-indicator">
          <div class="typing-dots">
            <span></span>
            <span></span>
            <span></span>
          </div>
          <span class="typing-text">
            {{ wizard.persona.name || 'AI' }} {{ t('chat.thinking') }}
          </span>
        </div>
      </div>
    </div>

    <div class="input-area">
      <div v-if="pendingImages.length || uploading" class="pending-images">
        <div v-for="url in pendingImages" :key="url" class="pending-thumb">
          <img :src="url" alt="" />
          <button class="remove-img" type="button" :aria-label="t('chat.removeImage')" :title="t('chat.removeImage')" @click="removePendingImage(url)">
            ×
          </button>
        </div>
                <div v-if="uploading" class="pending-thumb uploading" aria-hidden="true">
          <span class="upload-spinner"></span>
        </div>
      </div>
      <div v-if="pendingFiles.length" class="pending-files">
        <span v-for="file in pendingFiles" :key="file.url" class="pending-file" :title="`${file.mime || ''} · ${file.size || 0} B`">
          <span class="pending-file-name">{{ file.name }}</span>
          <button class="remove-file" type="button" :title="t('chat.removeFile')" :aria-label="t('chat.removeFile')" @click="removePendingFile(file.url)">
            ×
          </button>
        </span>
      </div>
      <div v-if="chatStore.callMode" class="call-strip">
        <span class="call-dot" aria-hidden="true"></span>
        <span class="call-text">{{ callStatus === 'dialing' ? t('chat.callDialing') : t('chat.callBanner') }}</span>
        <button class="call-end" type="button" @click="endCall('hangup')">{{ t('chat.callEnd') }}</button>
      </div>
      <div v-if="wakeActive" class="wake-strip" :class="wakeStatus">
        <span class="wake-dot" aria-hidden="true"></span>
        <span class="wake-text">{{ wakeLine }}</span>
        <button class="wake-stop" type="button" :title="t('chat.wakeOnTitle')" @click="stopWakeWord">×</button>
      </div>
      <div class="input-wrapper">
        <input
          ref="imageInput"
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          @change="onImagePicked"
        />
        <input
          ref="fileInput"
          type="file"
          multiple
          hidden
          @change="onFilesPicked"
        />
        <button
          class="attach-btn"
          type="button"
          :title="t('chat.attachImage')"
          :disabled="uploading || !chatStore.isConnected"
          @click="openImagePicker"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" stroke-width="2"/>
            <circle cx="9" cy="10" r="1.5" fill="currentColor"/>
            <path d="M4 17l5-5 4 4 3-3 4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <button
          class="attach-btn"
          type="button"
          :title="t('chat.attachFile')"
          :disabled="uploading || !chatStore.isConnected"
          @click="openFilePicker"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <path d="M16.5 6.5 8.9 14.1a2.5 2.5 0 0 0 3.5 3.5l7.6-7.6a4.5 4.5 0 0 0-6.4-6.4l-8.3 8.3a6.5 6.5 0 0 0 9.2 9.2l5.6-5.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <button
          class="attach-btn wake-btn"
          :class="{ active: wakeActive }"
          type="button"
          :title="wakeTitle"
          :aria-pressed="wakeActive"
          :disabled="wakeBusy"
          @click="toggleWake"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="2"/>
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </button>
        <textarea
          ref="messageInput"
          v-model="inputText"
          class="message-input"
          :placeholder="t('chat.inputPlaceholder')"
          rows="1"
          @keydown="handleKeydown"
          @paste="onPaste"
          :disabled="!chatStore.isConnected"
        ></textarea>
        <button
          class="send-button"
          :aria-label="t('chat.send')"
          :title="t('chat.send')"
          @click="sendMessage"
          :disabled="(!inputText.trim() && !pendingImages.length && !pendingFiles.length) || !chatStore.isConnected || chatStore.isTyping"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M18 2L9 11M18 2L12 18L9 11M18 2L2 8L9 11" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>
      <div class="input-footer">
        <span v-if="!chatStore.isConnected" class="connection-status disconnected">
          <span class="status-dot"></span>
          {{ t('chat.disconnected') }}
        </span>
        <span v-else class="connection-status connected">
          <span class="status-dot"></span>
          {{ t('chat.connected') }}
        </span>
        <span class="hint">{{ t('chat.contextHint', { n: chatStore.contextTokens.toLocaleString() }) }}</span>
        <span v-if="chatStore.turnSpeed" class="hint speed" :title="t('chat.speedTitle')">{{ chatStore.turnSpeed }}</span>
        <button
          class="context-btn"
          type="button"
          :class="{ active: chatStore.voiceEnabled }"
          :title="chatStore.voiceEnabled ? t('chat.voiceOnTitle') : t('chat.voiceOffTitle')"
          :aria-label="chatStore.voiceEnabled ? t('chat.voiceOnTitle') : t('chat.voiceOffTitle')"
          :aria-pressed="chatStore.voiceEnabled"
          @click="chatStore.setVoiceEnabled(!chatStore.voiceEnabled)"
        >
          {{ chatStore.voiceEnabled ? t('chat.voiceOn') : t('chat.voiceOff') }}
        </button>
        <!-- Session tools only exist once there is a session; hiding them on
             the empty composer keeps the footer to status + voice + danger. -->
        <template v-if="chatStore.messages.length">
          <button class="context-btn" type="button" :title="t('chat.download')" :aria-label="t('chat.download')" @click="downloadHistory">
            {{ t('chat.download') }}
          </button>
          <button class="context-btn" type="button" :disabled="chatStore.compacting" :title="t('chat.compact')" :aria-label="t('chat.compact')" @click="chatStore.compactContext">
            {{ chatStore.compacting ? t('chat.compacting') : t('chat.compact') }}
          </button>
        </template>
        <button class="context-btn danger" type="button" :title="t('chat.clear')" :aria-label="t('chat.clear')" @click="clearChat">{{ t('chat.clear') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chat-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--neutral-gray-2);
}
.context-btn{border:1px solid var(--md-outline-variant);border-radius: var(--md-shape-full);background:transparent;color:var(--md-on-surface-variant);min-height:48px;padding:7px 12px;font-size:12px;cursor:pointer;transition:background-color var(--transition-fast),border-color var(--transition-fast),color var(--transition-fast)}.context-btn:disabled{opacity:.6;cursor:wait}.context-btn.danger{color:var(--md-on-error-container);background:var(--md-error-container);border-color:transparent}

.chat-container {
  flex: 1;
  overflow-y: auto;
  padding: var(--space-xl);
}

.messages {
  max-width: 800px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  text-align: center;
  color: var(--neutral-gray-30);
}

/* The empty session is this panel's hero moment: it is everything a new session shows, so it
 * gets an entrance instead of rendering already finished.
 *
 * The entrance reuses the app's own springs, split by what they drive:
 *   - the rise (translateY + scale) is spatial, so it rides a spatial duration with
 *     `--md-spring-soft`; the ~1.5% overshoot is what makes the block settle rather than stop;
 *   - the fade is effects, so it rides `--md-spring-expressive-default-effects-dur` with
 *     `--md-spring-flat`, which is critically damped and can never push alpha past 1.
 * Two animations on one element rather than one keyframe animating both, because a spring that
 * overshoots is right for geometry and wrong for opacity.
 *
 * Children are staggered 0 / 60 / 120ms so the eye is led down the column, and the whole
 * sequence is settled inside 600ms.
 */
@keyframes hero-rise {
  from { transform: translateY(14px) scale(0.94); }
  to   { transform: none; }
}

@keyframes hero-fade {
  from { opacity: 0; }
  to   { opacity: 1; }
}

.empty-icon {
  margin-bottom: var(--space-xl);
  animation:
    hero-rise var(--md-spring-expressive-slow-spatial-dur) var(--md-spring-soft) 0ms backwards,
    hero-fade var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat) 0ms backwards;
}

/* The dim lives on the glyph, not on the animated box: animating `opacity` on an element whose
 * own `opacity` is 0.5 would snap back to 0.5 the instant the animation ended. */
.empty-icon svg {
  opacity: 0.5;
}

.empty-state h3 {
  font: var(--md-type-title-large-emphasized-font);
  color: var(--neutral-gray-50);
  margin-bottom: var(--space-sm);
  animation:
    hero-rise var(--md-spring-expressive-default-spatial-dur) var(--md-spring-soft) 60ms backwards,
    hero-fade var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat) 60ms backwards;
}

/* The body line only fades: moving text while it becomes legible reads as noise, and the column
 * is already led by the two elements above it. */
.empty-state p {
  font: var(--md-type-body-medium-font);
  color: var(--neutral-gray-30);
  animation: hero-fade var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat) 120ms backwards;
}

/* The spring tokens already collapse to 1ms under reduced motion, which resolves everything to
 * its end state. This keeps the intent explicit at the call site too. */
@media (prefers-reduced-motion: reduce) {
  .empty-icon,
  .empty-state h3,
  .empty-state p {
    animation: none;
    transform: none;
  }
}

.typing-indicator {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-md);
  color: var(--neutral-gray-30);
  font: var(--md-type-body-small-font);
}

.typing-dots {
  display: flex;
  gap: 4px;
}

.typing-dots span {
  width: 6px;
  height: 6px;
  background: var(--neutral-gray-20);
  border-radius: var(--md-shape-full);
  animation: bounce 1.4s infinite ease-in-out;
}

.typing-dots span:nth-child(1) { animation-delay: -0.32s; }
.typing-dots span:nth-child(2) { animation-delay: -0.16s; }

@media (prefers-reduced-motion: reduce) {
  .typing-dots span { animation: none; }
}

@media (prefers-reduced-motion: reduce) {
  .typing-dots span { animation: none; }
}

@keyframes bounce {
  0%, 80%, 100% { transform: scale(0.5); opacity: 0.45; }
  40% { transform: scale(1); opacity: 1; }
}

.input-area {
  padding: var(--space-lg) var(--space-xl);
  background: var(--neutral-white);
  border-top: 1px solid var(--neutral-gray-6);
}

.input-wrapper {
  display: flex;
  align-items: flex-end;
  gap: var(--space-sm);
  max-width: 800px;
  margin: 0 auto;
  padding: var(--space-sm);
  background: var(--neutral-gray-4);
  border-radius: var(--radius-lg);
  border: 1px solid transparent;
  transition: background-color var(--transition-fast), border-color var(--transition-fast), box-shadow var(--transition-fast);
}

.input-wrapper:focus-within {
  background: var(--neutral-white);
  border-color: var(--brand-primary);
  box-shadow: 0 0 0 2px var(--brand-light);
}

.message-input {
  flex: 1;
  padding: var(--space-sm) var(--space-md);
  font: var(--md-type-body-medium-font);
  font-family: inherit;
  border: none;
  background: transparent;
  resize: none;
  outline: none;
  min-height: 48px;
  max-height: 120px;
}

.message-input::placeholder {
  color: var(--neutral-gray-20);
}

.pending-images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-width: 800px;
  margin: 0 auto var(--space-sm);
}

.pending-files {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-width: 800px;
  margin: 0 auto var(--space-sm);
}

.pending-file {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 240px;
  padding: 6px 6px 6px 12px;
  border-radius: var(--radius-round);
  background: var(--neutral-gray-4);
  border: 1px solid var(--neutral-gray-6);
  font: var(--md-type-label-small-font);
  color: var(--neutral-gray-50);
  overflow: hidden;
}

.pending-file-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.remove-file {
  border: none;
  background: transparent;
  color: var(--neutral-gray-30);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  padding: 0 4px;
}

.remove-file:hover {
  color: var(--error);
}

.pending-thumb {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: var(--radius-md);
  overflow: hidden;
  border: 1px solid var(--neutral-gray-6);
}

.pending-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.remove-img {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--md-shape-full);
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.pending-thumb.uploading {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--md-surface-container-high);
  animation: thumb-shimmer 1.2s infinite;
}

.upload-spinner {
  width: 18px;
  height: 18px;
  border-radius: var(--md-shape-full);
  border: 2px solid var(--md-outline-variant);
  border-top-color: var(--md-primary);
  animation: upload-spin 0.8s linear infinite;
}

@keyframes upload-spin { to { transform: rotate(360deg); } }
@keyframes thumb-shimmer {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}
@media (prefers-reduced-motion: reduce) {
  .pending-thumb.uploading { animation: none; }
}

.attach-btn {
  flex-shrink: 0;
  width: 48px;
  height: 48px;
  border: none;
  border-radius: var(--radius-round);
  background: transparent;
  color: var(--neutral-gray-30);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color var(--transition-fast), color var(--transition-fast);
}

.attach-btn:hover:not(:disabled) {
  background: var(--neutral-gray-6);
  color: var(--neutral-gray-50);
}

.attach-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.wake-btn.active {
  color: var(--md-primary);
  background: color-mix(in srgb, var(--md-primary) 14%, transparent);
}
.call-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 6px;
  padding: 6px 10px;
  border-radius: var(--md-shape-full);
  background: color-mix(in srgb, var(--md-success, #1a9e63) 14%, transparent);
  color: var(--md-on-surface);
  font-size: 12px;
}
.call-dot {
  width: 8px; height: 8px; border-radius: var(--md-shape-full);
  background: var(--md-success, #1a9e63);
  animation: call-pulse 1.4s ease-in-out infinite;
}
.call-text { flex: 1; min-width: 0; font-weight: var(--md-type-weight-medium); }
.call-end {
  border: 0; background: transparent; color: var(--md-on-surface-variant);
  font-size: 12px; font-weight: var(--md-type-weight-medium); cursor: pointer; padding: 2px 6px; border-radius: var(--md-shape-small);
}
.call-end:hover { background: var(--md-surface-container-high); color: var(--md-on-surface); }
@keyframes call-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .call-dot { animation: none; } }

.wake-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 6px;
  padding: 5px 10px;
  border-radius: var(--md-shape-medium);
  background: color-mix(in srgb, var(--md-primary) 10%, transparent);
  color: var(--md-primary);
  font-size: 12px;
}
.wake-strip.capturing { background: color-mix(in srgb, var(--md-primary) 18%, transparent); }
.wake-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--md-shape-full);
  background: currentColor;
  animation: wake-pulse 1.1s ease-in-out infinite;
}
.wake-strip.capturing .wake-dot { animation-duration: 0.5s; }
.wake-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wake-stop {
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: var(--md-type-label-large-font);
  line-height: 1;
  padding: 0 2px;
  opacity: 0.75;
}
.wake-stop:hover { opacity: 1; }
@keyframes wake-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.2; }
}
@media (prefers-reduced-motion: reduce) {
  .wake-dot { animation: none; }
}

.send-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border: none;
  border-radius: var(--radius-round);
  background: var(--brand-primary);
  color: var(--neutral-white);
  cursor: pointer;
  transition: background-color var(--transition-fast), transform var(--duration-short) var(--ease-out);
}

.send-button:hover:not(:disabled) {
  background: var(--brand-hover);
}

.send-button:disabled {
  background: var(--neutral-gray-8);
  cursor: not-allowed;
}

.input-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: var(--space-sm);
  max-width: 800px;
  margin-left: auto;
  margin-right: auto;
  padding: 0 var(--space-sm);
}

.connection-status {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  font: var(--md-type-label-small-font);
}

/* The rate sits beside the context size: both describe the turn, one in space
   and one in speed. Tabular figures so the number does not jitter as it
   changes width while the answer streams. */
.hint.speed {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  opacity: .85;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--md-shape-full);
}

.connected .status-dot {
  background: var(--success);
}

.disconnected .status-dot {
  background: var(--error);
}

.hint {
  font: var(--md-type-label-small-font);
  color: var(--neutral-gray-20);
}
</style>
