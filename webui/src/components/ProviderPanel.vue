<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useProvidersStore } from '../stores/providers'
import { PROVIDERS } from '../composables/wizard'
import type { ProviderConfig } from '../composables/wizard'
import { useConfirm } from '../composables/confirm'
import { fetchModelWindows, formatWindow, isEstimatedSource, type ModelWindow } from '../composables/modelWindow'
import AppSelect from './AppSelect.vue'

const { t } = useI18n()
const { confirm } = useConfirm()
const store = useProvidersStore()

type ProbeState = 'idle' | 'checking' | 'ok' | 'error'
type Probe = { state: ProbeState; message?: string; count?: number; ms?: number; models?: string[] }

const probes = ref<Record<string, Probe>>({})
/** Which card's URL was just copied, so its icon can confirm the action. */
const copiedUrl = ref('')
let copiedTimer: ReturnType<typeof setTimeout> | null = null

/** Split a base URL into host and path so each can be shown on its own line. */
function splitUrl(value: string): { host: string; path: string } {
  const raw = String(value || '')
  const match = /^([a-z]+:\/\/[^/]+)(.*)$/i.exec(raw)
  if (!match) return { host: raw, path: '' }
  return { host: match[1], path: match[2] }
}

async function copyUrl(p: ProviderConfig) {
  if (!p.base_url) return
  try { await navigator.clipboard.writeText(p.base_url) } catch { return }
  copiedUrl.value = p.id
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => { copiedUrl.value = '' }, 1600)
}
const view = ref<'list' | 'edit'>('list')
const edit = ref<ProviderConfig | null>(null)
const editorError = ref('')
const editorProbe = ref<Probe>({ state: 'idle' })
const discovered = ref<string[]>([])
const modelSearch = ref('')
const showKey = ref(false)
const editHasStoredKey = ref(false)
const saving = ref(false)

/**
 * A provider is not necessarily a chat API. The list is split by what the
 * provider serves so a TTS endpoint does not sit in the middle of the model
 * catalogue.
 */
type ProviderKind = 'llm' | 'tts' | 'asr' | 'image'
const activeKind = ref<ProviderKind>('llm')
const kindTabs = computed<Array<{ value: ProviderKind; label: string }>>(() => [
  { value: 'llm', label: t('settings.providerKindLLM') },
  { value: 'tts', label: t('settings.providerKindTTS') },
  { value: 'asr', label: t('settings.providerKindASR') },
  { value: 'image', label: t('settings.providerKindImage') },
])
function kindOf(p: ProviderConfig): string {
  return (p.kind || 'llm').toLowerCase()
}
const kindProviders = computed(() => store.providers.filter(p => kindOf(p) === activeKind.value))
function kindCount(kind: ProviderKind): number {
  return store.providers.filter(p => kindOf(p) === kind).length
}
function probeAllOfKind() {
  for (const provider of kindProviders.value) void probe(provider)
}

onMounted(async () => {
  await store.fetchAll()
  for (const provider of store.providers) void probe(provider)
  // The list cards show a window beside each model, and that is a property of the model
  // rather than of a conversation, so it is loaded here and not only when the editor opens.
  for (const provider of store.providers) {
    if (provider.models.length) void loadModelWindows(provider.id, provider.models)
  }
})
function preset(id: string) {
  return PROVIDERS.find(p => p.id === id) || null
}
function displayName(p: ProviderConfig): string {
  if (p.name && p.name.trim()) return p.name.trim()
  return preset(p.provider)?.name || p.provider
}
function logo(p: ProviderConfig): string {
  return preset(p.provider)?.logo || ''
}
const modelTypeOptions = computed(() => [
  { value: 'chat', label: t('modelType.chat') },
  { value: 'embedding', label: t('modelType.embedding') },
  { value: 'rerank', label: t('modelType.rerank') },
  { value: 'vision', label: t('modelType.vision') },
  { value: 'tts', label: t('modelType.tts') },
  { value: 'image', label: t('modelType.image') },
  { value: 'audio', label: t('modelType.audio') },
])
function modelTypeOf(m: string): string {
  return (edit.value?.model_types || {})[m] || 'chat'
}
function setModelType(m: string, type: string) {
  if (!edit.value) return
  const map = { ...(edit.value.model_types || {}) }
  if (!type || type === 'chat') delete map[m]
  else map[m] = type
  edit.value.model_types = map
}
function enabledModels(p: ProviderConfig): string[] {
  const disabled = new Set(p.disabled_models || [])
  return p.models.filter(m => !disabled.has(m))
}
function isDefault(p: ProviderConfig): boolean {
  return store.defaultProviderId === p.id
}

/**
 * The context window of each model in the editor, as the agent resolves it.
 *
 * This is shown here rather than only next to the chat composer because it is a property
 * of the model, not of a conversation: "how much can this model hold" is a question a
 * person asks while choosing a model. The number is the same one the loop budgets against,
 * so the two cannot disagree.
 */
const modelWindows = ref<Record<string, ModelWindow>>({})
const windowsLoading = ref(false)

/** Two providers can list the same model name at different sizes, so the id is part of the key. */
function windowKey(providerId: string, model: string): string {
  return `${providerId}\u0000${model}`
}

