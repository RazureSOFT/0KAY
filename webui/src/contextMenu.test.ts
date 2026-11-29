import { describe, expect, it } from 'vitest'
import {
  buildMenu,
  placeMenu,
  type MenuContext,
  type MenuItem,
  type MenuTarget,
} from './composables/contextMenu'

const labels = {
  copy: 'Copy',
  cut: 'Cut',
  paste: 'Paste',
  selectAll: 'Select all',
  copyLink: 'Copy link address',
  openLink: 'Open link in new tab',
  copyImage: 'Copy image address',
  openImage: 'Open image in new tab',
  saveImage: 'Save image as…',
  back: 'Back',
  forward: 'Forward',
  reload: 'Reload',
}

const context = (over: Partial<MenuContext> = {}): MenuContext => ({ labels, ...over })

const ids = (items: MenuItem[]) => items.map((item) => item.id)

describe('buildMenu', () => {
  describe('a selected range', () => {
    it('offers copy with the selected text', () => {
      const items = buildMenu({ kind: 'selection', text: 'hello', inEditable: false }, context())
      expect(ids(items)).toEqual(['copy'])
      expect(items[0].copy).toBe('hello')
    })

    it('adds select-all when the selection is inside a field', () => {
      const items = buildMenu({ kind: 'selection', text: 'hi', inEditable: true }, context())
      expect(ids(items)).toEqual(['copy', 'separator-1', 'selectAll'])
    })

    it('does not offer cut or paste', () => {
      // The user aimed at the words. Cutting is what they would do next, but the
      // native menu does not put it here either, and adding it makes the row that
      // is used most often (copy) harder to hit.
      const items = buildMenu({ kind: 'selection', text: 'hi', inEditable: true }, context())
      expect(ids(items)).not.toContain('cut')
      expect(ids(items)).not.toContain('paste')
    })
  })

  describe('an empty text field', () => {
    it('offers cut/copy disabled, paste, and select-all', () => {
      const items = buildMenu(
        { kind: 'editable', text: '', selected: '', readOnly: false },
        context(),
      )
      expect(ids(items)).toEqual(['cut', 'copy', 'paste', 'separator-1', 'selectAll'])
      // Disabled rather than absent: a menu that changes shape is harder to use than
      // one that shows "there is nothing selected" in place.
      expect(items.find((i) => i.id === 'cut')?.disabled).toBe(true)
      expect(items.find((i) => i.id === 'copy')?.disabled).toBe(true)
      expect(items.find((i) => i.id === 'paste')?.disabled).toBe(false)
    })

    it('enables cut when the field has a selection', () => {
      const items = buildMenu(
        { kind: 'editable', text: 'abcdef', selected: 'bcd', readOnly: false },
        context(),
      )
      expect(items.find((i) => i.id === 'cut')?.disabled).toBe(false)
      expect(items.find((i) => i.id === 'copy')?.copy).toBe('bcd')
    })

    it('disables paste on a read-only field', () => {
      const items = buildMenu(
        { kind: 'editable', text: 'x', selected: '', readOnly: true },
        context(),
      )
      expect(items.find((i) => i.id === 'paste')?.disabled).toBe(true)
    })
  })

  describe('a link', () => {
    it('offers open and copy, plus copy-text for the label', () => {
      const items = buildMenu(
        { kind: 'link', href: 'https://example.com/a', text: 'Example' },
        context(),
      )
      expect(ids(items)).toEqual(['openLink', 'copyLink', 'separator-1', 'copy'])
      expect(items[0].href).toBe('https://example.com/a')
      expect(items[1].copy).toBe('https://example.com/a')
      expect(items[3].copy).toBe('Example')
    })

    it('skips copy-text when the link has no label', () => {
      const items = buildMenu({ kind: 'link', href: 'https://example.com', text: '' }, context())
      expect(ids(items)).toEqual(['openLink', 'copyLink'])
    })

    it('disables both rows for an empty href', () => {
      const items = buildMenu({ kind: 'link', href: '', text: 'x' }, context())
      expect(items.find((i) => i.id === 'openLink')?.disabled).toBe(true)
      expect(items.find((i) => i.id === 'copyLink')?.disabled).toBe(true)
    })
  })

  describe('an image', () => {
    it('offers copy/open/save with the source', () => {
      const items = buildMenu({ kind: 'image', src: 'https://x/y.png', alt: 'y' }, context())
      expect(ids(items)).toEqual(['copyImage', 'openImage', 'saveImage'])
      expect(items.every((i) => (i.href ?? i.copy) === 'https://x/y.png')).toBe(true)
    })

    it('disables the rows for an image with no source', () => {
      const items = buildMenu({ kind: 'image', src: '', alt: '' }, context())
      expect(items.every((i) => i.disabled)).toBe(true)
    })
  })

  describe('plain text', () => {
    it('copies the enclosing block when nothing is selected', () => {
      // This is the case a reader hits most: right-click a paragraph without
      // selecting it. Losing it would be a regression against the native menu.
      const items = buildMenu({ kind: 'element', tag: 'p', text: '' }, context({ containerText: 'a paragraph' }))
      expect(ids(items)).toEqual(['copy'])
      expect(items[0].copy).toBe('a paragraph')
    })

    it('returns nothing when there is no block text either', () => {
      // An empty menu is the honest answer over blank chrome; the alternative is a
      // white box with nothing in it, or a row that does nothing.
      expect(buildMenu({ kind: 'element', tag: 'div', text: '' }, context())).toEqual([])
    })

    it('ignores whitespace-only container text', () => {
      expect(buildMenu({ kind: 'element', tag: 'p', text: '' }, context({ containerText: '   \n ' }))).toEqual([])
    })
  })

  describe('the embedded browser view', () => {
    it('offers navigation and nothing about text', () => {
      // It is a screenshot stream: there is no selectable text and no DOM to copy
      // from, so text rows would be lies.
      const items = buildMenu(
        { kind: 'element', tag: 'img', text: '' },
        context({ inBrowserView: true, canGoBack: true, canGoForward: false }),
      )
      expect(ids(items)).toEqual(['back', 'forward', 'reload'])
      expect(items.find((i) => i.id === 'back')?.disabled).toBe(false)
      expect(items.find((i) => i.id === 'forward')?.disabled).toBe(true)
      expect(items.find((i) => i.id === 'reload')?.disabled).toBeFalsy()
    })

    it('still adds copy when something was selected', () => {
      const items = buildMenu(
        { kind: 'selection', text: 'picked', inEditable: false },
        context({ inBrowserView: true }),
      )
      expect(ids(items)).toContain('copy')
      expect(items.find((i) => i.id === 'copy')?.copy).toBe('picked')
    })

    it('does not offer copy for an empty selection', () => {
      const items = buildMenu(
        { kind: 'selection', text: '  ', inEditable: false },
        context({ inBrowserView: true }),
      )
      expect(ids(items)).not.toContain('copy')
    })
  })

  it('never emits an empty label', () => {
    // A blank row renders as a 24px strip that does nothing when clicked.
    const targets: MenuTarget[] = [
      { kind: 'selection', text: 'a', inEditable: true },
      { kind: 'editable', text: '', selected: '', readOnly: false },
      { kind: 'link', href: 'https://a', text: 'a' },
      { kind: 'image', src: 'https://a/b.png', alt: '' },
      { kind: 'element', tag: 'p', text: '' },
    ]
    for (const target of targets) {
      for (const item of buildMenu(target, context({ containerText: 'x' }))) {
        if (item.menu === 'separator') continue
        expect(item.label.trim(), `${target.kind}/${item.id}`).not.toBe('')
      }
    }
  })
})

