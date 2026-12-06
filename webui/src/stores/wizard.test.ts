import { describe, expect, it } from 'vitest'
import { providerIsUsable } from './wizard'

/**
 * A fresh profile must not re-run setup when Core already has a provider.
 *
 * `GET /api/providers` deliberately returns `api_key: ""` and a masked copy; the
 * wizard used to require the plaintext key, so every configured server looked
 * empty. These cases pin the distinction between "no key", "a key we cannot
 * show" and "disabled".
 */
describe('providerIsUsable', () => {
  it('accepts a provider whose key is only available masked', () => {
    expect(providerIsUsable({ id: 'custom', enabled: true, api_key: '', api_key_masked: 'sk-1***6ea7' })).toBe(true)
  })

  it('accepts a plaintext key, for the post-save path', () => {
    expect(providerIsUsable({ id: 'custom', enabled: true, api_key: 'sk-test' })).toBe(true)
  })

  it('rejects a provider with no key at all', () => {
    expect(providerIsUsable({ id: 'custom', enabled: true, api_key: '', api_key_masked: '' })).toBe(false)
    expect(providerIsUsable({ id: 'custom', enabled: true })).toBe(false)
    expect(providerIsUsable({ id: 'custom', enabled: true, api_key_masked: '   ' })).toBe(false)
  })

  it('rejects a disabled provider even when it has a key', () => {
    expect(providerIsUsable({ id: 'custom', enabled: false, api_key_masked: 'sk-1***6ea7' })).toBe(false)
  })

  it('rejects a missing entry', () => {
    expect(providerIsUsable(null)).toBe(false)
    expect(providerIsUsable(undefined)).toBe(false)
  })
})
