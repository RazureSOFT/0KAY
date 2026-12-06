<script setup lang="ts">
/**
 * The app's own right-click menu.
 *
 * Until now nothing handled `contextmenu`, so inside Electron the page showed
 * Chromium's menu: Reload, Back, Save page as…, Print…, Inspect. In a desktop app
 * that is browser chrome, and on a chat transcript the useful rows (copy this text,
 * open this link) were buried among a dozen that do not apply.
 *
 * Four decisions worth knowing:
 *
 *  1. **The native menu is always suppressed**, and this menu is opened instead —
 *     including when the item list is empty, in which case nothing is shown at all.
 *     Suppressing conditionally would mean the native menu flashes on some targets
 *     and not others.
 *  2. **Paste and select-all go through `document.execCommand`.** Clipboard read is
 *     gated on user activation and focus, and an Electron renderer without a
 *     permission handler would get an empty read. The deprecated command is the one
 *     that actually works inside an input, and it is deprecated only because
 *     browsers prefer the async API for whole-page copies — not for this.
 *  3. **The menu is teleported to `body`.** Several panels in this app are scroll
 *     containers with their own stacking context; a menu rendered inside one is
 *     clipped by it. Teleport plus a fixed position sidesteps both.
 *  4. **Right-clicking inside an iframe cannot reach this document.** Plugin pages
 *     served as iframes still show the native menu; the host page cannot intercept
 *     events from a cross-document frame. Only same-document surfaces are covered
 *     here. (`PatchPage` iframes are the remaining gap.)
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { buildMenu, placeMenu, type MenuItem, type MenuTarget } from '../composables/contextMenu'

const { t } = useI18n()

const open = ref(false)
const point = ref({ x: 0, y: 0 })
const items = ref<MenuItem[]>([])
const menuEl = ref<HTMLElement | null>(null)
/** The element that was right-clicked, so paste/select-all know where to act. */
let targetEl: HTMLElement | null = null

const style = computed(() => ({ left: `${point.value.x}px`, top: `${point.value.y}px` }))

/**
 * What is under the cursor, in the terms `buildMenu` understands.
 *
 * `closest` is walked from the event target upward, because the thing a user right-
 * clicks is almost always a span inside an `<a>` or inside the bubble, not the `<a>`
 * or the bubble itself.
 */
function describeTarget(event: MouseEvent): MenuTarget {
  const el = event.target as HTMLElement | null
  const selected = liveSelection(el)
  const editable = el?.closest('input, textarea, [contenteditable="true"], [contenteditable=""]') as HTMLElement | null

  const link = el?.closest('a[href]') as HTMLAnchorElement | null
  if (link && !selected) {
    return { kind: 'link', href: link.href, text: link.textContent?.trim() || '' }
  }

  const image = el?.closest('img') as HTMLImageElement | null
  if (image && !selected) {
    return { kind: 'image', src: image.currentSrc || image.src, alt: image.alt || '' }
  }

  if (selected.trim()) {
    return { kind: 'selection', text: selected, inEditable: !!editable }
  }

  if (editable) {
    const input = editable as HTMLInputElement | HTMLTextAreaElement
    let current = ''
    let isReadOnly = false
    if (input.tagName === 'INPUT' || input.tagName === 'TEXTAREA') {
      const start = input.selectionStart ?? 0
      const end = input.selectionEnd ?? 0
      current = input.value.slice(Math.min(start, end), Math.max(start, end))
      isReadOnly = input.readOnly || input.disabled
    } else {
      isReadOnly = editable.getAttribute('contenteditable') === 'false'
    }
    return { kind: 'editable', text: input.value ?? '', selected: current, readOnly: isReadOnly }
  }

  return { kind: 'element', tag: el?.tagName?.toLowerCase() || '', text: '' }
}

/**
 * The selection text, but only when the selection is *here*.
 *
 * `window.getSelection()` is document-wide: it still holds whatever was selected
 * before, so a right-click on a different paragraph would otherwise be treated as a
 * selection and offer "copy" with text the user is not pointing at. The native menu
 * clears the selection in that case; `intersectsNode` is how we tell the two apart.
 * It is not deprecated — the replacement only covers ranges, not nodes.
 */