// No request sequencing here on purpose. Every load merges into the map instead of
// replacing it, and the list resolves one provider per call, so a guard on the last
// request would cancel all but one of them. A late response writes the same values.
async function loadModelWindows(providerId: string, models: string[]) {
  if (!models.length) return
  windowsLoading.value = true
  const list = await fetchModelWindows(providerId, models)
  if (list.length) {
    const map: Record<string, ModelWindow> = { ...modelWindows.value }
    for (const entry of list) map[windowKey(providerId, entry.model)] = entry
    modelWindows.value = map
  }
  windowsLoading.value = false
}

function windowOf(providerId: string, model: string): ModelWindow | null {
  return modelWindows.value[windowKey(providerId, model)] || null
}
function isEstimated(providerId: string, model: string): boolean {
  const entry = windowOf(providerId, model)
  return !!entry && isEstimatedSource(entry.source)
}
function windowSize(providerId: string, model: string): string {
  const entry = windowOf(providerId, model)
  return entry ? formatWindow(entry.window) : ''
}
function windowSourceLabel(source: string): string {
  const key = ({ configured: 'windowConfigured', provider: 'windowProvider', inferred: 'windowInferred', default: 'windowDefault' } as Record<string, string>)[source]
  return key ? t(`settings.${key}`) : t('settings.windowUnknownSource')
}
function windowTitle(providerId: string, model: string): string {
  const entry = windowOf(providerId, model)
  if (!entry) return ' '
  return `${t('settings.windowLabel')}: ${formatWindow(entry.window)} · ${windowSourceLabel(entry.source)}`
}

function onProviderTypeChange(value: string) {
  const p = edit.value
  if (!p) return
  const preset = PROVIDERS.find(x => x.id === value)
  if (preset?.baseUrl && !p.base_url) p.base_url = preset.baseUrl
  p.format = preset?.format || ''
}

async function probeProvider(target: ProviderConfig, key = ''): Promise<Probe> {
  if (!target.base_url) return { state: 'error', message: t('settings.baseUrlRequired') }
  const started = performance.now()
  try {
    const response = await fetch('/api/models/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: target.id,
        provider: target.provider,
        base_url: target.base_url,
        format: target.format || '',
        api_key: key || '',
      }),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json()
    const ms = Math.round(performance.now() - started)
    if (data.source === 'api' && Array.isArray(data.models) && data.models.length) {
      return { state: 'ok', count: data.models.length, ms, models: data.models }
    }
    return { state: 'error', message: data.error || t('settings.connectionFailed'), ms }
  } catch (error: unknown) {
    return { state: 'error', message: error instanceof Error ? error.message : String(error) }
  }
}

async function probe(target: ProviderConfig, key = '') {
  probes.value = { ...probes.value, [target.id]: { state: 'checking' } }
  const result = await probeProvider(target, key)
  probes.value = { ...probes.value, [target.id]: result }
}

function startAdd() {
  edit.value = {
    id: '',
    provider: 'custom',
    kind: activeKind.value,
    name: '',
    api_key: '',
    base_url: '',
    models: [],
    disabled_models: [],
    default_model: '',
    enabled: true,
    format: '',
    model_types: {},
  }
  editorError.value = ''
  editorProbe.value = { state: 'idle' }
  discovered.value = []
  modelSearch.value = ''
  showKey.value = false
  editHasStoredKey.value = false
  view.value = 'edit'
}

function startEdit(p: ProviderConfig) {
  edit.value = {
    ...p,
    api_key: '',
    name: p.name || '',
    models: [...p.models],
    disabled_models: [...(p.disabled_models || [])],
    format: p.format || '',
    model_types: { ...(p.model_types || {}) },
  }
  editHasStoredKey.value = !!((p as unknown as { api_key_masked?: string }).api_key_masked)
  editorError.value = ''
  editorProbe.value = { state: 'idle' }
  discovered.value = []
  modelSearch.value = ''
  showKey.value = false
  // Not cleared: the list cards resolved every provider on mount, and the keys are
  // provider-scoped, so wiping this would blank the other cards for no reason.
  void loadModelWindows(p.id, edit.value.models)
  view.value = 'edit'
}

function backToList() {
  view.value = 'list'
  edit.value = null
  editorError.value = ''
}

async function save() {
  const p = edit.value
  if (!p) return
  editorError.value = ''
  const name = (p.name || '').trim()
  if (!p.base_url.trim()) { editorError.value = t('settings.baseUrlRequired'); return }
  if (p.provider === 'custom' && !name) { editorError.value = t('settings.providerNameRequired'); return }
  if (!p.models.length) { editorError.value = t('settings.modelsRequired'); return }
  if (!p.id) p.id = `${p.provider}_${Date.now().toString(36)}`
  p.name = name
  p.disabled_models = (p.disabled_models || []).filter(m => p.models.includes(m))
  if (!p.default_model || !p.models.includes(p.default_model) || p.disabled_models.includes(p.default_model)) {
    p.default_model = enabledModels(p)[0] || p.models[0]
  }
  saving.value = true
  try {
    await store.upsert({ ...p })
    if (!store.defaultProviderId) await store.setDefaults(p.id, p.default_model)
    backToList()
    void probe(store.providers.find(x => x.id === p.id) || p)
    // A provider that was just created has no id until the save assigned one, so its
    // models were resolved under a blank id. Now that it has one, resolve them again so
    // the card it returns to shows the same numbers the editor did.
    void loadModelWindows(p.id, p.models)
  } catch (error: unknown) {
    editorError.value = error instanceof Error ? error.message : String(error)
  } finally {
    saving.value = false
  }
}

