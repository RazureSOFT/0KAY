<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { i18n } from '@0kay/host'

// The intent ledger, shown as it is being written.
//
// The gate is only credible if the user can watch it work: what the agent thinks
// the request is, how it plans to get there, and how far it has actually got.
// The percentage is the derived one — the same number the gate computes — not
// whatever the model last typed into a progress bar.
//
// It is also editable. The list is a record of what was asked for, and a record
// that cannot be corrected is a claim: a reviewer's invented row, or a
// description that names the wrong thing, would otherwise be counted against the
// turn for good. Editing replaces the rows; the percentage is recomputed from
// them, never typed.

export interface IntentRow {
  id: string
  description: string
  method?: string
  status: 'pending' | 'in_progress' | 'done' | 'blocked'
  evidence?: string
  source?: string
}

const props = defineProps<{
  intents: IntentRow[]
  rate: number
  approach?: string
  review?: { status?: string; actual_completion?: string; fix_feedback?: string; missing_intents?: string[]; audit?: string; source?: string } | null
  /**
   * Absent means read-only. The panel passes it when the ledger belongs to a
   * task this executor can still address; a review-only strip in the transcript
   * has nothing to save to.
   */
  canEdit?: boolean
  saving?: boolean
}>()

const emit = defineEmits<{
  save: [rows: IntentRow[], approach: string]
}>()

const t = (key: string, params?: Record<string, unknown>) => i18n.global.t(key, params || {})
const open = ref(true)

const done = computed(() => props.intents.filter((row) => row.status === 'done').length)
const statusLabel = (status: string) => t(`agent.page.intentStatus.${status}`)
const rateClass = computed(() => {
  if (props.rate >= 100) return 'full'
  if (props.rate >= 50) return 'half'
  return 'low'
})
const rejected = computed(() => props.review?.status === 'reject')
/**
 * Who turned the claim down. A plugin refusal is workspace policy and names
 * itself; a reviewer rejection is another model's judgement. Showing both under
 * one label would make a house rule look like an opinion.
 */
const rejectSource = computed(() => {
  const source = String(props.review?.source || '')
  if (source === 'plugin') return t('agent.page.intentFromPlugin')
  if (source === 'intent_rules') return t('agent.page.intentFromLedger')
  return t('agent.page.intentFromReviewer')
})

/**
 * The draft, while the list is being edited.
 *
 * A copy rather than a live binding: cancelling has to put every row back, and
 * writing straight into the props would show half-finished edits in the header
 * count and meter before they were saved.
 */
const editing = ref(false)
const draft = ref<IntentRow[]>([])
const draftApproach = ref('')

function beginEdit() {
  draft.value = props.intents.map((row) => ({ ...row }))
  draftApproach.value = props.approach || ''
  editing.value = true
  open.value = true
}
function cancelEdit() {
  editing.value = false
  draft.value = []
  draftApproach.value = ''
}
/** Ids are what a row is addressed by on the next save, so a new row needs one that is free. */
function nextDraftId(): string {
  const taken = new Set(draft.value.map((row) => row.id))
  for (let i = draft.value.length + 1; ; i += 1) {
    const id = `u${i}`
    if (!taken.has(id)) return id
  }
}
function addRow() {
  draft.value.push({ id: nextDraftId(), description: '', status: 'pending', source: 'user' })
}
function removeRow(index: number) {
  draft.value.splice(index, 1)
}
const draftRate = computed(() => {
  const rows = draft.value.filter((row) => row.description.trim())
  if (!rows.length) return 0
  const score = rows.reduce((sum, row) => sum + (row.status === 'done' ? 1 : row.status === 'in_progress' ? 0.5 : 0), 0)
  return Math.round((score / rows.length) * 100)
})
const canSave = computed(() => !props.saving && draft.value.some((row) => row.description.trim()))
function save() {
  const rows = draft.value
    .filter((row) => row.description.trim())
    .map((row) => ({ ...row, description: row.description.trim() }))
  emit('save', rows, draftApproach.value.trim())
}

// A save that lands re-renders the list from the server, so the draft is stale
// the moment it is accepted. Leaving edit mode here rather than in the parent
// keeps the two views from disagreeing for a tick.
watch(() => props.saving, (now, before) => {
  if (before && !now && editing.value) cancelEdit()
})
</script>

