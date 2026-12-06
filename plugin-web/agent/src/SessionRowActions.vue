<script setup lang="ts">
/**
 * One row's actions: fork, move to a workspace, delete.
 *
 * The move action used to be a native `<select>` of workspaces, and the strip it lived in
 * was `position: absolute` in the row's top-right corner. Two separate faults came out of
 * that:
 *
 *  - The host themes every `#app select` at `min-height: 52px; padding: 0 44px 0 16px`
 *    with id specificity, so the row's own 24px rule lost. The select painted as a 52px
 *    white pill overflowing a 44px row, its label squeezed down to a single character.
 *  - Because the strip floated over the row instead of sitting in it, it covered the
 *    session title and the timestamp underneath.
 *
 * So the actions are one menu button in the row's normal flow — 24px wide, always
 * visible, never overlapping — and the menu itself is teleported to the body because
 * `.session-list` scrolls (`overflow-y: auto`) and would clip a menu positioned inside
 * the row.
 *
 * Always visible rather than revealed on hover, for two reasons: hiding it made delete
 * look absent on a touch screen, and a control that appears on hover reflows the title it
 * appears next to.
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { i18n } from '@0kay/host'
import type { WorkspaceRow } from './composables/useSessionList'

defineProps<{
  workspaces: WorkspaceRow[]
  disabled?: boolean
}>()

const emit = defineEmits<{
  (event: 'fork'): void
  (event: 'move', workspaceId: string): void
  (event: 'delete'): void
}>()

const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named ?? {})

const open = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const pos = ref<Record<string, string>>({})

/**
 * Anchor the menu to the trigger, right-aligned to it, and flip above when the space
 * below is too small. Measured from the panel once it exists: guessing the height from the
 * workspace count is wrong as soon as a title wraps, and a menu placed on a guess lands
 * off-screen.
 */
function place() {
  const rect = trigger.value?.getBoundingClientRect()
  if (!rect) return
  const width = Math.min(232, window.innerWidth - 16)
  const height = panel.value?.offsetHeight || 0
  const below = window.innerHeight - rect.bottom
  const up = height > 0 && below < height + 12 && rect.top > below
  pos.value = {
    left: `${Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))}px`,
    width: `${width}px`,
    ...(up ? { bottom: `${window.innerHeight - rect.top + 6}px` } : { top: `${rect.bottom + 6}px` }),
  }
}

async function toggle() {
  if (open.value) { close(true); return }
  open.value = true
  place()
  await nextTick()
  place()
  panel.value?.querySelector<HTMLElement>('button.row-menu-item')?.focus()
}

function close(restore = false) {
  open.value = false
  if (restore) trigger.value?.focus()
}

function run(action: 'fork' | 'delete') {
  open.value = false
  // Vue cannot narrow a union against an overloaded emit signature, so the two are
  // dispatched explicitly rather than `emit(action)`.
  if (action === 'fork') emit('fork')
  else emit('delete')
}

function move(workspaceId: string) {
  open.value = false
  emit('move', workspaceId)
}

function outside(event: PointerEvent) {
  const target = event.target as Node
  if (!trigger.value?.contains(target) && !panel.value?.contains(target)) open.value = false
}

function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !open.value) return
  event.preventDefault()
  close(true)
}

/**
 * Follow the trigger while the page scrolls.
 *
 * A `position: fixed` menu does not move with the page, so scrolling the session list
 * under an open menu would leave it pointing at a different row.
 */
function onScroll(event: Event) {
  if (!open.value) return
  const target = event.target as Node | null
  if (target && panel.value?.contains(target)) return
  place()
}

