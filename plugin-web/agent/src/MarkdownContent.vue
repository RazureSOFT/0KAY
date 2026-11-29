<script setup lang="ts">
import { computed, nextTick, ref, watchEffect } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { escapeHtml, highlightFence } from './highlight'

function fencesClosed(source: string): boolean {
  const markers = source.match(/^[ \t]*(```|~~~)/gm)
  return !markers || markers.length % 2 === 0
}
let streaming = false
marked.use({
  breaks: true,
  renderer: {
    code(token: { text?: unknown; lang?: unknown }) {
      const raw = String(token?.text ?? '')
      const language = String(token?.lang || '').trim().split(/\s+/)[0].toLowerCase()
      if (streaming) return `<pre><code>${escapeHtml(raw)}</code></pre>`
      // A diagram pasted as an SVG fence is a picture, not a listing. Rendering it as
      // highlighted text made the reader decode XML to see the thing the reply was about —
      // the same problem as a link to a file instead of the file. The figure is inlined as a
      // data URL so it needs no fetch, and the source stays available in a disclosure.
      if (language === 'svg' && /^\s*<svg[\s>]/i.test(raw)) {
        const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`
        return `<figure class="md-svg"><img src="${dataUrl}" alt="diagram" loading="lazy" />`
          + `<details class="md-svg-src"><summary>SVG source</summary><pre><code>${escapeHtml(raw)}</code></pre></details></figure>`
      }
      return `<pre><code class="hljs${language ? ` language-${language}` : ''}">${highlightFence(raw, language)}</code></pre>`
    },
  },
})
/**
 * Local image paths in a reply.
 *
 * The agent writes files (a diagram SVG, a chart PNG) and mentions them by absolute path. An
 * <img src="D:\..."> cannot load in a browser, so those images silently became broken boxes
 * and the reader had to click through to see the picture the reply was about. `fileUrl` maps a
 * path to the Core endpoint that streams it, which is the same endpoint the artifact preview
 * uses.
 */
const props = defineProps<{ content: string; fileUrl?: (path: string) => string }>()

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i

/** Rewrites the src of a local-path <img> to the streaming endpoint. */
function localiseImages(root: HTMLElement): void {
  if (!props.fileUrl) return
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const src = img.getAttribute('src') || ''
    // Only local paths: an http(s) or data URL is already loadable and must not be rewritten.
    if (/^(https?:|data:|blob:|\/\/)/i.test(src)) continue
    if (!IMAGE_EXT.test(src)) continue
    img.setAttribute('src', props.fileUrl(decodeURI(src)))
  }
}

/**
 * Windows paths inside image targets.
 *
 * `marked` reads a backslash in a link target as an escape, so `![x](D:/0KAY/a.svg)` written
 * with backslashes produces — the picture vanishes instead of showing as broken, which is worse than the
 * bug it hides. Only the inside of a `![...](...)` target is rewritten; a bare path in prose
 * keeps its backslashes, because there they are text.
 */
function normaliseImageTargets(source: string): string {
  return source.replace(/(!\[[^\]]*\]\()([^)]+)(\))/g, (_m, open: string, target: string, close: string) => {
    // Backslashes first: `marked` reads one in a link target as an escape.
    let path = target.trim().replace(/\\/g, '/')
    // Then the rewrite itself. Doing it here and not after sanitising is what makes the image
    // survive: DOMPurify drops an attribute whose scheme it does not recognise, so a bare
    // `D:/0KAY/a.svg` arrived as an <img> with no src at all and there was nothing left to fix.
    if (props.fileUrl && !/^(https?:|data:|blob:|\/|#)/i.test(path)) {
      path = props.fileUrl(path).replace(/\)/g, '%29')
    }
    return open + path + close
  })
}