async function remove(p: ProviderConfig) {
  const ok = await confirm({
    title: t('settings.remove'),
    message: `${t('settings.remove')} ${displayName(p)}?`,
    confirmLabel: t('settings.remove'),
    danger: true,
  })
  if (!ok) return
  try { await store.remove(p.id) } catch { }
}

async function toggleEnabled(p: ProviderConfig) {
  try { await store.upsert({ ...p, enabled: !p.enabled }) } catch { }
}

async function makeDefault(p: ProviderConfig) {
  const model = p.default_model || enabledModels(p)[0] || p.models[0] || ''
  try { await store.setDefaults(p.id, model) } catch { }
}

async function testEditor() {
  const p = edit.value
  if (!p) return
  editorProbe.value = { state: 'checking' }
  const result = await probeProvider(p, p.api_key)
  editorProbe.value = result
  if (result.state === 'ok' && result.models) discovered.value = result.models
}

function applyDiscovered() {
  const p = edit.value
  if (!p || !discovered.value.length) return
  p.models = [...discovered.value]
  p.disabled_models = (p.disabled_models || []).filter(m => p.models.includes(m))
  if (!p.models.includes(p.default_model)) p.default_model = ''
  void loadModelWindows(p.id, p.models)
}

function toggleModel(model: string) {
  const p = edit.value
  if (!p) return
  const disabled = new Set(p.disabled_models || [])
  if (disabled.has(model)) disabled.delete(model)
  else disabled.add(model)
  p.disabled_models = [...disabled]
  if (disabled.has(p.default_model)) {
    p.default_model = enabledModels(p)[0] || ''
  }
}

function setDefaultModel(model: string) {
  const p = edit.value
  if (!p) return
  p.default_model = model
  p.disabled_models = (p.disabled_models || []).filter(m => m !== model)
}

const newModel = ref('')
const addModelError = ref('')
function addModel() {
  const p = edit.value
  if (!p) return
  const name = newModel.value.trim()
  addModelError.value = ''
  if (!name) return
  if (p.models.includes(name)) {
    addModelError.value = t('settings.modelExists', { name })
    return
  }
  p.models = [...p.models, name]
  p.disabled_models = (p.disabled_models || []).filter(m => m !== name)
  if (!p.default_model) p.default_model = name
  newModel.value = ''
  void loadModelWindows(p.id, [name])
}

function removeModel(model: string) {
  const p = edit.value
  if (!p) return
  p.models = p.models.filter(m => m !== model)
  p.disabled_models = (p.disabled_models || []).filter(m => m !== model)
  if (p.model_types) {
    const types = { ...p.model_types }
    delete types[model]
    p.model_types = types
  }
  if (p.default_model === model) p.default_model = enabledModels(p)[0] || p.models[0] || ''
}

function selectAll(on: boolean) {
  const p = edit.value
  if (!p) return
  p.disabled_models = on ? [] : [...p.models]
}
function invertSelection() {
  const p = edit.value
  if (!p) return
  const disabled = new Set(p.disabled_models || [])
  p.disabled_models = p.models.filter(m => !disabled.has(m))
}

const filteredModels = computed(() => {
  const models = edit.value?.models || []
  const q = modelSearch.value.trim().toLowerCase()
  return q ? models.filter(m => m.toLowerCase().includes(q)) : models
})
const enabledCount = computed(() => (edit.value ? enabledModels(edit.value).length : 0))

function fetchedSummary(): string {
  return t('settings.fetchedSummary', { n: discovered.value.length })
}

const formatOptions = computed(() => [
  { value: '', label: t('settings.formatAuto') },
  { value: 'openai', label: t('settings.formatOpenai') },
  { value: 'anthropic', label: t('settings.formatAnthropic') },
])
const providerTypeOptions = computed(() =>
  PROVIDERS.map(p => ({ value: p.id, label: t(`providers.${p.id}.name`, p.name) })),
)
</script>