<template>
  <section v-if="intents.length || review || editing" class="intent-strip" :class="rateClass">
    <header class="intent-head" @click="open = !open">
      <span class="intent-chevron" :class="{ open }" aria-hidden="true">▸</span>
      <strong>{{ t('agent.page.intentTitle') }}</strong>
      <span class="intent-count" v-if="editing">{{ draft.filter(r => r.description.trim()).length }}</span>
      <span class="intent-count" v-else>{{ done }}/{{ intents.length }}</span>
      <div class="intent-meter" :aria-label="`${editing ? draftRate : rate}%`">
        <i :style="{ width: `${Math.max(0, Math.min(100, editing ? draftRate : rate))}%` }" />
      </div>
      <span class="intent-rate">{{ editing ? draftRate : rate }}%</span>
      <span
        v-if="review && !editing"
        class="intent-verdict"
        :class="rejected ? 'reject' : 'pass'"
        :title="review.audit || ''"
      >{{ rejected ? (review?.source === 'plugin' ? t('agent.page.intentBlocked') : t('agent.page.intentRejected')) : t('agent.page.intentPassed') }}</span>
      <button
        v-if="canEdit && !editing"
        type="button"
        class="intent-edit-btn md-state-layer"
        :title="t('agent.page.intentEdit')"
        :aria-label="t('agent.page.intentEdit')"
        @click.stop="beginEdit"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 6l4 4" stroke="currentColor" stroke-width="1.8"/></svg>
      </button>
    </header>

    <div v-if="open" class="intent-body">
      <!-- Read-only: what the ledger says. -->
      <template v-if="!editing">
        <p v-if="approach" class="intent-approach"><span>{{ t('agent.page.intentApproach') }}</span>{{ approach }}</p>
        <ul class="intent-list">
          <li v-for="row in intents" :key="row.id" :class="row.status">
            <span class="intent-dot" aria-hidden="true" />
            <span class="intent-id">{{ row.id }}</span>
            <span class="intent-desc">{{ row.description }}</span>
            <span class="intent-status">{{ statusLabel(row.status) }}</span>
            <small v-if="row.method" class="intent-method">{{ row.method }}</small>
            <small v-if="row.evidence" class="intent-evidence">{{ row.evidence }}</small>
            <span v-if="row.source === 'reviewer'" class="intent-source">{{ t('agent.page.intentFromReviewer') }}</span>
          </li>
        </ul>
        <div v-if="review && rejected" class="intent-feedback">
          <strong>{{ t('agent.page.intentFeedback') }}<span class="intent-feedback-source">{{ rejectSource }}</span></strong>
          <p>{{ review.fix_feedback }}</p>
          <ul v-if="review.missing_intents?.length">
            <li v-for="item in review.missing_intents" :key="item">{{ item }}</li>
          </ul>
        </div>
      </template>

      <!-- Editing: the same rows, addressable. -->
      <template v-else>
        <label class="intent-field">
          <span class="intent-field-label">{{ t('agent.page.intentApproach') }}</span>
          <input v-model="draftApproach" type="text" class="intent-input" :placeholder="t('agent.page.intentApproachPlaceholder')" />
        </label>
        <ul class="intent-list editing">
          <li v-for="(row, index) in draft" :key="row.id" :class="row.status">
            <span class="intent-id">{{ row.id }}</span>
            <input v-model="row.description" type="text" class="intent-input grow" :placeholder="t('agent.page.intentDescriptionPlaceholder')" :aria-label="t('agent.page.intentDescription')" />
            <select v-model="row.status" class="intent-select" :aria-label="t('agent.page.intentStatusLabel')">
              <option value="pending">{{ statusLabel('pending') }}</option>
              <option value="in_progress">{{ statusLabel('in_progress') }}</option>
              <option value="done">{{ statusLabel('done') }}</option>
              <option value="blocked">{{ statusLabel('blocked') }}</option>
            </select>
            <button type="button" class="intent-row-btn danger" :title="t('agent.page.delete')" :aria-label="t('agent.page.delete')" @click="removeRow(index)">✕</button>
          </li>
        </ul>
        <p v-if="!draft.length" class="intent-empty-hint">{{ t('agent.page.intentEmptyDraft') }}</p>
        <div class="intent-actions">
          <button type="button" class="intent-action md-state-layer" @click="addRow">{{ t('agent.page.intentAddRow') }}</button>
          <span class="intent-spacer" />
          <button type="button" class="intent-action md-state-layer" :disabled="saving" @click="cancelEdit">{{ t('agent.page.cancel') }}</button>
          <button type="button" class="intent-action primary md-state-layer" :disabled="!canSave" @click="save">{{ saving ? t('agent.page.intentSaving') : t('agent.page.save') }}</button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.intent-strip{margin:6px 0 10px;border-radius:var(--md-shape-medium);background:var(--md-surface-container-low);overflow:hidden;border:1px solid transparent}
