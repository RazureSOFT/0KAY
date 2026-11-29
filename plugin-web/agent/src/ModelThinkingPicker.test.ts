import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ModelThinkingPicker from './ModelThinkingPicker.vue'

// The dropdown is where a model is actually chosen, so the window it holds belongs there.
// The numbers come from the agent (the catalogue's own field is empty), and each one
// carries the source it came from — a 128K fallback and a 128K measurement are the same
// three characters otherwise.
//
// The panel is teleported to <body>, so these assertions read the document rather than the
// component wrapper. That is not incidental: it is the same reason a layout check on the
// wrapper alone would pass while the real popover was empty.
const models = [
  { id: 'glm-5.3', label: 'Gateway/glm-5.3', window: { window: 1_048_576, source: 'provider' } },
  { id: 'kimi-k3', label: 'Gateway/kimi-k3', window: { window: 1_000_000, source: 'inferred' } },
  { id: 'mystery-model', label: 'Gateway/mystery-model', window: { window: 128_000, source: 'default' } },
  // A model the lookup did not reach: no window at all, and no empty slot either.
  { id: 'unresolved', label: 'Gateway/unresolved', window: null },
]

let wrapper: ReturnType<typeof mount> | null = null

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

async function openPicker(props: Record<string, unknown> = {}) {
  wrapper = mount(ModelThinkingPicker, {
    props: { modelId: 'MOCR', intensity: 50, models, ...props },
    attachTo: document.body,
  })
  await wrapper.find('.mtp-trigger').trigger('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  return document.body
}

const rowsOf = (body: HTMLElement) => [...body.querySelectorAll('.mtp-option')] as HTMLElement[]
const windowsOf = (body: HTMLElement) => [...body.querySelectorAll('.mtp-option-window')] as HTMLElement[]

describe('ModelThinkingPicker window column', () => {
  it('shows a size beside each model that has one', async () => {
    const body = await openPicker()
    // MOCR first, then the four models.
    expect(rowsOf(body)).toHaveLength(5)
    expect(windowsOf(body).map((node) => node.textContent)).toEqual(['1M', '1M', '128K'])
  })

  it('omits the column for a model nobody resolved rather than showing a dash', async () => {
    const body = await openPicker()
    const unresolved = rowsOf(body).find((row) => row.textContent?.includes('unresolved'))
    expect(unresolved).toBeTruthy()
    expect(unresolved!.querySelector('.mtp-option-window')).toBeNull()
  })

  it('dims an inferred or fallback size but not a reported one', async () => {
    const body = await openPicker()
    const dimmed = windowsOf(body).filter((node) => node.classList.contains('estimated'))
    expect(dimmed.map((node) => node.textContent)).toEqual(['1M', '128K'])
  })

  it('names the source in the title so the dimming is explainable', async () => {
    const body = await openPicker()
    const titles = windowsOf(body).map((node) => node.getAttribute('title') || '')
    expect(titles.some((title) => title.includes('agent.page.windowProvider'))).toBe(true)
    expect(titles.some((title) => title.includes('agent.page.windowDefault'))).toBe(true)
    // The label itself is a declared key, not a raw identifier.
    expect(titles.every((title) => title.includes('agent.page.contextWindow'))).toBe(true)
  })

  it('still filters by name with the column present', async () => {
    const body = await openPicker()
    const search = body.querySelector('.mtp-search') as HTMLInputElement
    expect(search).toBeTruthy()
    search.value = 'kimi'
    search.dispatchEvent(new Event('input'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const rows = rowsOf(body)
    expect(rows).toHaveLength(1)
    expect(rows[0].querySelector('.mtp-option-window')?.textContent).toBe('1M')
  })

  it('does not show a window when the list is only the auto option', async () => {
    const body = await openPicker({ models: [] })
    expect(windowsOf(body)).toHaveLength(0)
  })
})