<template>
  <div class="content-card provider-panel">
        <template v-if="view === 'edit' && edit">
      <div class="pp-editor-head">
        <button class="pp-back" type="button" @click="backToList" :aria-label="t('settings.back')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <div class="pp-editor-title">
          <h2>{{ edit.id ? t('settings.edit') : t('settings.addProvider') }}</h2>
          <p class="card-desc">{{ t('settings.providerDesc') }}</p>
        </div>
        <span class="pp-status" :class="editorProbe.state">
          <span class="pp-dot"></span>
          {{ editorProbe.state === 'checking' ? t('settings.testing')
            : editorProbe.state === 'ok' ? t('settings.connectionOk')
            : editorProbe.state === 'error' ? t('settings.connectionFailed')
            : t('settings.statusIdle') }}
        </span>
      </div>

            <section class="pp-section">
        <h3 class="pp-section-title">{{ t('settings.providerSectionBasic') }}</h3>
        <div class="pp-grid">
          <div class="field">
            <label>{{ t('settings.providerKindLabel') }}</label>
            <AppSelect
              v-model="edit.kind"
              class="input"
              :aria-label="t('settings.providerKindLabel')"
              :options="kindTabs"
            />
            <p class="helper-text">{{ t('settings.providerKindHint') }}</p>
          </div>
          <div class="field">
            <label>{{ t('wizard.provider') }}</label>
            <AppSelect
              v-model="edit.provider"
              class="input"
              :aria-label="t('wizard.provider')"
              :options="providerTypeOptions"
              @change="onProviderTypeChange"
            />
          </div>
          <div class="field">
            <label>
              {{ t('settings.providerName') }}
              <span v-if="edit.provider === 'custom'" class="pp-req">*</span>
            </label>
            <input v-model="edit.name" :placeholder="t('settings.providerNamePlaceholder')" class="input" />
          </div>
          <div class="field pp-span">
            <label>{{ t('wizard.baseUrl') }}</label>
            <input v-model="edit.base_url" :placeholder="t('wizard.baseUrlPlaceholder')" class="input" />
          </div>
          <div class="field">
            <label>{{ t('settings.apiFormat') }}</label>
            <AppSelect v-model="edit.format" class="input" :aria-label="t('settings.apiFormat')" :options="formatOptions" />
            <p class="helper-text">{{ t('settings.apiFormatHint') }}</p>
          </div>
          <div class="field">
            <label>{{ t('wizard.defaultModel') }}</label>
            <AppSelect v-model="edit.default_model" class="input" :aria-label="t('wizard.defaultModel')" :options="enabledModels(edit)" />
            <p class="helper-text">{{ t('settings.defaultModelHint') }}</p>
          </div>
        </div>
      </section>

            <section class="pp-section">
        <div class="pp-section-head">
          <h3 class="pp-section-title">{{ t('settings.providerSectionAuth') }}</h3>
          <button class="btn btn-tonal sm" type="button" :disabled="editorProbe.state === 'checking'" @click="testEditor">
            {{ editorProbe.state === 'checking' ? t('settings.testing') : t('settings.testConnection') }}
          </button>
        </div>
        <div class="field">
          <label>{{ t('wizard.apiKey') }}</label>
          <div class="pp-key">
            <input
              v-model="edit.api_key"
              :type="showKey ? 'text' : 'password'"
              :placeholder="editHasStoredKey ? t('settings.apiKeyKept') : t('wizard.apiKeyPlaceholder')"
              class="input"
            />
            <button class="pp-key-toggle" type="button" @click="showKey = !showKey">
              {{ showKey ? t('settings.hideKey') : t('settings.showKey') }}
            </button>
          </div>
          <p v-if="editHasStoredKey" class="helper-text">{{ t('settings.apiKeyKeptHint') }}</p>
          <p v-if="editorProbe.state === 'error'" class="pp-probe err">{{ editorProbe.message }}</p>
          <p v-else-if="editorProbe.state === 'ok'" class="pp-probe ok">
            {{ t('settings.connectionOk') }} · {{ fetchedSummary() }} · {{ editorProbe.ms }}ms
          </p>
        </div>
      </section>

            <section class="pp-section">
        <div class="pp-section-head">
          <h3 class="pp-section-title">{{ t('settings.providerSectionModels') }} <span class="pp-count">{{ enabledCount }}/{{ edit.models.length }}</span></h3>
          <button class="btn btn-tonal sm" type="button" :disabled="editorProbe.state === 'checking'" @click="testEditor">
            {{ t('settings.fetchModels') }}
          </button>
        </div>

        <div v-if="discovered.length && discovered.join('\u0000') !== edit.models.join('\u0000')" class="pp-discovered">
          <span>{{ fetchedSummary() }}</span>
          <button class="btn btn-primary xs" type="button" @click="applyDiscovered">{{ t('settings.applyFetched') }}</button>
        </div>

        <div class="pp-model-tools">
          <input v-model="modelSearch" class="input pp-search" :placeholder="t('settings.searchModels')" />
          <button class="pp-mini" type="button" @click="selectAll(true)">{{ t('settings.selectAll') }}</button>
          <button class="pp-mini" type="button" @click="invertSelection()">{{ t('settings.invertSelection') }}</button>
          <button class="pp-mini" type="button" @click="selectAll(false)">{{ t('settings.clearSelection') }}</button>
        </div>
        <p class="helper-text">{{ t('settings.windowColumnHint') }}</p>

                <div class="pp-add-model">
          <input
            v-model="newModel"
            class="input"
            :placeholder="t('settings.addModelPlaceholder')"
            :aria-label="t('settings.addModelPlaceholder')"
            @keydown.enter.prevent="addModel"
          />
          <button class="btn btn-tonal sm" type="button" :disabled="!newModel.trim()" @click="addModel">
            {{ t('settings.addModel') }}
          </button>
        </div>
        <p v-if="addModelError" class="helper-text pp-add-error">{{ addModelError }}</p>

        <div v-if="edit.models.length" class="pp-models">
          <div v-for="m in filteredModels" :key="m" class="pp-model" :class="{ off: (edit.disabled_models || []).includes(m) }">
            <span class="pp-model-name" :title="m">{{ m }}</span>
            <span
              class="pp-window"
              :class="{ estimated: edit && isEstimated(edit.id, m) }"
              :title="edit ? windowTitle(edit.id, m) : ' '"
              :aria-label="`${t('settings.windowLabel')} ${windowSize(edit?.id || '', m) || t('settings.windowUnknown')}`"
            >{{ windowsLoading && !(edit && windowOf(edit.id, m)) ? '…' : (windowSize(edit?.id || '', m) || '—') }}</span>
            <select
              class="pp-type"
              :value="modelTypeOf(m)"
              :class="{ tagged: modelTypeOf(m) !== 'chat' }"
              :title="t('settings.providerModelType')"
              @change="setModelType(m, ($event.target as HTMLSelectElement).value)"
            >
              <option v-for="opt in modelTypeOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
            </select>
            <button
              v-if="edit.default_model !== m"
              class="pp-star"
              type="button"
              :title="t('settings.makeDefault')"
              :disabled="(edit.disabled_models || []).includes(m)"
              @click="setDefaultModel(m)"
            >☆</button>
            <span v-else class="pp-star on" :title="t('wizard.defaultModel')">★</span>
            <input type="checkbox" class="pp-switch" :checked="!(edit.disabled_models || []).includes(m)" @change="toggleModel(m)" />
            <button class="pp-remove" type="button" :title="t('settings.removeModel', { name: m })" :aria-label="t('settings.removeModel', { name: m })" @click="removeModel(m)">×</button>
          </div>
          <p v-if="!filteredModels.length" class="helper-text">{{ t('settings.searchModels') }}</p>
        </div>
        <p v-else class="helper-text">{{ t('settings.noModelsYet') }}</p>
      </section>

      <p v-if="editorError" class="pp-error" role="alert">{{ editorError }}</p>
      <div class="pp-editor-actions">
        <button class="btn btn-primary" type="button" :disabled="saving" @click="save">{{ saving ? t('settings.saving') : t('settings.save') }}</button>
        <button class="btn btn-ghost" type="button" @click="backToList">{{ t('settings.cancel') }}</button>
      </div>
    </template>

        <template v-else>
      <div class="pp-list-head">
        <div>
          <h2>{{ t('settings.tabs.provider') }}</h2>
          <p class="card-desc">{{ t('settings.providerDesc') }}</p>
        </div>
        <div class="pp-list-actions">
          <button class="btn btn-ghost sm" type="button" @click="probeAllOfKind">{{ t('settings.refreshStatus') }}</button>
          <button class="btn btn-primary" type="button" @click="startAdd">+ {{ t('settings.addProvider') }}</button>
        </div>
      </div>

      <nav class="pp-kinds" role="tablist">
        <button
          v-for="tab in kindTabs"
          :key="tab.value"
          type="button"
          role="tab"
          class="pp-kind"
          :class="{ active: activeKind === tab.value }"
          :aria-selected="activeKind === tab.value"
          @click="activeKind = tab.value"
        >
          {{ tab.label }}
          <span class="pp-kind-count">{{ kindCount(tab.value) }}</span>
        </button>
      </nav>

      <div v-if="kindProviders.length" class="pp-cards">
        <article v-for="p in kindProviders" :key="p.id" class="pp-card" :class="{ off: !p.enabled, default: isDefault(p) }">
          <header class="pp-card-head">
            <span class="pp-logo">
              <img v-if="logo(p)" :src="logo(p)" :alt="displayName(p)" />
              <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>
            </span>
            <div class="pp-card-id">
              <strong>{{ displayName(p) }}</strong>
              <button
                v-if="p.base_url"
                type="button"
                class="pp-url"
                :title="copiedUrl === p.id ? t('settings.copied') : `${p.base_url} · ${t('settings.copyUrl')}`"
                @click.stop="copyUrl(p)"
              >
                <code><span class="pp-url-host">{{ splitUrl(p.base_url).host }}</span><span class="pp-url-path">{{ splitUrl(p.base_url).path }}</span></code>
                <svg v-if="copiedUrl !== p.id" width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.5" stroke="currentColor" stroke-width="1.8"/><path d="M15 5.5A2.5 2.5 0 0 0 12.5 3h-6A2.5 2.5 0 0 0 4 5.5v6A2.5 2.5 0 0 0 6.5 14" stroke="currentColor" stroke-width="1.8"/></svg>
                <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 13 4.5 4.5L19 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </button>
              <code v-else class="pp-url empty">—</code>
            </div>
            <div class="pp-card-badges">
              <span v-if="isDefault(p)" class="pp-badge primary">{{ t('settings.default') }}</span>
              <span class="pp-badge">{{ enabledModels(p).length }}/{{ p.models.length }}</span>
            </div>
          </header>

          <div class="pp-card-status">
            <span class="pp-status" :class="probes[p.id]?.state || 'idle'">
              <span class="pp-dot"></span>
              {{ probes[p.id]?.state === 'checking' ? t('settings.testing')
                : probes[p.id]?.state === 'ok' ? t('settings.connectionOk')
                : probes[p.id]?.state === 'error' ? t('settings.connectionFailed')
                : t('settings.statusIdle') }}
            </span>
            <span v-if="probes[p.id]?.state === 'ok'" class="pp-meta">{{ t('settings.fetchedSummary', { n: probes[p.id]?.count || 0 }) }} · {{ probes[p.id]?.ms }}ms</span>
            <span v-else-if="probes[p.id]?.state === 'error'" class="pp-meta err" :title="probes[p.id]?.message">{{ probes[p.id]?.message }}</span>
          </div>

          <div class="pp-chips">
            <span v-for="m in enabledModels(p).slice(0, 5)" :key="m" class="pp-chip">
              {{ m }}
              <em
                v-if="windowOf(p.id, m)"
                class="pp-chip-window"
                :class="{ estimated: isEstimated(p.id, m) }"
                :title="windowTitle(p.id, m)"
              >{{ windowSize(p.id, m) }}</em>
            </span>
            <span v-if="enabledModels(p).length > 5" class="pp-chip more">+{{ enabledModels(p).length - 5 }}</span>
            <span v-if="!p.models.length" class="pp-chip empty">{{ t('settings.noModelsYet') }}</span>
          </div>

          <footer class="pp-card-actions">
            <button class="btn btn-tonal sm" type="button" @click="startEdit(p)">{{ t('settings.edit') }}</button>
            <button class="btn btn-ghost sm" type="button" :disabled="probes[p.id]?.state === 'checking'" @click="probe(p)">{{ t('settings.testConnection') }}</button>
            <button class="btn btn-ghost sm" type="button" :disabled="isDefault(p)" @click="makeDefault(p)">{{ t('settings.makeDefault') }}</button>
            <button class="btn btn-ghost sm" type="button" @click="toggleEnabled(p)">{{ p.enabled ? t('settings.disableProvider') : t('settings.enableProvider') }}</button>
            <button class="btn btn-ghost sm danger-text" type="button" @click="remove(p)">{{ t('settings.remove') }}</button>
          </footer>
        </article>
      </div>

      <div v-else class="pp-empty">
        <p>{{ t('settings.noProvidersForKind') }}</p>
        <button class="btn btn-primary" type="button" @click="startAdd">+ {{ t('settings.addFirstProvider') }}</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.provider-panel { display: flex; flex-direction: column; gap: 18px; }

