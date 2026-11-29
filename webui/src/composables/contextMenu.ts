/**
 * What the right-click menu should offer, given what was right-clicked.
 *
 * Chromium's own menu was showing up everywhere because nothing in the app ever
 * handled `contextmenu`, and inside Electron that menu is wrong in ways that read
 * as unfinished: "Reload", "Back", "Save page as…", "Print…", "Inspect" — browser
 * chrome for a desktop app, and none of it has anything to do with the thing under
 * the cursor. Worse, on a chat transcript the useful items (copy the text, copy a
 * code block, open a link) were mixed in with a dozen that do not apply.
 *
 * The decision of *which* items apply is a pure function of the target, so it lives
 * here rather than in the component: that is what makes it testable without a DOM,
 * and it is the part most likely to be wrong.
 */

/** One row in the menu. `separator` rows are drawn as a rule. */
export interface MenuItem {
  id: string
  label: string
  /** Shown greyed and cannot be activated. */
  disabled?: boolean
  /**
   * The text to put on the clipboard, when the item is a copy action.
   * Resolution happens at click time so it reflects the live selection.
   */
  copy?: string
  /** A URL to open in a new tab/window. */
  href?: string
  menu?: 'separator'
}

/**
 * What kind of thing was clicked.
 *
 * `selection` is checked before `editable`, because right-clicking inside a selected
 * range in a textarea should offer the selection actions — the user aimed at the
 * words, not the field. `editable` only wins when there is no selection, which is
 * how the browser's own menu behaves and what makes paste reachable.
 */
export type MenuTarget =
  | { kind: 'selection'; text: string; inEditable: boolean }
  | { kind: 'editable'; text: string; selected: string; readOnly: boolean }
  | { kind: 'link'; href: string; text: string }
  | { kind: 'image'; src: string; alt: string }
  | { kind: 'element'; tag: string; text: string }

export interface MenuContext {
  /** True when the app is at a history entry that can go back. */
  canGoBack?: boolean
  canGoForward?: boolean
  /** True when the page is the embedded browser view, which owns its own nav. */
  inBrowserView?: boolean
  /**
   * The nearest text container of the right-clicked element, when it has one.
   *
   * A reader who right-clicks a paragraph without selecting anything still means
   * "give me this text" — the browser's own menu did that and losing it would be a
   * regression. The component walks `closest()` for it and passes the text here,
   * because the component is allowed to touch the DOM and this module is not.
   */
  containerText?: string
  /** Localised labels, injected so this module stays free of i18n. */
  labels: {
    copy: string
    cut: string
    paste: string
    selectAll: string
    copyLink: string
    openLink: string
    copyImage: string
    openImage: string
    saveImage: string
    back: string
    forward: string
    reload: string
  }
}

function nonEmpty(value: string | undefined | null): boolean {
  return !!value && value.trim().length > 0
}

/**
 * Build the item list for a target.
 *
 * An empty list means "nothing useful for this target": the caller has already
 * suppressed the native menu and simply shows nothing. That is deliberate — an empty
 * white box is noise, and a fabricated "Inspect" row is worse: an item that does
 * nothing is a promise the app cannot keep.
 */
export function buildMenu(target: MenuTarget, context: MenuContext): MenuItem[] {
  const { labels } = context
  const items: MenuItem[] = []

  if (context.inBrowserView) {
    // The embedded browser is a screenshot stream, so no native text actions apply;
    // navigation is the only meaningful set. Rows are disabled rather than hidden so
    // the menu does not change shape as history moves.
    items.push(
      { id: 'back', label: labels.back, disabled: !context.canGoBack },
      { id: 'forward', label: labels.forward, disabled: !context.canGoForward },
      { id: 'reload', label: labels.reload },
    )
    if (target.kind === 'selection' && nonEmpty(target.text)) {
      items.push({ id: 'separator-1', label: '', menu: 'separator' }, { id: 'copy', label: labels.copy, copy: target.text })
    }
    return items
  }

  switch (target.kind) {
    case 'selection': {
      // Text was selected, so the selection is what the user aimed at. Select-all and
      // cut are omitted here even inside an input: the selection actions are enough,
      // and this is the menu a reader sees most often.
      items.push({ id: 'copy', label: labels.copy, copy: target.text })
      if (target.inEditable) {
        items.push({ id: 'separator-1', label: '', menu: 'separator' }, { id: 'selectAll', label: labels.selectAll })
      }
      return items
    }

    case 'editable': {
      // No selection: the field is the target. Cut is present but disabled, which is
      // what tells the user "there is nothing selected" without a second right-click.
      items.push(
        { id: 'cut', label: labels.cut, disabled: !nonEmpty(target.selected) },
        { id: 'copy', label: labels.copy, disabled: !nonEmpty(target.selected), copy: target.selected },
        { id: 'paste', label: labels.paste, disabled: target.readOnly },
        { id: 'separator-1', label: '', menu: 'separator' },
        { id: 'selectAll', label: labels.selectAll },
      )
      return items
    }

    case 'link': {
      const has = nonEmpty(target.href)
      items.push(
        { id: 'openLink', label: labels.openLink, disabled: !has, href: target.href },
        { id: 'copyLink', label: labels.copyLink, disabled: !has, copy: target.href },
      )
      if (nonEmpty(target.text)) {
        items.push({ id: 'separator-1', label: '', menu: 'separator' }, { id: 'copy', label: labels.copy, copy: target.text })
      }
      return items
    }

    case 'image': {
      const has = nonEmpty(target.src)
      items.push(
        { id: 'copyImage', label: labels.copyImage, disabled: !has, copy: target.src },
        { id: 'openImage', label: labels.openImage, disabled: !has, href: target.src },
        { id: 'saveImage', label: labels.saveImage, disabled: !has, href: target.src },
      )
      return items
    }

    case 'element': {
      // Anything else: no selection, so the affordance is "copy this block of text".
      // `containerText` is what an enclosing paragraph / bubble / cell holds; without
      // it there is nothing worth copying and an empty list is returned — a menu of
      // disabled rows over blank chrome reads as broken, and no menu reads as
      // "nothing here", which is true.
      const text = nonEmpty(context.containerText) ? context.containerText : target.text
      if (!nonEmpty(text)) return []
      return [{ id: 'copy', label: labels.copy, copy: text }]
    }

    default:
      return []
  }
}

/**
 * Keep the menu inside the viewport.
 *
 * A menu opened by a click near the right or bottom edge would otherwise be clipped,
 * and the user would see a panel with items missing — which reads as "the menu is
 * broken" rather than "the menu is off-screen". Both sizes are passed in because
 * they are only known after the menu renders.
 */
export function placeMenu(
  point: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { x: number; y: number } {
  let x = point.x
  let y = point.y
  if (x + size.width + margin > viewport.width) x = point.x - size.width
  if (y + size.height + margin > viewport.height) y = point.y - size.height
  // Still out of bounds after flipping (a menu taller than the click point): clamp.
  x = Math.max(margin, Math.min(x, viewport.width - size.width - margin))
  y = Math.max(margin, Math.min(y, viewport.height - size.height - margin))
  return { x, y }
}
