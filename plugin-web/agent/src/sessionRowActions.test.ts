import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import SessionRowActions from './SessionRowActions.vue'

/**
 * The session row's action strip.
 *
 * It used to be `position: absolute; top: 6px; right: 6px` inside a 44px row, holding a
 * native `<select>` for "move to workspace". Two things went wrong and neither was
 * visible to a type checker:
 *
 *  - the host themes every `#app select` at `min-height: 52px` with id specificity, so the
 *    row's 24px rule lost and the select overflowed the row, its label cut to one glyph;
 *  - because the strip floated over the row, it painted on top of the session title.
 *
 * What replaced it is a single 24px menu button in the row's flow. These tests pin the
 * properties that make that true, in the source the build actually consumes.
 */
const here = resolve(__dirname, '..')
const css = readFileSync(resolve(here, 'src/styles/agents-page.css'), 'utf8')
const component = readFileSync(resolve(here, 'src/SessionRowActions.vue'), 'utf8')
const page = readFileSync(resolve(here, 'src/AgentsPage.vue'), 'utf8')

describe('the row actions sit in the row, not on top of it', () => {
  it('makes the row a flex line so the strip takes part in its layout', () => {
    const rule = css.match(/^\.session-row\{([^}]*)\}/m)
    expect(rule, '.session-row must still be declared').toBeTruthy()
    expect(rule![1]).toContain('display:flex')
    // The old absolute placement is what let the strip cover the title.
    expect(css).not.toMatch(/\.session-row \.row-actions\{[^}]*position:absolute/)
  })

  it('lets the card take the leftover width, so the trigger cannot push it out', () => {
    expect(css).toMatch(/\.session-row \.session-card\{[^}]*flex:1/)
  })

  it('does not hide the actions behind a hover any more', () => {
    // Hiding them took delete out of reach on a touch screen; the trigger is always
    // mounted now and only its opacity varies.
    const block = css.slice(css.indexOf('.session-row{display:flex'))
    expect(block.slice(0, block.indexOf('.ws-group{'))).not.toContain('display:none')
  })
})

describe('the move control is not a native select', () => {
  it('no longer renders a <select> in the row or the component', () => {
    // The host rule `#app select:not([multiple])` sets `min-height: 52px; padding: 0 44px
    // 0 16px` at (1,1,1). Nothing a plugin scopes can beat it, so a select here is
    // unstyleable — measured at 52px tall inside a 44px row.
    const markup = component.slice(component.indexOf('<template>'), component.indexOf('<style'))
    expect(markup).not.toContain('<select')
    expect(page).not.toMatch(/onMoveChange/)
  })

  it('offers every workspace as a menu item instead', () => {
    expect(component).toContain('v-for="workspace in workspaces"')
    expect(component).toContain("emit('move', workspaceId)")
    expect(component).toContain('aria-haspopup="menu"')
  })

  it('teleports the menu so a scrolling list cannot clip it', () => {
    // `.session-list` is `overflow-y: auto`; a menu positioned inside the row would be
    // cut off at the list's edge.
    expect(component).toContain('<Teleport to="body">')
    expect(component).toMatch(/\.row-menu\s*\{[^}]*position:\s*fixed/)
  })
})

describe('the trigger keeps a 44px target at a 24px drawn size', () => {
  it('reserves the touch area with a pseudo-element', () => {
    const rule = component.slice(component.indexOf('.row-actions-trigger::before'))
    expect(rule.slice(0, rule.indexOf('}'))).toContain('width: 44px')
  })

  it('is sized from the control, not from the row', () => {
    const rule = component.match(/\.row-actions-trigger \{([^}]*)\}/)
    expect(rule, 'the trigger needs its own box').toBeTruthy()
    expect(rule![1]).toContain('width: 24px')
    expect(rule![1]).toContain('height: 24px')
  })
})

describe('the page uses the component everywhere a row shows actions', () => {
  it('has one call site per list branch, with no leftover inline strip', () => {
    // Search results, workspace groups, ungrouped: all three had their own copy of the
    // strip, and a fix applied to one of them would have left the others broken.
    expect(page.match(/<SessionRowActions/g) || []).toHaveLength(3)
    expect(page).not.toMatch(/class="row-actions"/)
  })

  it('keeps the move handler the component emits', () => {
    expect(page).toMatch(/@move="moveSessionTo\(item, \$event\)"/)
    expect(page).toMatch(/async function moveSessionTo\(/)
  })
})

/**
 * The menu's behaviour, driven through the DOM.
 *
 * The source assertions above say the shape is right; these say it works — that the
 * control opens, that picking a workspace moves *that* workspace, and that cancelling
 * emits nothing. happy-dom has no layout, so `getBoundingClientRect` returns zeroes and
 * the menu cannot be measured; the flip-above logic is therefore covered by construction
 * (`place()` clamps into the viewport) rather than by geometry here.
 */

const spaces = [
  { id: 'w1', title: 'billing', path: 'D:/billing' },
  { id: 'w2', title: 'landing', path: 'D:/landing' },
]

async function mounted(props: Record<string, unknown> = {}) {
  const wrapper = mount(SessionRowActions, {
    props: { workspaces: spaces, ...props },
    global: { stubs: { teleport: true } },
  })
  return wrapper
}

describe('the session menu', () => {
  it('starts closed and opens on the trigger', async () => {
    const wrapper = await mounted()
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
    await wrapper.find('.row-actions-trigger').trigger('click')
    expect(wrapper.find('[role="menu"]').exists()).toBe(true)
  })

  it('moves to the workspace that was chosen, not the first one', async () => {
    const wrapper = await mounted()
    await wrapper.find('.row-actions-trigger').trigger('click')
    const items = wrapper.findAll('.row-menu-item')
    // fork, then one per workspace, then delete.
    expect(items).toHaveLength(spaces.length + 2)
    await items[2].trigger('click')
    expect(wrapper.emitted('move')).toEqual([['w2']])
  })

  it('closes after a choice so the menu does not linger over the row', async () => {
    const wrapper = await mounted()
    await wrapper.find('.row-actions-trigger').trigger('click')
    await wrapper.findAll('.row-menu-item')[1].trigger('click')
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
  })

  it('emits fork and delete from their own items', async () => {
    const wrapper = await mounted()
    await wrapper.find('.row-actions-trigger').trigger('click')
    await wrapper.findAll('.row-menu-item')[0].trigger('click')
    expect(wrapper.emitted('fork')).toHaveLength(1)

    await wrapper.find('.row-actions-trigger').trigger('click')
    const items = wrapper.findAll('.row-menu-item')
    await items[items.length - 1].trigger('click')
    expect(wrapper.emitted('delete')).toHaveLength(1)
  })

  it('says so when there is nowhere to move to, instead of an empty menu', async () => {
    const wrapper = await mounted({ workspaces: [] })
    await wrapper.find('.row-actions-trigger').trigger('click')
    expect(wrapper.find('.row-menu-empty').exists()).toBe(true)
    expect(wrapper.emitted('move')).toBeUndefined()
  })

  it('cannot be opened while the page is busy', async () => {
    const wrapper = await mounted({ disabled: true })
    expect(wrapper.find('.row-actions-trigger').attributes('disabled')).toBeDefined()
  })
})
