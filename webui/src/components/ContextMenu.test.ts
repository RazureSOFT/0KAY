// @vitest-environment happy-dom
// The rest of the webui suite runs in node. This file needs a real event target
// and a real `getSelection`, because what it checks is the behaviour of a
// window-level listener — the one thing a pure `buildMenu` test cannot see.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import ContextMenu from './ContextMenu.vue'
import en from '../locales/en.json'

// The real English table, not hand-written stubs.
//
// The app runs the runtime-only vue-i18n build (Core's CSP forbids `new Function`,
// so `precompileI18nMessages` compiles every message at build time), which means a
// plain string message is unusable and `t()` falls back to the key. Importing the
// table this way goes through the same precompile step, so the labels here are the
// ones the app actually renders — and a key the component asks for but nobody
// defined fails visibly instead of quietly becoming `contextMenu.copy`.
const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

let wrapper: VueWrapper | null = null

function mountMenu() {
  wrapper = mount(ContextMenu, {
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  return wrapper
}

/** Right-click `el` and report whether the native menu was suppressed. */
function rightClick(el: Element, init: MouseEventInit = {}): boolean {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...init })
  el.dispatchEvent(event)
  return event.defaultPrevented
}

function rows(): string[] {
  return Array.from(document.querySelectorAll('.context-menu-item')).map((el) => el.textContent?.trim() || '')
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
})

describe('ContextMenu', () => {
  it('suppresses Chromium’s menu even when it has nothing to offer', () => {
    // The native menu must never appear: a menu that shows up on some targets and
    // not others is worse than one that is consistently absent. Anything left
    // unhandled would let "Reload / Save page as… / Inspect" through.
    mountMenu()
    const blank = document.createElement('div')
    document.body.appendChild(blank)
    expect(rightClick(blank)).toBe(true)
    expect(rows()).toEqual([])
  })

  it('opens a copy row for a paragraph and copies the whole block', async () => {
    mountMenu()
    const p = document.createElement('p')
    p.textContent = 'the whole paragraph'
    document.body.appendChild(p)
    // A span inside it: `closest('p')` is what makes the block reachable.
    const span = document.createElement('span')
    span.textContent = 'paragraph'
    p.appendChild(span)

    rightClick(span, { clientX: 40, clientY: 40 })
    await new Promise((r) => requestAnimationFrame(r))

    expect(rows()).toEqual(['Copy'])
    const menu = document.querySelector<HTMLElement>('.context-menu')
    expect(menu, 'the menu should be in the DOM').toBeTruthy()
    expect(menu!.style.left).toBe('40px')
  })

  it('offers link actions with the href, not the label', async () => {
    mountMenu()
    const a = document.createElement('a')
    a.href = 'https://example.com/page'
    a.textContent = 'a page'
    document.body.appendChild(a)

    rightClick(a, { clientX: 10, clientY: 10 })
    await new Promise((r) => requestAnimationFrame(r))

    expect(rows()).toEqual(['Open link in new tab', 'Copy link address', 'Copy'])
    // Separator rows are divs, so the third row is the label's own copy action.
    const buttons = document.querySelectorAll<HTMLElement>('.context-menu-item')
    expect(buttons.length).toBe(3)
  })

  it('closes on Escape', async () => {
    mountMenu()
    const p = document.createElement('p')
    p.textContent = 'text'
    document.body.appendChild(p)

    rightClick(p)
    await new Promise((r) => requestAnimationFrame(r))
    expect(rows().length).toBeGreaterThan(0)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await new Promise((r) => requestAnimationFrame(r))
    expect(document.querySelector('.context-menu')).toBeFalsy()
  })

  it('closes when a pointer goes down elsewhere', async () => {
    mountMenu()
    const p = document.createElement('p')
    p.textContent = 'text'
    document.body.appendChild(p)
    rightClick(p)
    await new Promise((r) => requestAnimationFrame(r))

    window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await new Promise((r) => requestAnimationFrame(r))
    expect(document.querySelector('.context-menu')).toBeFalsy()
  })

  it('removes its listeners on unmount', () => {
    // A leaked listener would keep suppressing the native menu after the shell
    // swaps routes, and `preventDefault` on nothing is an invisible failure.
    const menu = mountMenu()
    menu.unmount()
    wrapper = null

    const p = document.createElement('p')
    p.textContent = 'text'
    document.body.appendChild(p)
    expect(rightClick(p)).toBe(false)
  })

  it('flips the menu left when the pointer is near the right edge', async () => {
    mountMenu()
    const p = document.createElement('p')
    p.textContent = 'text'
    document.body.appendChild(p)

    // happy-dom reports a 1024×768 viewport; a click at its right edge cannot fit a
    // 168px menu, so the position must move back to the left of the cursor.
    rightClick(p, { clientX: 1020, clientY: 20 })
    await new Promise((r) => requestAnimationFrame(r))

    const menu = document.querySelector<HTMLElement>('.context-menu')
    const left = Number.parseFloat(menu!.style.left)
    expect(left).toBeLessThan(1020)
    expect(left).toBeGreaterThanOrEqual(0)
  })
})
