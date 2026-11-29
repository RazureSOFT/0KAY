import { describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { usePlanCard, type PlanCard } from './usePlanCard'

/**
 * Build always asks where to build.
 *
 * Every Build entrance — the card here and the button on a `.plan.md` in the
 * file manager — has to put the same question in front of the user, because a
 * build that starts in whatever folder the session happened to have writes
 * files in a place nobody chose. The question lives in this composable so there
 * is one implementation to keep true, and these tests hold it there.
 */

const plan: PlanCard = {
  title: 'Add provider kinds',
  markdown: [
    '# Add provider kinds',
    '',
    '## Steps',
    '1. add Kind to the store',
    '2. filter /api/providers by kind',
    '3. migrate on load',
  ].join('\n'),
  steps: 3,
  demo: '',
  diagram: '',
  openQuestions: [],
  project: 'billing',
}

function setup(options: { chosen?: string | null; planOverride?: PlanCard | null } = {}) {
  const sent: string[] = []
  const asked: string[] = []
  const card = usePlanCard({
    currentPlan: computed(() => (options.planOverride === undefined ? plan : options.planOverride)),
    busy: ref(false),
    active: ref(false),
    send: async (text: string) => { sent.push(text) },
    askWorkspace: async (project: string) => {
      asked.push(project)
      return options.chosen === undefined ? '/home/me/0kay-agent/billing' : options.chosen
    },
    t: (key: string, named?: Record<string, unknown>) => {
      if (key === 'agent.page.planBuildMessage') return 'Build it.'
      if (key === 'agent.page.planRejectedNote') return `Skip: ${named?.steps ?? ''}`
      return key
    },
  })
  return { card, sent, asked }
}

describe('buildPlan asks where to build first', () => {
  it('asks with the plan project and sends nothing on its own', async () => {
    const { card, sent, asked } = setup()
    await card.buildPlan()
    expect(asked).toEqual(['billing'])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('Build it.')
  })

  it('sends nothing at all when the picker is dismissed', async () => {
    const { card, sent, asked } = setup({ chosen: null })
    await card.buildPlan()
    expect(asked).toEqual(['billing'])
    expect(sent).toEqual([])
    // The card stays open: a cancelled pick is not a build, and collapsing it
    // would hide the plan the user was about to approve.
    expect(card.planOpen.value).toBe(true)
  })

  it('carries the vetoed steps with the build message', async () => {
    const { card, sent } = setup()
    card.toggleStep(2)
    await card.buildPlan()
    expect(sent[0]).toContain('Skip: 2. filter /api/providers by kind')
  })

  it('does not ask when there is no plan to build', async () => {
    const { card, sent, asked } = setup({ planOverride: null })
    await card.buildPlan()
    expect(asked).toEqual([])
    expect(sent).toEqual([])
  })

  it('will not open a second picker while a run is in flight', async () => {
    const asked = vi.fn(async () => '/home/me/0kay-agent/billing')
    const sent: string[] = []
    const card = usePlanCard({
      currentPlan: computed(() => plan),
      busy: ref(false),
      active: ref(true),
      send: async (text: string) => { sent.push(text) },
      askWorkspace: asked,
      t: (key: string) => key,
    })
    await card.buildPlan()
    expect(asked).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })
})