function liveSelection(el: HTMLElement | null): string {
  const selection = window.getSelection?.()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return ''
  const text = selection.toString()
  if (!text.trim()) return ''
  if (!el) return text
  const range = selection.getRangeAt(0)
  return range.intersectsNode(el) ? text : ''
}

/**
 * The nearest block of text worth copying, for a right-click with nothing selected.
 *
 * Only a fixed set of containers is considered. Walking further up would eventually
 * reach `.app-main` and "copy" the entire page, which is never what was meant; the
 * limit is what keeps the row honest.
 */
const TEXT_CONTAINERS = 'p, li, pre, blockquote, td, th, h1, h2, h3, h4, h5, h6, dd, dt, figcaption, [data-copy-block]'

function containerText(el: HTMLElement | null): string {
  const block = el?.closest(TEXT_CONTAINERS) as HTMLElement | null
  if (!block) return ''
  // `innerText` and not `textContent`: the latter loses the line breaks inside a
  // `<pre>` code block, so copying one would paste a single joined line.
  return (block.innerText || block.textContent || '').trim()
}

/** The embedded browser view owns its own navigation, so it gets the nav rows. */
function inBrowserView(el: HTMLElement | null): boolean {
  return !!el?.closest('.browser-viewport')
}

const canGoBack = ref(false)
const canGoForward = ref(false)

function onContextMenu(event: MouseEvent) {
  // Always suppress: a menu that appears only sometimes is worse than none.
  event.preventDefault()

  const el = event.target as HTMLElement | null
  targetEl = el
  const browser = inBrowserView(el)

  // The browser view's history buttons are in the plugin's toolbar, not here. Read
  // their disabled state so the rows agree with what the toolbar is offering.
  if (browser) {
    const panel = el?.closest('.browser-panel')
    const backBtn = panel?.querySelector('.browser-toolbar button[title]') as HTMLButtonElement | null
    canGoBack.value = !!backBtn && !backBtn.disabled
    const buttons = panel?.querySelectorAll('.browser-toolbar > button') || []
    canGoForward.value = !!buttons[1] && !(buttons[1] as HTMLButtonElement).disabled
  }

  const built = buildMenu(describeTarget(event), {
    inBrowserView: browser,
    canGoBack: canGoBack.value,
    canGoForward: canGoForward.value,
    containerText: containerText(el),
    labels: {
      copy: t('contextMenu.copy'),
      cut: t('contextMenu.cut'),
      paste: t('contextMenu.paste'),
      selectAll: t('contextMenu.selectAll'),
      copyLink: t('contextMenu.copyLink'),
      openLink: t('contextMenu.openLink'),
      copyImage: t('contextMenu.copyImage'),
      openImage: t('contextMenu.openImage'),
      saveImage: t('contextMenu.saveImage'),
      back: t('contextMenu.back'),
      forward: t('contextMenu.forward'),
      reload: t('contextMenu.reload'),
    },
  })

  if (!built.length) {
    close()
    return
  }

  items.value = built
  // Place at the pointer first, then correct once the menu has a measured size, so
  // it never appears half off-screen even for one frame.
  point.value = { x: event.clientX, y: event.clientY }
  open.value = true
  requestAnimationFrame(() => {
    const rect = menuEl.value?.getBoundingClientRect()
    if (!rect) return
    point.value = placeMenu(
      { x: event.clientX, y: event.clientY },
      { width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
    )
  })
}

function close() {
  open.value = false
  items.value = []
  targetEl = null
}

async function copyText(text: string | undefined): Promise<boolean> {
  if (!text) return false
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Clipboard write can be refused; a hidden textarea still works and is what the
    // old code path used. Falling back keeps copy functional in a locked-down page.
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(area)
      return ok
    } catch {
      return false
    }
  }
}

function focusEditable(el: HTMLElement | null) {
  if (!el) return
  el.focus()
}