/**
 * Bare SVG in a reply.
 *
 * The model usually writes the <svg> element straight into the text, without a fence, because
 * that is what a person copying a diagram does. Markdown then treats the whole thing as one
 * paragraph of inline content: the tags are stripped by the sanitiser, the text nodes survive,
 * and the reader gets a screenful of diagram labels with no diagram.
 *
 * The block is wrapped in a fence here so it reaches the renderer below as a source block,
 * which is the one path that turns it into a picture.
 */
function fenceBareSvg(source: string): string {
  // Only a block that starts at the beginning of a line and closes on its own — a stray `<svg`
  // inside a sentence or a code sample must be left alone.
  return source.replace(/(^|\n)[ \t]*(<svg[\s>][\s\S]*?<\/svg>)[ \t]*(?=\n|$)/gi, (_m, lead: string, svg: string) => {
    return `${lead}\`\`\`svg\n${svg.trim()}\n\`\`\``
  })
}

const html = computed(() => {
  streaming = !fencesClosed(props.content)
  try {
    const source = normaliseImageTargets(fenceBareSvg(props.content))
    return DOMPurify.sanitize(marked.parse(source, { async: false }) as string, {
      // The sanitizer drops a `data:` URL by default, which would strip the inlined diagram and
      // leave the reader an empty frame. Only images may carry one, so the allowance cannot be
      // used to smuggle a data: document into a link or a script source.
      ADD_DATA_URI_TAGS: ['img'],
      ADD_TAGS: ['figure', 'details', 'summary'],
      ADD_ATTR: ['loading'],
    })
  } finally { streaming = false }
})

const root = ref<HTMLElement | null>(null)
// After the HTML lands, fix up any <img> that points at a file on disk.
watchEffect(() => {
  // Touch `html` so this re-runs on every render, then patch once the DOM is present.
  void html.value
  nextTick(() => { if (root.value) localiseImages(root.value) })
})
</script>
<template><div ref="root" class="markdown-content" v-html="html" /></template>
<style scoped>
.markdown-content{line-height:1.75;overflow-wrap:anywhere;font-size:var(--md-type-body-medium-size)}
.markdown-content :deep(pre){padding:16px;background:var(--md-surface-container);border-radius:var(--md-shape-small);overflow:auto;white-space:pre;line-height:1.5}
.markdown-content :deep(code){font-family:monospace;background:var(--md-surface-container);padding:2px 4px;border-radius:var(--md-shape-xs)}
.markdown-content :deep(pre code){padding:0;background:none}
.markdown-content :deep(table){display:block;overflow:auto;border-collapse:collapse;margin:12px 0}
.markdown-content :deep(th),.markdown-content :deep(td){border:1px solid var(--md-outline-variant);padding:8px 12px}
.markdown-content :deep(blockquote){border-left:3px solid var(--md-outline);margin:12px 0;padding-left:14px;color:var(--md-on-surface-variant)}
.markdown-content :deep(ul),.markdown-content :deep(ol){padding-left:24px}
.markdown-content :deep(a){color:var(--md-primary);text-decoration:underline}
.markdown-content :deep(img){max-width:100%}
/* A rendered SVG figure: the picture is the content, the source is a disclosure under it. */
.markdown-content :deep(.md-svg){margin:14px 0;display:flex;flex-direction:column;gap:6px}
.markdown-content :deep(.md-svg>img){max-width:100%;border-radius: var(--md-shape-medium);background:var(--md-surface-container-low);padding:8px}
.markdown-content :deep(.md-svg-src>summary){cursor:pointer;font-size:var(--md-type-label-small-size);color:var(--md-on-surface-variant);list-style:none}
.markdown-content :deep(.md-svg-src>summary::-webkit-details-marker){display:none}
.markdown-content :deep(.md-svg-src>summary)::before{content:'▸ ';display:inline-block}
.markdown-content :deep(.md-svg-src[open]>summary)::before{content:'▾ '}
.markdown-content :deep(h1),.markdown-content :deep(h2),.markdown-content :deep(h3){margin:16px 0 8px}