.pp-editor-head { display: flex; align-items: center; gap: 14px; }
.pp-back {
  flex: none; width: 40px; height: 40px; border-radius: var(--md-shape-medium);
  display: grid; place-items: center; cursor: pointer;
  border: 1px solid var(--md-outline-variant); background: var(--md-surface-container-low);
  color: var(--md-on-surface); transition: background-color var(--duration-short) var(--ease-out), border-color var(--duration-short) var(--ease-out);
}
.pp-back:hover { background: var(--md-surface-container); border-color: var(--md-primary); }
.pp-editor-title { flex: 1; min-width: 0; }
.pp-editor-title h2 { margin: 0; font-size: var(--font-size-md); font-weight: var(--md-type-weight-bold); }
.pp-editor-title .card-desc { margin: 3px 0 0; }

.pp-section { display: flex; flex-direction: column; gap: 12px; padding: 16px 18px; border: 1px solid var(--md-outline-variant); border-radius: var(--md-shape-large); background: var(--md-surface-container-lowest); }
.pp-section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.pp-section-title { margin: 0; font-size: 14px; font-weight: var(--md-type-weight-bold); text-transform: uppercase; letter-spacing: 0.6px; color: var(--md-on-surface-variant); }
.pp-count { color: var(--md-primary); font-weight: var(--md-type-weight-bold); margin-left: 4px; }
.pp-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.pp-grid .field { margin-bottom: 0; }
.pp-span { grid-column: 1 / -1; }
.pp-req { color: var(--md-error); margin-left: 2px; }

