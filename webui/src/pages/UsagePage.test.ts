// @vitest-environment happy-dom
// The page has three states that only a mount can tell apart — loading, "the request failed"
// and "there are no records yet" — and two of them were wrong before: the first paint claimed
// "no usage records" before the request had even started, and a failed request rendered that
// same card underneath the error banner.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import UsagePage from './UsagePage.vue'
import en from '../locales/en.json'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

let wrapper: VueWrapper | null = null

/**
 * `prefers-reduced-motion: reduce` is reported as true so the count-up lands on its final value
 * in the same tick. Without it every assertion would be racing a requestAnimationFrame chain,
 * which is how a test starts passing because it read a number mid-flight.
 */
function stubMedia(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

function respond(body: unknown, ok = true, status = 200) {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok,
    status,
    json: async () => body,
  })))
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    total_prompt_tokens: 1200,
    total_completion_tokens: 34,
    total_tokens: 1234,
    total_cached_tokens: 600,
    cache_hit_ratio: 0.5,
    request_count: 10,
    session_count: 2,
    by_model: { 'model-a': { prompt: 1200, completion: 34, total: 1234, count: 10 } },
    by_day: { '2026-12-12': { prompt: 1200, completion: 34, total: 1234, count: 10 } },
    ...overrides,
  }
}

async function mountPage() {
  wrapper = mount(UsagePage, { global: { plugins: [i18n] } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  stubMedia()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('UsagePage states', () => {
  it('paints the skeleton before the first response, not an empty-usage claim', async () => {
    respond(snapshot())
    wrapper = mount(UsagePage, { global: { plugins: [i18n] } })
    // No flush: this is the first frame, before onMounted's request has resolved.
    expect(wrapper.find('.usage-loading').exists()).toBe(true)
    expect(wrapper.find('.blank').exists()).toBe(false)
    await flushPromises()
    expect(wrapper.find('.usage-loading').exists()).toBe(false)
  })

  it('reports a failed request without also claiming there are no records', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const page = await mountPage()
    expect(page.find('.banner.err').exists()).toBe(true)
    expect(page.find('.banner.err').text()).toContain('offline')
    expect(page.find('.blank').exists(), 'an error is not an empty ledger').toBe(false)
    expect(page.find('.summary').exists()).toBe(false)
  })

  it('shows the empty card when the request succeeds with nothing recorded', async () => {
    respond({ total_tokens: 0, total_prompt_tokens: 0, total_completion_tokens: 0, by_model: {}, by_day: {} })
    const page = await mountPage()
    expect(page.find('.blank').exists()).toBe(true)
    expect(page.find('.summary').exists()).toBe(false)
    expect(page.find('.banner.err').exists()).toBe(false)
  })

  it('renders the totals with thousands separators', async () => {
    respond(snapshot())
    const page = await mountPage()
    expect(page.find('.huge').text()).toBe('1,234')
    expect(page.findAll('.split-val').map((el) => el.text())).toEqual(['1,200', '34'])
    expect(page.findAll('.side-stat b').map((el) => el.text())).toEqual(['10', '2'])
  })
})

describe('UsagePage chart', () => {
  it('draws the whole window and marks the days nothing ran', async () => {
    // One bucket 9 days back, nothing since: the chart must still show 30 columns, 29 of them
    // marked as gaps. Wiring the series in and then rendering only the non-gap points would
    // put 11/13 next to 12/12 and claim a continuity the data does not have.
    respond(snapshot({ by_day: { '2026-12-03': { prompt: 5, completion: 1, total: 6, count: 1 } } }))
    const page = await mountPage()
    const columns = page.findAll('.col')
    expect(columns).toHaveLength(30)
    expect(page.findAll('.col.gap')).toHaveLength(29)
    expect(page.findAll('.col.peak')).toHaveLength(1)
  })

  it('marks a day that ran but spent nothing as real, not as a gap', async () => {
    const today = new Date()
    const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    respond(snapshot({ by_day: { [key]: { prompt: 0, completion: 0, total: 0, count: 3 } } }))
    const page = await mountPage()
    expect(page.findAll('.col.gap')).toHaveLength(29)
    expect(page.findAll('.col.peak')).toHaveLength(0)
  })
})