.markdown-content :deep(.hljs-comment),.markdown-content :deep(.hljs-quote){color:#6a737d}
.markdown-content :deep(.hljs-keyword),.markdown-content :deep(.hljs-selector-tag),.markdown-content :deep(.hljs-doctag),.markdown-content :deep(.hljs-formula){color:#d73a49}
.markdown-content :deep(.hljs-string),.markdown-content :deep(.hljs-regexp),.markdown-content :deep(.hljs-addition){color:#032f62}
.markdown-content :deep(.hljs-number),.markdown-content :deep(.hljs-literal),.markdown-content :deep(.hljs-attr),.markdown-content :deep(.hljs-attribute),.markdown-content :deep(.hljs-built_in),.markdown-content :deep(.hljs-selector-attr),.markdown-content :deep(.hljs-selector-pseudo),.markdown-content :deep(.hljs-meta .hljs-keyword){color:#005cc5}
.markdown-content :deep(.hljs-title),.markdown-content :deep(.hljs-section),.markdown-content :deep(.hljs-name),.markdown-content :deep(.hljs-selector-id),.markdown-content :deep(.hljs-selector-class){color:#6f42c1}
.markdown-content :deep(.hljs-variable),.markdown-content :deep(.hljs-template-variable),.markdown-content :deep(.hljs-symbol),.markdown-content :deep(.hljs-bullet),.markdown-content :deep(.hljs-link){color:#e36209}
.markdown-content :deep(.hljs-tag),.markdown-content :deep(.hljs-meta),.markdown-content :deep(.hljs-deletion){color:#22863a}
.markdown-content :deep(.hljs-type),.markdown-content :deep(.hljs-class .hljs-title),.markdown-content :deep(.hljs-params){color:#005cc5}
</style>
<style>

html[data-theme="dark"] .markdown-content .hljs-comment,html[data-theme="dark"] .markdown-content .hljs-quote{color:#8b949e}
html[data-theme="dark"] .markdown-content .hljs-keyword,html[data-theme="dark"] .markdown-content .hljs-selector-tag,html[data-theme="dark"] .markdown-content .hljs-doctag,html[data-theme="dark"] .markdown-content .hljs-formula{color:#ff7b72}
html[data-theme="dark"] .markdown-content .hljs-string,html[data-theme="dark"] .markdown-content .hljs-regexp,html[data-theme="dark"] .markdown-content .hljs-addition{color:#a5d6ff}
html[data-theme="dark"] .markdown-content .hljs-number,html[data-theme="dark"] .markdown-content .hljs-literal,html[data-theme="dark"] .markdown-content .hljs-attr,html[data-theme="dark"] .markdown-content .hljs-attribute,html[data-theme="dark"] .markdown-content .hljs-built_in,html[data-theme="dark"] .markdown-content .hljs-selector-attr,html[data-theme="dark"] .markdown-content .hljs-selector-pseudo,html[data-theme="dark"] .markdown-content .hljs-meta .hljs-keyword{color:#79c0ff}
html[data-theme="dark"] .markdown-content .hljs-title,html[data-theme="dark"] .markdown-content .hljs-section,html[data-theme="dark"] .markdown-content .hljs-name,html[data-theme="dark"] .markdown-content .hljs-selector-id,html[data-theme="dark"] .markdown-content .hljs-selector-class{color:#d2a8ff}
html[data-theme="dark"] .markdown-content .hljs-variable,html[data-theme="dark"] .markdown-content .hljs-template-variable,html[data-theme="dark"] .markdown-content .hljs-symbol,html[data-theme="dark"] .markdown-content .hljs-bullet,html[data-theme="dark"] .markdown-content .hljs-link{color:#ffa657}
html[data-theme="dark"] .markdown-content .hljs-tag,html[data-theme="dark"] .markdown-content .hljs-meta,html[data-theme="dark"] .markdown-content .hljs-deletion{color:#7ee787}
html[data-theme="dark"] .markdown-content .hljs-type,html[data-theme="dark"] .markdown-content .hljs-class .hljs-title,html[data-theme="dark"] .markdown-content .hljs-params{color:#79c0ff}
</style>
