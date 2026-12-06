import { describe, expect, it } from 'vitest'
import { filterMarketPlugins, normalizeRepo, type MarketPluginLike } from './marketplace'

const plugin = (over: Partial<MarketPluginLike>): MarketPluginLike => ({
  full_name: 'owner/repo',
  name: 'repo',
  owner: 'owner',
  description: 'A plugin',
  topics: ['0kay-plugin'],
  ...over,
})

describe('filterMarketPlugins', () => {
  const items = [
    plugin({ full_name: 'momomiao-nomo/0kay-darkmode', name: '0kay-darkmode', description: 'Dark mode for the WebUI', topics: ['0kay-plugin', 'darkmode'] }),
    plugin({ full_name: 'razureink/0KAY-free-model', name: '0KAY-free-model', description: 'Free model provider', topics: ['0kay-plugin', 'llm'] }),
    plugin({ full_name: 'razureink/0KAY-minecraft', name: '0KAY-minecraft', description: 'Minecraft bot plugin', topics: ['0kay-plugin', 'minecraft'] }),
  ]

  it('returns every item for an empty query', () => {
    expect(filterMarketPlugins(items, '')).toHaveLength(3)
    expect(filterMarketPlugins(items, '   ')).toHaveLength(3)
  })

  it('matches names, descriptions and topics case-insensitively', () => {
    expect(filterMarketPlugins(items, 'DARK').map((i) => i.name)).toEqual(['0kay-darkmode'])
    expect(filterMarketPlugins(items, 'provider').map((i) => i.name)).toEqual(['0KAY-free-model'])
    expect(filterMarketPlugins(items, 'minecraft').map((i) => i.name)).toEqual(['0KAY-minecraft'])
  })

  it('matches the full owner/repo name as well', () => {
    expect(filterMarketPlugins(items, 'momomiao').map((i) => i.name)).toEqual(['0kay-darkmode'])
  })

  it('returns nothing when no field matches', () => {
    expect(filterMarketPlugins(items, 'no-such-plugin')).toEqual([])
  })

  it('does not mutate the input list', () => {
    const before = [...items]
    filterMarketPlugins(items, 'dark')
    expect(items).toEqual(before)
  })
})

describe('normalizeRepo', () => {
  it('accepts a repository URL or an owner/repo pair', () => {
    expect(normalizeRepo('https://github.com/RazureSOFT/0KAY.git')).toBe('razuresoft/0kay')
    expect(normalizeRepo('RazureSOFT/0KAY/')).toBe('razuresoft/0kay')
    expect(normalizeRepo('')).toBe('')
  })
})