describe('placeMenu', () => {
  const viewport = { width: 1000, height: 800 }
  const size = { width: 200, height: 300 }

  it('opens down-right from the cursor when there is room', () => {
    expect(placeMenu({ x: 100, y: 100 }, size, viewport)).toEqual({ x: 100, y: 100 })
  })

  it('flips left when it would overflow the right edge', () => {
    expect(placeMenu({ x: 900, y: 100 }, size, viewport)).toEqual({ x: 700, y: 100 })
  })

  it('flips up when it would overflow the bottom edge', () => {
    expect(placeMenu({ x: 100, y: 700 }, size, viewport)).toEqual({ x: 100, y: 400 })
  })

  it('flips both ways in a corner', () => {
    expect(placeMenu({ x: 990, y: 790 }, size, viewport)).toEqual({ x: 790, y: 490 })
  })

  it('clamps to the margin when the menu is larger than the space', () => {
    // A menu taller than the click point cannot fit after flipping; without the
    // clamp it would land at a negative offset and lose its first rows off-screen.
    const tall = { width: 200, height: 900 }
    expect(placeMenu({ x: 100, y: 50 }, tall, viewport)).toEqual({ x: 100, y: 8 })
  })

  it('clamps a menu wider than the viewport to the left margin', () => {
    const wide = { width: 1200, height: 100 }
    expect(placeMenu({ x: 500, y: 100 }, wide, viewport)).toEqual({ x: 8, y: 100 })
  })

  it('honours a custom margin', () => {
    expect(placeMenu({ x: 995, y: 795 }, size, viewport, 0)).toEqual({ x: 795, y: 495 })
  })
})