function selectAllIn(el: HTMLElement | null) {
  if (!el) return
  const input = el as HTMLInputElement | HTMLTextAreaElement
  if (input.tagName === 'INPUT' || input.tagName === 'TEXTAREA') {
    input.select()
    return
  }
  const range = document.createRange()
  range.selectNodeContents(el)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

async function run(item: MenuItem) {
  if (item.disabled || item.menu === 'separator') return
  const el = targetEl
  const editable = el?.closest('input, textarea, [contenteditable="true"], [contenteditable=""]') as HTMLElement | null

  switch (item.id) {
    case 'copy':
      await copyText(item.copy)
      break
    case 'cut': {
      await copyText(item.copy)
      focusEditable(editable)
      // `execCommand('cut')` is the only way to make the deletion land in the field;
      // writing the clipboard alone leaves the text in place.
      document.execCommand('cut')
      break
    }
    case 'paste':
      focusEditable(editable)
      document.execCommand('paste')
      break
    case 'selectAll':
      selectAllIn(editable || el)
      break
    case 'openLink':
    case 'openImage':
      if (item.href) window.open(item.href, '_blank', 'noopener,noreferrer')
      break
    case 'saveImage':
      if (item.href) {
        const a = document.createElement('a')
        a.href = item.href
        a.download = item.href.split('/').pop()?.split('?')[0] || 'image'
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
      }
      break
    case 'copyLink':
    case 'copyImage':
      await copyText(item.copy)
      break
    case 'back':
    case 'forward':
    case 'reload': {
      const panel = el?.closest('.browser-panel')
      const buttons = panel?.querySelectorAll('.browser-toolbar > button')
      const index = item.id === 'back' ? 0 : item.id === 'forward' ? 1 : 2
      ;(buttons?.[index] as HTMLButtonElement | null)?.click()
      break
    }
  }
  close()
}

function onPointerDown(event: PointerEvent) {
  if (!open.value) return
  if (menuEl.value?.contains(event.target as Node)) return
  close()
}

function onKeyDown(event: KeyboardEvent) {
  if (!open.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

onMounted(() => {
  // Capture phase: the plugin pages install their own `@contextmenu.prevent` on
  // some elements, and a bubbling listener would never see those events.
  window.addEventListener('contextmenu', onContextMenu, true)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('blur', close)
  window.addEventListener('resize', close)
})

onBeforeUnmount(() => {
  window.removeEventListener('contextmenu', onContextMenu, true)
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('keydown', onKeyDown, true)
  window.removeEventListener('blur', close)
  window.removeEventListener('resize', close)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menuEl"
      class="context-menu"
      role="menu"
      :style="style"
      @contextmenu.prevent
    >
      <template v-for="item in items" :key="item.id">
        <div v-if="item.menu === 'separator'" class="context-menu-sep" role="separator" />
        <button
          v-else
          type="button"
          role="menuitem"
          class="context-menu-item"
          :class="{ 'is-disabled': item.disabled }"
          :disabled="item.disabled"
          @click="run(item)"
        >{{ item.label }}</button>
      </template>
    </div>
  </Teleport>
</template>

<style>
.context-menu {
  position: fixed;
  z-index: var(--z-popover, 5000);
  min-width: 168px;
  max-width: 280px;
  padding: var(--space-xs);
  border-radius: var(--md-shape-small);
  background: var(--md-surface-container-high, var(--md-surface, #fff));
  border: 1px solid var(--md-outline-variant, transparent);
  box-shadow: var(--shadow-3);
  display: flex;
  flex-direction: column;
  animation: context-menu-in 90ms ease-out;
}
@keyframes context-menu-in {
  from { opacity: 0; transform: scale(.97) }
  to { opacity: 1; transform: scale(1) }
}
@media (prefers-reduced-motion: reduce) {
  .context-menu { animation: none }
}
.context-menu-item {
  display: block;
  width: 100%;
  padding: 7px var(--space-md);
  border: 0;
  border-radius: var(--md-shape-xs);
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  font-size: var(--font-size-base);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.context-menu-item:hover:not(.is-disabled) {
  background: var(--md-surface-container-highest, var(--md-surface-container, #ece6f0));
}
.context-menu-item.is-disabled {
  color: var(--md-on-surface-variant);
  opacity: .45;
  cursor: default;
}
.context-menu-sep {
  height: 1px;
  margin: var(--space-xs) var(--space-xs);
  background: var(--md-outline-variant, transparent);
}
</style>
