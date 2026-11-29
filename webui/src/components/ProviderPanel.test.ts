// @vitest-environment happy-dom
// The settings suite runs in node; only the panels need a DOM, so it is asked for here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { createPinia, setActivePinia } from 'pinia'
import ProviderPanel from './ProviderPanel.vue'

// Keys are returned verbatim, which is what the assertions look for. A real locale file
// would make these tests fail whenever a translation changed, which is not their subject.
const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: {} } })

const PROVIDERS = {
  default_provider_id: 'p1',
  default_model: 'glm-5.3',
  providers: [
    {
      id: 'p1',
      provider: 'custom',
      kind: 'llm',
      name: 'Gateway',
      base_url: 'https://example.test/v1',
      models: ['glm-5.3', 'kimi-k3', 'mystery-model'],
      disabled_models: [],
      default_model: 'glm-5.3',
      enabled: true,
    },
  ],
}

const WINDOWS = {
  resolved_by: 'agent',
  windows: [
    { model: 'glm-5.3', window: 1_048_576, source: 'provider' },
    { model: 'kimi-k3', window: 1_000_000, source: 'inferred' },
    { model: 'mystery-model', window: 128_000, source: 'default' },
  ],
}

const calls: string[] = []

beforeEach(() => {
  setActivePinia(createPinia())
  calls.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(String(url))
    if (String(url).startsWith('/api/providers')) {
      return { ok: true, json: async () => PROVIDERS } as Response
    }
    if (String(url).startsWith('/api/agent/context/windows')) {
      return { ok: true, json: async () => WINDOWS } as Response
    }
    // The connection probe: answer with a model list so the cards settle.
    return { ok: true, json: async () => ({ source: 'api', models: PROVIDERS.providers[0].models }) } as Response
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function mountPanel() {
  const wrapper = mount(ProviderPanel, { global: { plugins: [i18n] } })
  // Two rounds: onMounted awaits fetchAll, then fires the window lookup.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

// This is the thing the user asked for: the resolved window, and where it came from,
// next to the models in the provider settings — not only next to the chat composer.
describe('ProviderPanel window column', () => {
  it('shows a window for each model on the provider card', async () => {
    const wrapper = await mountPanel()
    const chips = wrapper.findAll('.pp-chip')
    expect(chips.length).toBeGreaterThan(0)
    const text = wrapper.text()
    expect(text).toContain('1M')
    // kimi-k3 is 1,000,000 exactly, and the formatter must not print "1.0M".
    expect(text).not.toContain('1.0M')
    expect(text).toContain('128K')
  })

  it('marks an inferred or fallback value as an estimate and leaves a reported one unmarked', async () => {
    const wrapper = await mountPanel()
    const marks = wrapper.findAll('.pp-chip-window')
    const estimated = marks.filter((mark) => mark.classes().includes('estimated'))
    // kimi-k3 came from the name table and mystery-model fell through to the global
    // default; glm-5.3 was reported by the provider and is the only unmarked one.
    expect(estimated.map((mark) => mark.text())).toEqual(['1M', '128K'])
    expect(estimated[1].text()).toBe('128K')
    const plain = marks.filter((mark) => !mark.classes().includes('estimated'))
    expect(plain.map((mark) => mark.text())).toEqual(['1M'])
  })

  it('names the source in the title, including for the fallback', async () => {
    const wrapper = await mountPanel()
    const marks = wrapper.findAll('.pp-chip-window')
    const titles = marks.map((mark) => mark.attributes('title'))
    expect(titles.some((title) => title?.includes('settings.windowProvider'))).toBe(true)
    expect(titles.some((title) => title?.includes('settings.windowDefault'))).toBe(true)
  })

  it('asks for the whole provider once, not once per model', async () => {
    await mountPanel()
    const windowCalls = calls.filter((url) => url.startsWith('/api/agent/context/windows'))
    // One on mount for the list, and none of them per model.
    expect(windowCalls).toHaveLength(1)
    expect(windowCalls[0]).toContain('provider_id=p1')
  })

  // A failed lookup must not break the panel: the models still list, the column is blank.
  it('renders the models when the window lookup fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/providers')) {
        return { ok: true, json: async () => PROVIDERS } as Response
      }
      return { ok: false, status: 503, json: async () => ({}) } as Response
    }))
    const wrapper = await mountPanel()
    expect(wrapper.findAll('.pp-chip').length).toBeGreaterThan(0)
    expect(wrapper.findAll('.pp-chip-window')).toHaveLength(0)
  })

  // The editor is where a model is chosen, so that is where the number matters most. The
  // column has to survive the switch from the card into the editor, which is a different
  // template branch with its own key lookup.
  it('shows the window beside each model in the editor as well', async () => {
    const wrapper = await mountPanel()
    const edit = wrapper.findAll('button').find((button) => button.text() === 'settings.edit')
    expect(edit).toBeTruthy()
    await edit!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    const rows = wrapper.findAll('.pp-model')
    expect(rows).toHaveLength(3)
    const shown = rows.map((row) => row.find('.pp-window').text())
    expect(shown).toEqual(['1M', '1M', '128K'])
  })
})