.intent-strip.low{border-color:color-mix(in srgb,var(--md-error,#b3261e) 20%,transparent)}
.intent-head{display:flex;align-items:center;gap:8px;padding:7px 11px;cursor:pointer;font-size:var(--md-type-label-medium-size);color:var(--md-on-surface-variant)}
.intent-head strong{font-weight: 500;color:var(--md-on-surface);letter-spacing:.01em}
.intent-chevron{display:inline-block;transition:transform .15s;font-size:var(--md-type-label-small-size)}
.intent-chevron.open{transform:rotate(90deg)}
.intent-count{font-family:var(--code-font);font-size:var(--md-type-label-small-size);opacity:.85}
.intent-meter{flex:1;min-width:48px;height:4px;border-radius:var(--md-shape-full);background:var(--md-surface-container-high);overflow:hidden}
.intent-meter i{display:block;height:100%;border-radius:var(--md-shape-full);background:var(--md-primary);transition:width .35s ease}
.intent-strip.full .intent-meter i{background:var(--md-success,#2e7d32)}
.intent-rate{font-family:var(--code-font);font-size:var(--md-type-label-small-size);font-weight: 500;color:var(--md-on-surface);min-width:32px;text-align:right}
.intent-verdict{padding:2px 8px;border-radius:var(--md-shape-full);font-size:var(--md-type-label-small-size);font-weight: 500;letter-spacing:.02em}
.intent-verdict.pass{background:color-mix(in srgb,var(--md-success,#2e7d32) 16%,transparent);color:var(--md-success,#2e7d32)}
.intent-verdict.reject{background:color-mix(in srgb,var(--md-error,#b3261e) 14%,transparent);color:var(--md-error,#b3261e)}
.intent-edit-btn{flex:none;width:24px;height:24px;display:grid;place-items:center;border:0;border-radius:var(--md-shape-small);background:transparent;color:var(--md-on-surface-variant);cursor:pointer}
.intent-edit-btn:hover{background:var(--md-surface-container-high);color:var(--md-on-surface)}
.intent-body{padding:2px 11px 10px}
.intent-approach{margin:0 0 8px;font-size:var(--md-type-label-medium-size);line-height:1.55;color:var(--md-on-surface-variant)}
.intent-approach span{font-weight: 500;color:var(--md-on-surface);margin-right:6px}
.intent-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:3px}
.intent-list li{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;padding:4px 0;font-size:var(--md-type-label-medium-size);line-height:1.5}
.intent-list.editing li{align-items:center;flex-wrap:nowrap;gap:6px}
.intent-dot{width:7px;height:7px;border-radius:var(--md-shape-full);flex:none;background:var(--md-outline);align-self:center}
.intent-list li.done .intent-dot{background:var(--md-success,#2e7d32)}
.intent-list li.in_progress .intent-dot{background:var(--md-primary)}
.intent-list li.blocked .intent-dot{background:var(--md-error,#b3261e)}
.intent-list li.pending .intent-dot{background:var(--md-outline-variant,var(--md-outline))}
.intent-id{font-family:var(--code-font);font-size:var(--md-type-label-small-size);opacity:.6}
.intent-desc{flex:1;min-width:140px;color:var(--md-on-surface)}
.intent-list li.done .intent-desc{color:var(--md-on-surface-variant)}
.intent-status{font-size:var(--md-type-label-small-size);font-weight: 500;letter-spacing:.02em;padding:1px 7px;border-radius:var(--md-shape-full);background:var(--md-surface-container-high);color:var(--md-on-surface-variant)}
.intent-list li.done .intent-status{background:color-mix(in srgb,var(--md-success,#2e7d32) 15%,transparent);color:var(--md-success,#2e7d32)}
.intent-list li.blocked .intent-status{background:color-mix(in srgb,var(--md-error,#b3261e) 13%,transparent);color:var(--md-error,#b3261e)}
.intent-method,.intent-evidence{flex-basis:100%;font-size:var(--md-type-label-small-size);color:var(--md-on-surface-variant);padding-left:14px}
.intent-evidence{font-family:var(--code-font);opacity:.8}
.intent-source{font-size:var(--md-type-label-small-size);font-weight: 500;color:var(--md-primary)}
.intent-feedback{margin-top:8px;padding:8px 10px;border-radius: var(--md-shape-medium);background:color-mix(in srgb,var(--md-error,#b3261e) 8%,transparent);font-size:var(--md-type-label-medium-size);line-height:1.55}
.intent-feedback strong{display:block;margin-bottom:3px;color:var(--md-error,#b3261e);font-size:var(--md-type-label-medium-size);letter-spacing:.02em}
.intent-feedback-source{margin-left:8px;padding:1px 7px;border-radius:var(--md-shape-full);font-weight: 500;font-size:var(--md-type-label-small-size);letter-spacing:0;background:color-mix(in srgb,var(--md-error,#b3261e) 14%,transparent);opacity:.85}
.intent-feedback p{margin:0}
.intent-feedback ul{margin:6px 0 0;padding-left:18px;color:var(--md-on-surface-variant)}
/* Editing controls: one line each, 40px tall, so a row is a target and not a
 * table cell. `min-height` on the row rather than the input keeps the delete
 * button aligned with the field it deletes. */
.intent-list.editing li{min-height:36px}
.intent-input{min-width:0;height:30px;padding:0 8px;border:1px solid var(--md-outline-variant);border-radius:var(--md-shape-small);background:var(--md-surface);color:var(--md-on-surface);font:inherit;font-size:var(--md-type-label-medium-size)}
.intent-input.grow{flex:1}
.intent-input:focus{outline:none;border-color:var(--md-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--md-primary) 20%,transparent)}
.intent-select{flex:none;height:30px;padding:0 6px;border:1px solid var(--md-outline-variant);border-radius:var(--md-shape-small);background:var(--md-surface);color:var(--md-on-surface);font:inherit;font-size:var(--md-type-label-medium-size)}
.intent-row-btn{flex:none;width:26px;height:26px;display:grid;place-items:center;border:0;border-radius:var(--md-shape-small);background:transparent;color:var(--md-on-surface-variant);cursor:pointer;font-size:var(--md-type-label-medium-size)}
.intent-row-btn.danger:hover{background:color-mix(in srgb,var(--md-error,#b3261e) 14%,transparent);color:var(--md-error,#b3261e)}
.intent-field{display:flex;flex-direction:column;gap:4px;margin:0 0 9px}
.intent-field-label{font-size:var(--md-type-label-small-size);font-weight: 500;color:var(--md-on-surface-variant)}
.intent-empty-hint{margin:2px 0 6px;font-size:var(--md-type-label-medium-size);color:var(--md-on-surface-variant)}
.intent-actions{display:flex;align-items:center;gap:6px;margin-top:9px}
.intent-spacer{flex:1}
.intent-action{height:30px;padding:0 12px;border:1px solid var(--md-outline-variant);border-radius:var(--md-shape-full);background:transparent;color:var(--md-on-surface);font:inherit;font-size:var(--md-type-label-medium-size);font-weight: 500;cursor:pointer}
.intent-action:hover:not(:disabled){background:var(--md-surface-container-high)}
.intent-action.primary{border-color:transparent;background:var(--md-primary);color:var(--md-on-primary)}
.intent-action.primary:hover:not(:disabled){background:color-mix(in srgb,var(--md-primary) 88%,#000)}
.intent-action:disabled{opacity:.4;cursor:default}
</style>