onMounted(() => {
  document.addEventListener('pointerdown', outside, true)
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', place)
  window.addEventListener('scroll', onScroll, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', place)
  window.removeEventListener('scroll', onScroll, true)
})
</script>

<template>
  <!-- One root element on purpose: with two (the trigger and the teleported menu) Vue
       treats this as a fragment and the parent's scope id is not applied, which would
       silently drop the row's layout rule. A Teleport nested here renders nothing in
       place. -->
  <span class="row-actions">
    <button
      ref="trigger"
      type="button"
      class="row-actions-trigger"
      :disabled="disabled"
      :title="t('agent.page.sessionActions')"
      :aria-label="t('agent.page.sessionActions')"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click.stop="toggle"
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="5.5" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="18.5" r="1.6" fill="currentColor"/></svg>
    </button>
    <Teleport to="body">
      <Transition name="row-menu">
        <section v-if="open" ref="panel" class="row-menu" :style="pos" role="menu" :aria-label="t('agent.page.sessionActions')">
          <button type="button" class="row-menu-item" role="menuitem" @click="run('fork')">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="6" cy="6" r="2.4" stroke="currentColor" stroke-width="1.7"/><circle cx="6" cy="18" r="2.4" stroke="currentColor" stroke-width="1.7"/><circle cx="18" cy="8" r="2.4" stroke="currentColor" stroke-width="1.7"/><path d="M6 8.4v7.2M18 10.4c0 2.4-2 4.3-4.4 4.3H8.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
            {{ t('agent.page.forkSession') }}
          </button>
          <p class="row-menu-head">{{ t('agent.page.moveToWorkspace') }}</p>
          <button
            v-for="workspace in workspaces"
            :key="workspace.id"
            type="button"
            class="row-menu-item"
            role="menuitem"
            :title="workspace.path"
            @click="move(workspace.id)"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 8a2 2 0 0 1 2-2h3.6l1.8 2H19a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
            <span class="row-menu-name">{{ workspace.title }}</span>
            <i v-if="workspace.exists === false" class="row-menu-missing" :title="t('agent.page.missingDirectory')">!</i>
          </button>
          <p v-if="!workspaces.length" class="row-menu-empty">{{ t('agent.page.noWorkspaces') }}</p>
          <button type="button" class="row-menu-item danger" role="menuitem" @click="run('delete')">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M8 7l1 12h6l1-12" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
            {{ t('agent.page.deleteSession') }}
          </button>
        </section>
      </Transition>
    </Teleport>
  </span>
</template>

<style scoped>
/* The trigger sits in the row's flow; the row decides how it is laid out. Only the
   control's own box and its states belong here. */
.row-actions {
  display: inline-flex;
  align-items: center;
  flex: none;
}

.row-actions-trigger {
  position: relative;
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--md-shape-full);
  background: transparent;
  color: var(--md-on-surface-variant);
  /* Muted at rest so a column of nine rows does not read as nine toolbars, full strength on
     hover and while open. Never hidden: `display:none` would take it out of reach on a
     touch screen, and revealing it would reflow the title beside it. */
  opacity: .55;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: opacity 140ms var(--ease-out), background-color 140ms var(--ease-out), color 140ms var(--ease-out);
}
/* The drawn box stays 24px so it fits the row; the touch target is the 44px floor. */
.row-actions-trigger::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  width: 44px;
  height: 44px;
  transform: translate(-50%, -50%);
}
.row-actions-trigger:hover:not(:disabled),
.row-actions-trigger:focus-visible,
.row-actions-trigger[aria-expanded='true'] {
  opacity: 1;
  background: var(--md-surface-container-high);
  color: var(--md-on-surface);
}
.row-actions-trigger[aria-expanded='true'] {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}
.row-actions-trigger:disabled { opacity: .35; cursor: default }

/* Teleported to the body, so nothing here can be keyed off a row selector. */
.row-menu {
  position: fixed;
  z-index: var(--z-popover, 5000);
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 5px;
  overflow: auto;
  max-height: 320px;
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--md-shape-large);
  background: var(--md-surface-container-lowest);
  color: var(--md-on-surface);
  box-shadow: 0 10px 28px #16244024;
}
.row-menu-head {
  margin: 0;
  padding: 7px 9px 4px;
  font: var(--md-type-label-small-font);
  color: var(--md-on-surface-variant);
  letter-spacing: .02em;
}
.row-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--md-shape-small);
  background: transparent;
  color: inherit;
  font: var(--md-type-body-small-font);
  text-align: left;
  cursor: pointer;
}
.row-menu-item :deep(svg) { flex: none }
.row-menu-item:hover:not(:disabled), .row-menu-item:focus-visible {
  background: var(--md-surface-container-high);
  outline: none;
}
.row-menu-item.danger { color: var(--md-error) }
.row-menu-item.danger:hover:not(:disabled), .row-menu-item.danger:focus-visible {
  background: color-mix(in srgb, var(--md-error) 12%, transparent);
}
.row-menu-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.row-menu-missing { flex: none; font-style: normal; font-weight: var(--md-type-weight-medium); color: var(--md-error) }
.row-menu-empty { margin: 0; padding: 4px 9px 8px; font: var(--md-type-label-small-font); color: var(--md-on-surface-variant) }

.row-menu-enter-active { transition: opacity var(--spring-effects), transform var(--spring-spatial) }
.row-menu-leave-active { transition: opacity 100ms var(--ease-out) }
.row-menu-enter-from, .row-menu-leave-to { opacity: 0; transform: translateY(-4px) }
@media (prefers-reduced-motion: reduce) {
  .row-menu-enter-active, .row-menu-leave-active { transition-duration: 1ms }
  .row-menu-enter-from, .row-menu-leave-to { transform: none }
}
</style>