.pp-key { display: flex; align-items: center; gap: 8px; }
.pp-key .input { flex: 1; }
.pp-key-toggle { flex: none; height: 40px; padding-inline: 14px; border-radius: var(--md-shape-medium); border: 1px solid var(--md-outline-variant); background: var(--md-surface-container); color: var(--md-on-surface); cursor: pointer; font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); }
.pp-key-toggle:hover { border-color: var(--md-primary); color: var(--md-primary); }

.pp-status { display: inline-flex; align-items: center; gap: 7px; height: 28px; padding: 0 12px; border-radius: var(--md-shape-full); font-size: var(--font-size-sm); font-weight: var(--md-type-weight-medium); background: var(--md-surface-container-highest); color: var(--md-on-surface-variant); white-space: nowrap; }
.pp-dot { width: 8px; height: 8px; border-radius: var(--md-shape-full); background: currentColor; opacity: .55; }
.pp-status.ok { background: var(--md-success-container); color: var(--md-on-success-container); }
.pp-status.error { background: var(--md-error-container); color: var(--md-on-error-container); }
.pp-status.checking { background: var(--md-secondary-container); color: var(--md-on-secondary-container); }
.pp-status.checking .pp-dot { animation: pp-pulse 1s ease-in-out infinite; }
@keyframes pp-pulse { 50% { opacity: .15; } }

