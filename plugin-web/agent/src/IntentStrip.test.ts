import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import IntentStrip from './IntentStrip.vue'

// The edit affordance is the whole point of this component's second life: the
// ledger used to be a read-only record, and a record that cannot be corrected is
// a claim. These tests pin down what a person can actually do to it, and — just
// as important — that the button is absent whenever there is nothing to save to.

const rows = [
  { id: 'i1', description: 'a login form', status: 'done' as const, evidence: 'src/x.ts:1', source: 'agent' },
  { id: 'i2', description: 'a test for it', status: 'pending' as const, source: 'reviewer' },
]

function mountStrip(props: Record<string, unknown> = {}) {
  return mount(IntentStrip, { props: { intents: rows, rate: 50, approach: 'edit the page', ...props } })
}

describe('IntentStrip', () => {
  it('shows no edit button when the ledger is read-only', () => {
    const wrapper = mountStrip()
    expect(wrapper.find('.intent-edit-btn').exists()).toBe(false)
  })

  it('shows the edit button when the caller can save', () => {
    const wrapper = mountStrip({ canEdit: true })
    expect(wrapper.find('.intent-edit-btn').exists()).toBe(true)
  })

  it('turns the rows into inputs without losing what they said', async () => {
    const wrapper = mountStrip({ canEdit: true })
    await wrapper.find('.intent-edit-btn').trigger('click')

    const inputs = wrapper.findAll<HTMLInputElement>('.intent-list.editing input.intent-input')
    expect(inputs).toHaveLength(2)
    expect(inputs[0].element.value).toBe('a login form')
    expect(wrapper.find<HTMLInputElement>('input.intent-input').element.value).toBe('edit the page')
  })

  it('recomputes the percentage from the draft, not from the row count', async () => {
    const wrapper = mountStrip({ canEdit: true })
    await wrapper.find('.intent-edit-btn').trigger('click')

    // done + pending keeps the 50 the server sent; marking the second one done
    // moves it without anything having been saved yet.
    expect(wrapper.find('.intent-rate').text()).toBe('50%')
    await wrapper.findAll('.intent-list.editing select')[1].setValue('done')
    expect(wrapper.find('.intent-rate').text()).toBe('100%')
  })

  it('saves the edited rows and the plan line together', async () => {
    const wrapper = mountStrip({ canEdit: true })
    await wrapper.find('.intent-edit-btn').trigger('click')

    await wrapper.findAll<HTMLInputElement>('.intent-list.editing input.intent-input')[0].setValue('the real ask')
    await wrapper.find('.intent-action.primary').trigger('click')

    const [emitted] = wrapper.emitted('save') as [Array<{ description: string }>, string][]
    expect(emitted[0][0].description).toBe('the real ask')
  })

  it('drops a deleted row from the save', async () => {
    const wrapper = mountStrip({ canEdit: true })
    await wrapper.find('.intent-edit-btn').trigger('click')

    await wrapper.findAll('.intent-row-btn.danger')[1].trigger('click')
    expect(wrapper.findAll('.intent-list.editing li')).toHaveLength(1)

    await wrapper.find('.intent-action.primary').trigger('click')
    const [payload] = wrapper.emitted('save') as [Array<{ id: string }>, string][]
    expect(payload[0]).toHaveLength(1)
    expect(payload[0][0].id).toBe('i1')
  })

  it('adds a row with an id that is not already taken', async () => {
    const wrapper = mountStrip({ canEdit: true })
    await wrapper.find('.intent-edit-btn').trigger('click')

    await wrapper.find('.intent-action').trigger('click')
    const rows = wrapper.findAll('.intent-list.editing li')
    expect(rows).toHaveLength(3)
    expect(rows[2].find('.intent-id').text()).toBe('u3')
  })

  it('refuses to save a list whose rows are all blank', async () => {
    const wrapper = mountStrip({ canEdit: true })
    await wrapper.find('.intent-edit-btn').trigger('click')

    await wrapper.findAll<HTMLInputElement>('.intent-list.editing input.intent-input')[0].setValue('   ')
    await wrapper.findAll<HTMLInputElement>('.intent-list.editing input.intent-input')[1].setValue('')
    expect(wrapper.find('.intent-action.primary').attributes('disabled')).toBeDefined()
  })

  it('cancel puts every row back', async () => {
    const wrapper = mountStrip({ canEdit: true })
    await wrapper.find('.intent-edit-btn').trigger('click')

    await wrapper.findAll<HTMLInputElement>('.intent-list.editing input.intent-input')[0].setValue('scribbled over')
    await wrapper.findAll('.intent-action')[1].trigger('click')

    expect(wrapper.find('.intent-list.editing').exists()).toBe(false)
    expect(wrapper.text()).toContain('a login form')
    expect(wrapper.text()).not.toContain('scribbled over')
  })

  it('leaves edit mode once the save it started has landed', async () => {
    const wrapper = mountStrip({ canEdit: true, saving: false })
    await wrapper.find('.intent-edit-btn').trigger('click')
    await wrapper.setProps({ saving: true })
    await wrapper.setProps({ saving: false })
    expect(wrapper.find('.intent-list.editing').exists()).toBe(false)
  })
})