.pp-probe { margin: 6px 0 0; font-size: var(--font-size-sm); }
.pp-probe.ok { color: var(--md-success); }
.pp-probe.err { color: var(--md-error); }

.pp-discovered { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; border-radius: var(--md-shape-medium); background: var(--md-primary-container); color: var(--md-on-primary-container); font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); }
.pp-model-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pp-search { flex: 1; min-width: 160px; }
.pp-mini { height: 34px; padding: 0 12px; border-radius: var(--md-shape-medium); border: 1px solid var(--md-outline-variant); background: var(--md-surface-container-low); color: var(--md-on-surface-variant); font-size: var(--font-size-sm); font-weight: var(--md-type-weight-medium); cursor: pointer; }
.pp-mini:hover { border-color: var(--md-primary); color: var(--md-primary); }

.pp-add-model { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.pp-add-model .input { flex: 1; min-width: 0; }
.pp-add-model .btn { flex: none; white-space: nowrap; }
.pp-add-error { color: var(--md-error); }

.pp-remove { flex: none; width: 26px; height: 26px; padding: 0; border: 0; border-radius: var(--md-shape-small); background: transparent; color: var(--md-on-surface-variant); font-size: var(--font-size-md); line-height: 1; cursor: pointer; }
.pp-remove:hover { background: color-mix(in srgb, var(--md-error) 14%, transparent); color: var(--md-error); }

.pp-models { display: flex; flex-direction: column; border: 1px solid var(--md-outline-variant); border-radius: var(--md-shape-large); overflow: hidden; max-height: 340px; overflow-y: auto; }
.pp-model { display: flex; align-items: center; gap: 12px; padding: 9px 14px; border-top: 1px solid var(--md-outline-variant); background: var(--md-surface-container-lowest); }
.pp-model:first-child { border-top: 0; }
.pp-model.off { opacity: .5; }
.pp-model-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--font-size-base); }
.pp-star { flex: none; width: 30px; height: 30px; border: 0; background: transparent; color: var(--md-on-surface-variant); font-size: var(--font-size-md); cursor: pointer; border-radius: var(--md-shape-small); }
.pp-star:hover { background: var(--md-surface-container); color: var(--md-primary); }
.pp-star.on { color: #e0a800; cursor: default; }
.pp-switch { flex: none; width: 40px; height: 22px; accent-color: var(--md-primary); cursor: pointer; }
.pp-type { flex: none; height: 28px; max-width: 132px; padding: 0 6px; border-radius: var(--md-shape-small); border: 1px solid var(--md-outline-variant); background: var(--md-surface-container-low); color: var(--md-on-surface-variant); font-size: 12px; cursor: pointer; }
.pp-type.tagged { border-color: color-mix(in srgb, var(--md-primary) 55%, var(--md-outline-variant)); color: var(--md-primary); font-weight: var(--md-type-weight-medium); }

/* The window is a fixed-width column so the numbers line up down the list; a model
   list is read by comparing rows, and ragged digits defeat that. Tabular numerals
   for the same reason. */
.pp-window {
  flex: none; width: 56px; text-align: right;
  font-size: 12px; font-variant-numeric: tabular-nums;
  color: var(--md-on-surface-variant); white-space: nowrap;
}
/* `estimated` is not a warning: the catalogue and the name table are the two sources
   the loop itself trusts. The dimmer treatment only says the number was not typed in
   or reported by the provider, which is worth knowing and not worth alarming about. */
.pp-window.estimated { color: var(--md-outline); }
.pp-chip-window { margin-left: 5px; font-style: normal; opacity: .8; font-variant-numeric: tabular-nums; }
.pp-chip-window.estimated { opacity: .6; }

.pp-error { color: var(--md-error); margin: 0; }
.pp-editor-actions { display: flex; gap: 10px; }

.pp-list-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.pp-list-head h2 { margin: 0; font-size: var(--font-size-md); font-weight: var(--md-type-weight-bold); }
.pp-list-head .card-desc { margin: 3px 0 0; }
.pp-list-actions { display: flex; gap: 8px; }

/* min(340px, 100%) so the track can never be wider than the column it sits in;
   a bare 340px track made every card overflow a phone screen and get clipped. */
.pp-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr)); gap: 14px; }

/* Kind switcher: four chips, one active. A provider list for TTS is short, so
   this stays a single row and never wraps into a menu. */
.pp-kinds { display: flex; gap: 6px; flex-wrap: wrap; margin: 14px 0 12px; }
.pp-kind {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 12px; border-radius: var(--md-shape-full); cursor: pointer;
  border: 1px solid var(--md-outline-variant);
  background: var(--md-surface-container-lowest);
  color: var(--md-on-surface-variant);
  font-size: var(--font-size-base); font-weight: var(--md-type-weight-medium); line-height: 1;
}
.pp-kind:hover { border-color: color-mix(in srgb, var(--md-primary) 40%, var(--md-outline-variant)); color: var(--md-on-surface); }
.pp-kind.active { background: var(--md-secondary-container); border-color: transparent; color: var(--md-on-secondary-container); }
.pp-kind-count {
  min-width: 18px; padding: 1px 5px; border-radius: var(--md-shape-full);
  background: color-mix(in srgb, currentColor 12%, transparent);
  font-size: 11px; font-weight: var(--md-type-weight-bold); text-align: center;
}
.pp-card {
  display: flex; flex-direction: column; gap: 12px; padding: 16px;
  /* Without this the card's min-content width (a long base URL, a row of model
     chips) wins over the grid track and the card renders wider than the screen. */
  min-width: 0;
  border: 1px solid var(--md-outline-variant); border-radius: var(--md-shape-large-increased);
  background: var(--md-surface-container-low);
  transition: border-color var(--duration-medium) var(--ease-out), transform var(--duration-medium) var(--ease-out), box-shadow var(--duration-medium) var(--ease-out);
}
@media (hover: hover) and (pointer: fine) {
  .pp-card:hover { transform: translateY(-1px); box-shadow: var(--shadow-1); }
}
.pp-card.default { border-color: color-mix(in srgb, var(--md-primary) 60%, var(--md-outline-variant)); }
.pp-card.off { opacity: .62; }
.pp-card-head { display: flex; align-items: center; gap: 12px; }
.pp-logo { flex: none; width: 42px; height: 42px; border-radius: var(--md-shape-medium); display: grid; place-items: center; background: var(--md-surface-container-high); color: var(--md-on-surface-variant); overflow: hidden; }
.pp-logo img { width: 26px; height: 26px; }
.pp-card-id { flex: 1; min-width: 0; }
.pp-card-id strong { display: block; font-size: var(--font-size-base); font-weight: var(--md-type-weight-bold); }
.pp-url {
  display: flex; align-items: center; gap: 5px; width: 100%; margin-top: 2px;
  padding: 2px 6px; margin-left: -6px; border: 0; border-radius: var(--md-shape-small); background: transparent;
  color: var(--md-on-surface-variant); font: inherit; text-align: left; cursor: pointer;
  transition: background var(--duration-short) var(--ease-out), color var(--duration-short) var(--ease-out);
}
/* Host and path on separate lines, each clipped on its own.
   These URLs differ only in their tail — /stdio-provider/opencode-free and
   /stdio-provider/deepseek-web share a host and a prefix — so a single clipped line made two
   different providers look identical. Breaking anywhere (`break-all`) instead split words down
   the middle, so the split is deliberate: the host is the first line, the path the second, and
   neither is ever broken mid-token. */
.pp-url code { display: flex; flex-direction: column; min-width: 0; font-size: 12px; line-height: 1.35; }
.pp-url-host, .pp-url-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pp-url-path { opacity: .85; }
.pp-url svg { flex: none; opacity: 0; transition: opacity var(--duration-short) var(--ease-out); }
@media (hover: hover) {
  .pp-url:hover { background: var(--md-surface-container-high); color: var(--md-on-surface); }
  .pp-url:hover svg { opacity: .7; }
}
/* Keyboard focus has to see the affordance too, not just a mouse. */
.pp-url:focus-visible { background: var(--md-surface-container-high); color: var(--md-on-surface); outline: 2px solid var(--md-primary); outline-offset: 1px; }
.pp-url:focus-visible svg { opacity: .7; }
.pp-url.empty { cursor: default; color: var(--md-outline); }
.pp-card-badges { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
.pp-badge { font-size: var(--font-size-xs); font-weight: var(--md-type-weight-bold); padding: 3px 9px; border-radius: var(--md-shape-full); background: var(--md-surface-container-highest); color: var(--md-on-surface-variant); font-variant-numeric: tabular-nums; }
.pp-badge.primary { background: var(--md-primary-container); color: var(--md-on-primary-container); }

.pp-card-status { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.pp-meta { font-size: 12px; color: var(--md-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.pp-meta.err { color: var(--md-error); }

/* A fixed two-row preview box, so every card in a grid has the same height and their action
   buttons line up. The height alone was not enough: a card with long model names wrapped to a
   third row and the fixed height sliced that row in half. Capping a chip at a third of the
   width guarantees three per row, and five chips plus the overflow badge is exactly two rows —
   the box can no longer overflow, so nothing is ever cut. */
.pp-chips { display: flex; flex-wrap: wrap; align-content: flex-start; gap: 6px; height: 78px; overflow: hidden; }
.pp-chip { font-size: var(--font-size-xs); line-height: 15px; padding: 3px 9px; border-radius: var(--md-shape-full); background: var(--md-surface-container-high); color: var(--md-on-surface-variant); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pp-chip.more, .pp-chip.empty { background: transparent; border: 1px dashed var(--md-outline-variant); }

.pp-card-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: auto; }

.pp-empty { display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 40px 16px; color: var(--md-on-surface-variant); border: 1px dashed var(--md-outline-variant); border-radius: var(--md-shape-large-increased); }

@media (max-width: 640px) {
  .pp-grid { grid-template-columns: 1fr; }
  .pp-cards { grid-template-columns: 1fr; }
}
</style>
