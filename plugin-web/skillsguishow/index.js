// Plugin-native Skills GUI (scheme C) → core/data/plugin-ui/skillsguishow/.
// Fully self-contained Material 3 Expressive page. Uses an `skg-` namespace so
// no platform/global styles leak in, and replaces its <style> on every load.
// Bare `vue` import comes from the WebUI importmap → host bridge.
// `@0kay/host` provides the shared i18n composer; this plugin's copy ships as
// Android-style strings/ resources (copied next to the bundle at build time)
// and the WebUI merges them under the `skillsguishow` namespace.
import { h, ref, onMounted, onUnmounted, computed } from 'vue'
import { i18n } from '@0kay/host'

// Fallback copy (the pre-i18n Chinese strings). Used until the host merges the
// plugin's strings/ resources, or if a key is missing there, so the UI never
// renders raw key paths.
const FALLBACK = {
  title: '技能管理',
  subtitle: '浏览、上传、删除 Agent 技能。技能由 Agent 插件加载；在对话框输入 /技能名 可强制套用该技能。',
  refresh: '刷新',
  refreshing: '刷新中…',
  uploadFolder: '上传文件夹',
  uploadSkill: '上传技能',
  collapseUpload: '收起上传',
  statTotal: '技能总数',
  statTotalHint: '含内置与文件技能',
  statFile: '文件技能',
  statFileHint: '可编辑、可删除',
  statBuiltin: '内置技能',
  statBuiltinHint: 'code / research / general',
  statDir: '技能目录',
  dirValue: '目录',
  uploadTitle: '上传 / 覆盖技能',
  uploadHint: '单个 Markdown 文件或直接粘贴内容。名称仅限英文、数字、-、_，将成为 /斜杠调用名。',
  namePlaceholder: '技能名，例如 code-review',
  pickFile: '选择 .md 文件',
  contentPlaceholder: '# 技能名\n\n一句话描述。\n\n1. 步骤…',
  batchImport: '批量导入',
  batchImportHint: '选择包含多个 .md 的整个文件夹，逐个创建或覆盖（文件名即技能名）。',
  chooseFolder: '选择文件夹',
  uploading: '上传中…',
  cancel: '取消',
  saveSkill: '保存技能',
  searchAria: '搜索技能',
  searchPlaceholder: '搜索技能名称、描述或标签…',
  emptyErrorTitle: '无法读取技能列表',
  emptyErrorHint: '确认 Agent 在线后重试。',
  emptyNoMatch: '没有匹配的技能',
  emptyNoneTitle: '暂无技能',
  emptyNoneHint: '点击右上角「上传技能」或「上传文件夹」创建。',
  pillBuiltin: '内置',
  pillFile: '文件',
  noDesc: '（无描述）',
  slashHint: '对话输入 /{name}',
  delete: '删除',
  confirmDelete: '确认删除？',
  close: '关闭',
  saved: '已保存 {name}',
  deleted: '已删除 {name}',
  folderNoMd: '所选文件夹里没有找到 .md 文件',
  folderDone: '文件夹上传完成：成功 {ok} 个',
  folderDoneFailed: '文件夹上传完成：成功 {ok} 个 · 失败 {failed} 个',
  progress: '{done}/{total} · {name}',
}

function tr(key, named) {
  const full = `skillsguishow.${key}`
  let out = null
  try {
    const msg = i18n.global.t(full, named ?? {})
    // vue-i18n returns the key path itself when the messages are not (yet)
    // merged — fall back to the built-in copy in that case.
    if (msg && msg !== full) return msg
  } catch { /* host bridge unavailable */ }
  out = FALLBACK[key] ?? key
  if (named) {
    for (const [k, v] of Object.entries(named)) out = out.split(`{${k}}`).join(String(v))
  }
  return out
}

const CSS = `
/* ============ Skills GUI · Material 3 Expressive ============ */
#app .skg{
  --skg-spring:cubic-bezier(.22,1.3,.36,1);
  height:100%;overflow-y:auto;box-sizing:border-box;
  padding:clamp(22px,3vw,44px);
  color:var(--md-on-surface);font-family:var(--font-family);
  background:
    radial-gradient(1100px 560px at 105% -12%,color-mix(in srgb,var(--md-primary) 12%,transparent),transparent 62%),
    radial-gradient(760px 420px at -8% 108%,color-mix(in srgb,var(--md-tertiary) 10%,transparent),transparent 60%),
    var(--md-surface);
}
#app .skg *{box-sizing:border-box}
#app .skg h1,#app .skg h2,#app .skg p{margin:0}
#app .skg button{font-family:inherit;position:static;min-height:0;isolation:auto}

/* ---------- Hero ---------- */
.skg-hero{
  position:relative;overflow:hidden;display:flex;justify-content:space-between;align-items:flex-start;gap:22px;flex-wrap:wrap;
  padding:clamp(24px,2.6vw,34px);border-radius:var(--md-shape-xl-increased);margin-bottom:22px;
  background:
    radial-gradient(520px 260px at 100% 0%,color-mix(in srgb,var(--md-tertiary) 18%,transparent),transparent 70%),
    linear-gradient(135deg,var(--md-primary-container),color-mix(in srgb,var(--md-primary-container) 45%,var(--md-surface-container-high)));
  color:var(--md-on-primary-container);box-shadow:var(--shadow-1);
  animation:skg-rise var(--duration-medium,220ms) var(--skg-spring) both;
}
.skg-hero-main{display:flex;gap:18px;align-items:flex-start;min-width:0}
.skg-logo{
  width:60px;height:60px;flex-shrink:0;display:grid;place-items:center;border-radius:var(--md-shape-large-increased) var(--md-shape-large-increased) var(--md-shape-large-increased) var(--md-shape-small);
  background:var(--md-primary);color:var(--md-on-primary);
  box-shadow:0 10px 24px color-mix(in srgb,var(--md-primary) 32%,transparent);
}
.skg-eyebrow{display:inline-block;margin-bottom:10px;padding:4px 12px;border-radius:var(--md-shape-full);background:color-mix(in srgb,var(--md-on-primary-container) 10%,transparent);font:var(--md-type-label-small-emphasized-font);font-family:ui-monospace,monospace;letter-spacing:.16em}
.skg-hero h1{font-size:clamp(24px,2.8vw,34px);font-weight:700;letter-spacing:-.02em}
.skg-sub{margin-top:10px;font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking);opacity:.82;max-width:62ch}
.skg-hero-actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center}

/* ---------- Buttons ---------- */
#app .skg .skg-btn{
  min-height:48px;height:48px;padding:0 22px;border:0;border-radius:var(--md-shape-full);position:relative;overflow:hidden;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  font:var(--md-type-label-large-emphasized-font);letter-spacing:var(--md-type-label-large-emphasized-tracking);color:var(--md-on-surface);background:var(--md-surface-container-high);
  transition:transform var(--spring-spatial),background-color var(--md-spring-expressive-fast-effects-dur) var(--md-spring-flat),box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);
}
#app .skg .skg-btn::after{
  content:'';position:absolute;inset:0;border-radius:inherit;background:currentColor;opacity:0;pointer-events:none;
  transition:opacity var(--md-spring-expressive-fast-effects-dur) var(--md-spring-flat);
}
#app .skg .skg-btn:disabled{opacity:.5;cursor:not-allowed}
@media (hover: hover) and (pointer: fine){
  #app .skg .skg-btn:hover:not(:disabled){transform:translateY(-2px);box-shadow:var(--shadow-2)}
  #app .skg .skg-btn:hover:not(:disabled)::after{opacity:var(--md-state-hover)}
}
#app .skg .skg-btn:focus-visible{outline:2px solid var(--md-primary);outline-offset:2px}
#app .skg .skg-btn:focus-visible::after{opacity:var(--md-state-focus)}
#app .skg .skg-btn.skg-primary{background:var(--md-primary);color:var(--md-on-primary);box-shadow:0 8px 20px color-mix(in srgb,var(--md-primary) 32%,transparent)}
#app .skg .skg-btn.skg-tonal{background:var(--md-secondary-container);color:var(--md-on-secondary-container)}
#app .skg .skg-btn.skg-danger{background:var(--md-error-container);color:var(--md-on-error-container)}
#app .skg .skg-btn.skg-sm{min-height:48px;padding:0 15px;font:var(--md-type-label-medium-emphasized-font);letter-spacing:var(--md-type-label-medium-emphasized-tracking)}

/* ---------- Banners ---------- */
.skg-banner{
  padding:13px 18px;border-radius:var(--md-shape-large-increased);font:var(--md-type-body-medium-emphasized-font);letter-spacing:var(--md-type-body-medium-emphasized-tracking);margin-bottom:14px;
  display:flex;align-items:flex-start;justify-content:space-between;gap:12px;
  animation:skg-rise var(--duration-medium,220ms) var(--skg-spring) both;
}
.skg-banner.err{background:var(--md-error-container);color:var(--md-on-error-container)}
.skg-banner.ok{background:var(--md-success-container);color:var(--md-on-success-container)}
.skg-banner-close{
  flex-shrink:0;position:relative;width:26px;height:26px;margin:-4px -6px 0 0;display:grid;place-items:center;
  border:0;border-radius:var(--md-shape-full);background:transparent;color:inherit;cursor:pointer;font-size:16px;line-height:1;
  opacity:.65;transition:opacity var(--md-spring-expressive-fast-effects-dur) var(--md-spring-flat),background-color var(--md-spring-expressive-fast-effects-dur) var(--md-spring-flat);
}
.skg-banner-close::after{content:'';position:absolute;inset:-11px;border-radius:var(--md-shape-full)}
.skg-banner-close:hover{opacity:1;background:color-mix(in srgb,currentColor 12%,transparent)}
.skg-banner-close:focus-visible{outline:2px solid var(--md-primary);outline-offset:2px}

/* ---------- Stats ---------- */
.skg-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(178px,1fr));gap:18px;margin-bottom:22px}
.skg-stat{
  padding:20px;border-radius:var(--md-shape-xl);display:flex;flex-direction:column;gap:8px;
  box-shadow:var(--shadow-1);animation:skg-rise var(--duration-medium,220ms) var(--skg-spring) both;
  transition:transform var(--spring-spatial),box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);
}
@media (hover: hover) and (pointer: fine){
  .skg-stat:hover{transform:translateY(-3px);box-shadow:var(--shadow-2)}
}
.skg-stat .skg-ic{width:40px;height:40px;border-radius:var(--md-shape-large) var(--md-shape-large) var(--md-shape-large) var(--md-shape-xs);display:grid;place-items:center;background:color-mix(in srgb,currentColor 14%,transparent)}
.skg-stat b{font:var(--md-type-title-large-emphasized-font);letter-spacing:var(--md-type-title-large-emphasized-tracking)}
.skg-stat span{font:var(--md-type-label-medium-emphasized-font);letter-spacing:var(--md-type-label-medium-emphasized-tracking);text-transform:uppercase;opacity:.78}
.skg-stat.t1{background:var(--md-primary-container);color:var(--md-on-primary-container)}
.skg-stat.t2{background:var(--md-secondary-container);color:var(--md-on-secondary-container)}
.skg-stat.t3{background:var(--md-tertiary-container);color:var(--md-on-tertiary-container)}
.skg-stat.t4{background:var(--md-surface-container-low);color:var(--md-on-surface)}
.skg-stat.t4 .skg-ic{background:var(--md-surface-container-high)}
.skg-dir{font:var(--md-type-label-small-font);font-family:ui-monospace,monospace;word-break:break-all;opacity:.85;margin-top:2px}

/* ---------- Upload panel ---------- */
.skg-upload{
  padding:24px;border-radius:var(--md-shape-xl);margin-bottom:22px;display:flex;flex-direction:column;gap:14px;
  background:var(--md-surface-container-low);border:1px solid color-mix(in srgb,var(--md-outline-variant) 50%,transparent);
  box-shadow:var(--shadow-1);animation:skg-rise var(--duration-medium,220ms) var(--skg-spring) both;
}
.skg-upload h2{font:var(--md-type-title-medium-emphasized-font);letter-spacing:var(--md-type-title-medium-emphasized-tracking)}
.skg-hint{font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking);color:var(--md-on-surface-variant)}
.skg-upload input[type=text],.skg-textarea,.skg-search input{
  width:100%;border:1px solid transparent;border-radius:var(--md-shape-large);background-color:var(--md-surface-container-high);
  color:var(--md-on-surface);font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking);outline:none;
  transition:background-color var(--md-spring-expressive-fast-effects-dur) var(--md-spring-flat),border-color var(--md-spring-expressive-fast-effects-dur) var(--md-spring-flat),box-shadow var(--md-spring-expressive-fast-effects-dur) var(--md-spring-flat);
}
.skg-upload input[type=text],.skg-search input{height:50px;padding:0 16px}
.skg-textarea{min-height:150px;padding:14px 16px;line-height:1.6;resize:vertical}
.skg-upload input[type=text]:focus-visible,.skg-textarea:focus-visible,.skg-search input:focus-visible{
  border-color:var(--md-primary);background-color:var(--md-surface-container-lowest);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--md-primary) 16%,transparent);
}
.skg-upload-row{display:flex;gap:12px;flex-wrap:wrap;align-items:center}
.skg-upload-row input[type=text]{flex:1;min-width:200px}
.skg-file{
  display:inline-flex;align-items:center;gap:8px;height:50px;padding:0 18px;border-radius:var(--md-shape-large);cursor:pointer;
  background:var(--md-surface-container-high);color:var(--md-on-surface);font:var(--md-type-label-large-emphasized-font);letter-spacing:var(--md-type-label-large-emphasized-tracking);
  transition:background-color var(--md-spring-expressive-fast-effects-dur) var(--md-spring-flat);
}
.skg-file:hover{background:var(--md-surface-container-highest)}
.skg-file input{display:none}
.skg-folder{
  display:flex;align-items:center;gap:16px;flex-wrap:wrap;
  padding:16px 18px;border-radius:var(--md-shape-large-increased);
  background:var(--md-secondary-container);color:var(--md-on-secondary-container);
}
.skg-folder b{font:var(--md-type-title-small-emphasized-font);letter-spacing:var(--md-type-title-small-emphasized-tracking)}
.skg-folder span{flex:1;min-width:180px;font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking);opacity:.88}
.skg-folder .skg-btn{min-height:48px;padding:0 18px;background:var(--md-on-secondary-container);color:var(--md-secondary-container)}
/* Batch-import progress bar (percent fill while a folder upload runs) */
.skg-progress{
  flex:1 1 100%;height:8px;border-radius:var(--md-shape-full);overflow:hidden;
  background:color-mix(in srgb,var(--md-on-secondary-container) 22%,transparent);
}
.skg-progress-fill{
  height:100%;border-radius:var(--md-shape-full);background:var(--md-on-secondary-container);
  transition:width var(--spring-spatial);
}
.skg-upload-actions{display:flex;justify-content:flex-end;gap:10px}

/* ---------- Toolbar ---------- */
.skg-toolbar{display:flex;gap:14px;align-items:center;margin-bottom:18px;flex-wrap:wrap}
.skg-search{position:relative;flex:1;min-width:220px;display:flex;align-items:center}
.skg-search svg{position:absolute;left:16px;color:var(--md-on-surface-variant);pointer-events:none}
.skg-search input{padding-left:46px}
.skg-count{
  flex-shrink:0;height:34px;padding:0 14px;border-radius:var(--md-shape-full);display:inline-flex;align-items:center;
  background:var(--md-surface-container-high);color:var(--md-on-surface-variant);font:var(--md-type-label-medium-emphasized-font);letter-spacing:var(--md-type-label-medium-emphasized-tracking);
}

/* ---------- Cards ---------- */
.skg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(304px,1fr));gap:18px;padding-bottom:20px}
.skg-card{
  position:relative;padding:22px;border-radius:var(--md-shape-xl);display:flex;flex-direction:column;gap:14px;
  background:var(--md-surface-container-low);border:1px solid color-mix(in srgb,var(--md-outline-variant) 50%,transparent);
  box-shadow:var(--shadow-1);animation:skg-rise var(--duration-medium,220ms) var(--skg-spring) both;
  transition:transform var(--spring-spatial),box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),border-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),border-radius var(--md-spring-expressive-default-spatial-dur) var(--md-spring-soft);
}
@media (hover: hover) and (pointer: fine){
  .skg-card:hover{transform:translateY(-4px);box-shadow:var(--shadow-3);border-color:color-mix(in srgb,var(--md-primary) 32%,var(--md-outline-variant));border-radius:var(--md-shape-xl) var(--md-shape-xl) var(--md-shape-xl) var(--md-shape-small)}
}
.skg-card-top{display:flex;justify-content:space-between;align-items:center;gap:10px}
.skg-name{font:var(--md-type-label-medium-emphasized-font);font-family:ui-monospace,monospace;letter-spacing:var(--md-type-label-medium-emphasized-tracking);color:var(--md-on-primary-container);background:var(--md-primary-container);padding:7px 13px;border-radius:var(--md-shape-full)}
.skg-pill{
  flex-shrink:0;height:30px;padding:0 12px;border-radius:var(--md-shape-full);display:inline-flex;align-items:center;
  font:var(--md-type-label-medium-emphasized-font);letter-spacing:var(--md-type-label-medium-emphasized-tracking);background:var(--md-surface-container-high);color:var(--md-on-surface-variant);
}
.skg-pill.builtin{background:var(--md-secondary-container);color:var(--md-on-secondary-container)}
.skg-desc{font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking);white-space:pre-wrap;color:var(--md-on-surface);flex:1;overflow-wrap:anywhere}
.skg-tags{display:flex;gap:6px;flex-wrap:wrap}
.skg-chip{height:26px;padding:0 11px;border-radius:var(--md-shape-full);display:inline-flex;align-items:center;font:var(--md-type-label-medium-emphasized-font);letter-spacing:var(--md-type-label-medium-emphasized-tracking);background:var(--md-primary-container);color:var(--md-on-primary-container)}
.skg-card-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:auto}
.skg-slash{font:var(--md-type-label-small-font);font-family:ui-monospace,monospace;color:var(--md-on-surface-variant)}

/* ---------- Empty ---------- */
.skg-empty{padding:64px 24px;text-align:center;border-radius:var(--md-shape-xl-increased);background:var(--md-surface-container);color:var(--md-on-surface-variant)}
.skg-empty b{display:block;font:var(--md-type-title-medium-emphasized-font);letter-spacing:var(--md-type-title-medium-emphasized-tracking);color:var(--md-on-surface)}
.skg-empty p{margin-top:8px;font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking)}

@keyframes skg-rise{from{opacity:0;transform:translateY(16px) scale(.985)}to{opacity:1;transform:none}}
@media(max-width:860px){
  #app .skg{padding:var(--space-lg)}
  .skg-hero{display:block}
  .skg-hero-actions{margin-top:16px}
  .skg-grid{grid-template-columns:1fr}
}
@media (prefers-reduced-motion: reduce){
  #app .skg *, #app .skg *::before, #app .skg *::after{
    animation-duration:.01ms !important;
    animation-iteration-count:1 !important;
    transition-duration:.01ms !important;
    scroll-behavior:auto !important;
  }
  .skg-stat:hover,
  .skg-card:hover,
  #app .skg .skg-btn:hover:not(:disabled){transform:none}
}
`

function ensureStyle() {
  if (typeof document === 'undefined') return
  // Always install the latest CSS — the module may be re-imported under a new
  // cache-busting URL while an old <style> element is still in <head>.
  const stale = document.getElementById('skillsguishow-style')
  if (stale && stale.textContent === CSS) return
  if (stale) stale.remove()
  const el = document.createElement('style')
  el.id = 'skillsguishow-style'
  el.textContent = CSS
  document.head.appendChild(el)
}

async function api(method, url, body) {
  const init = { method, headers: { 'Content-Type': 'application/json' } }
  if (body !== undefined) init.body = JSON.stringify(body)
  const res = await fetch(url, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.success === false) {
    throw new Error(data.error || `${method} ${url} → ${res.status}`)
  }
  return data.result !== undefined && data.result !== null ? data.result : data
}

function skillName(filename) {
  return String(filename || '')
    .replace(/\.md$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

const icon = (paths, size = 22) =>
  h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none' },
    paths.map((d) => h('path', { d, stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })))

export default {
  name: 'SkillsGuiShowPage',
  setup() {
    ensureStyle()
    const skills = ref([])
    const dir = ref('')
    const error = ref('')
    const flash = ref('')
    const busy = ref(false)
    const query = ref('')
    const showUpload = ref(false)
    const newName = ref('')
    const newContent = ref('')
    const deleting = ref('')
    const folderInput = ref(null)
    // Batch-import progress bar state (0 total = not importing).
    const folderDone = ref(0)
    const folderTotal = ref(0)
    const folderCurrent = ref('')
    const folderImporting = computed(() => folderTotal.value > 0)
    const folderPct = computed(() =>
      folderTotal.value ? Math.round((folderDone.value / folderTotal.value) * 100) : 0)

    let flashTimer = null
    function setFlash(message) {
      flash.value = message
      clearTimeout(flashTimer)
      // Success banners self-clear after 4s; errors stay until dismissed.
      flashTimer = setTimeout(() => { flash.value = '' }, 4000)
    }

    const visible = computed(() => {
      const q = query.value.trim().toLowerCase()
      if (!q) return skills.value
      return skills.value.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          (s.description || '').toLowerCase().includes(q) ||
          (s.tags || []).some((t) => String(t).toLowerCase().includes(q)),
      )
    })
    const fileCount = computed(() => skills.value.filter((s) => s.source !== 'builtin').length)
    const builtinCount = computed(() => skills.value.filter((s) => s.source === 'builtin').length)

    async function refresh() {
      busy.value = true
      error.value = ''
      try {
        const data = await api('GET', '/api/skills')
        skills.value = Array.isArray(data?.skills) ? data.skills : []
        dir.value = data?.dir || ''
      } catch (e) {
        error.value = String(e?.message || e)
      } finally {
        busy.value = false
      }
    }

    async function save() {
      if (!newName.value.trim() || !newContent.value.trim()) return
      busy.value = true
      error.value = ''
      flash.value = ''
      try {
        await api('POST', '/api/skills', { name: newName.value, content: newContent.value })
        setFlash(tr('saved', { name: newName.value.trim() }))
        newName.value = ''
        newContent.value = ''
        showUpload.value = false
        await refresh()
      } catch (e) {
        error.value = String(e?.message || e)
      } finally {
        busy.value = false
      }
    }

    // Two-step delete: first click arms ("确认删除？"), the second within 3s
    // fires; the arm auto-reverts after 3s and Esc cancels it.
    let deleteTimer = null
    function disarmDelete() {
      clearTimeout(deleteTimer)
      deleting.value = ''
    }
    function onKeydown(e) {
      if (e.key === 'Escape' && deleting.value) disarmDelete()
    }

    async function remove(name) {
      if (deleting.value !== name) {
        clearTimeout(deleteTimer)
        deleting.value = name
        deleteTimer = setTimeout(disarmDelete, 3000)
        return
      }
      disarmDelete()
      busy.value = true
      error.value = ''
      flash.value = ''
      try {
        await api('DELETE', `/api/skills?name=${encodeURIComponent(name)}`)
        setFlash(tr('deleted', { name }))
        await refresh()
      } catch (e) {
        error.value = String(e?.message || e)
      } finally {
        busy.value = false
      }
    }

    function pickFile(ev) {
      const file = ev.target.files && ev.target.files[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = () => {
        newContent.value = String(reader.result || '')
        if (!newName.value) newName.value = skillName(file.name)
      }
      reader.readAsText(file)
      ev.target.value = ''
    }

    async function uploadFolder(ev) {
      const files = Array.from(ev.target.files || [])
      ev.target.value = ''
      const mdFiles = files.filter((f) => /\.md$/i.test(f.name) || f.type === 'text/markdown' || f.type === 'text/plain')
      if (!mdFiles.length) { error.value = tr('folderNoMd'); return }
      busy.value = true
      error.value = ''
      flash.value = ''
      folderDone.value = 0
      folderTotal.value = mdFiles.length
      let ok = 0
      let failed = 0
      for (let i = 0; i < mdFiles.length; i++) {
        const file = mdFiles[i]
        const name = skillName(file.name)
        folderCurrent.value = name || file.name
        if (!name) { failed++; folderDone.value = i + 1; continue }
        try {
          const content = await file.text()
          await api('POST', '/api/skills', { name, content })
          ok++
        } catch { failed++ }
        folderDone.value = i + 1
      }
      folderTotal.value = 0
      folderCurrent.value = ''
      setFlash(failed ? tr('folderDoneFailed', { ok, failed }) : tr('folderDone', { ok }))
      showUpload.value = false
      await refresh()
      busy.value = false
    }

    onMounted(() => {
      refresh()
      window.addEventListener('keydown', onKeydown)
    })
    onUnmounted(() => {
      window.removeEventListener('keydown', onKeydown)
      clearTimeout(flashTimer)
      clearTimeout(deleteTimer)
    })

    const stat = (tone, ic, value, label, hint) =>
      h('div', { class: `skg-stat ${tone}` }, [
        h('span', { class: 'skg-ic' }, ic),
        h('b', {}, value),
        h('span', {}, label),
        hint ? h('div', { class: 'skg-dir' }, hint) : null,
      ])

    const bookIcon = () => icon(['M5 5.5A2.5 2.5 0 0 1 7.5 3H19v16H7.5A2.5 2.5 0 0 0 5 21.5v-16Z'])
    const fileIcon = () => icon(['M7 3h7l5 5v13H7z', 'M14 3v5h5'])
    const builtinIcon = () => icon(['M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5Z'])
    const folderIcon = () => icon(['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z'])
    const searchIcon = () => icon(['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z', 'm20 20-3.5-3.5'])
    const uploadIcon = () => icon(['M12 16V4', 'm7 9 5-5 5 5', 'M5 20h14'])
    const refreshIcon = () => icon(['M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5'])

    return () =>
      h('div', { class: 'skg' }, [
        h('input', { ref: folderInput, type: 'file', webkitdirectory: '', directory: '', multiple: true, style: 'display:none', onChange: uploadFolder }),

        h('header', { class: 'skg-hero' }, [
          h('div', { class: 'skg-hero-main' }, [
            h('span', { class: 'skg-logo' }, builtinIcon()),
            h('div', {}, [
              h('span', { class: 'skg-eyebrow' }, 'AGENT · SKILLS'),
              h('h1', {}, tr('title')),
              h('p', { class: 'skg-sub' }, tr('subtitle')),
            ]),
          ]),
          h('div', { class: 'skg-hero-actions' }, [
            h('button', { class: 'skg-btn skg-tonal', disabled: busy.value, onClick: refresh }, [refreshIcon(), busy.value ? tr('refreshing') : tr('refresh')]),
            h('button', { class: 'skg-btn skg-tonal', disabled: busy.value, onClick: () => folderInput.value?.click() }, [folderIcon(), tr('uploadFolder')]),
            h('button', { class: 'skg-btn skg-primary', onClick: () => (showUpload.value = !showUpload.value) }, [uploadIcon(), showUpload.value ? tr('collapseUpload') : tr('uploadSkill')]),
          ]),
        ]),

        error.value
          ? h('div', { class: 'skg-banner err' }, [
              h('span', {}, error.value),
              h('button', { class: 'skg-banner-close', 'aria-label': tr('close'), title: tr('close'), onClick: () => (error.value = '') }, '×'),
            ])
          : null,
        flash.value ? h('div', { class: 'skg-banner ok' }, flash.value) : null,

        h('section', { class: 'skg-stats' }, [
          stat('t1', bookIcon(), String(skills.value.length), tr('statTotal'), tr('statTotalHint')),
          stat('t2', fileIcon(), String(fileCount.value), tr('statFile'), tr('statFileHint')),
          stat('t3', builtinIcon(), String(builtinCount.value), tr('statBuiltin'), tr('statBuiltinHint')),
          stat('t4', folderIcon(), dir.value ? tr('dirValue') : '—', tr('statDir'), dir.value || '—'),
        ]),

        showUpload.value
          ? h('section', { class: 'skg-upload' }, [
              h('h2', {}, tr('uploadTitle')),
              h('p', { class: 'skg-hint' }, tr('uploadHint')),
              h('div', { class: 'skg-upload-row' }, [
                h('input', { type: 'text', placeholder: tr('namePlaceholder'), value: newName.value, onInput: (e) => (newName.value = e.target.value) }),
                h('label', { class: 'skg-file' }, [tr('pickFile'), h('input', { type: 'file', accept: '.md,text/markdown,text/plain', onChange: pickFile })]),
              ]),
              h('textarea', { class: 'skg-textarea', placeholder: tr('contentPlaceholder'), value: newContent.value, onInput: (e) => (newContent.value = e.target.value) }),
              h('div', { class: 'skg-folder' }, [
                h('b', {}, tr('batchImport')),
                h('span', {}, folderImporting.value
                  ? tr('progress', { done: folderDone.value, total: folderTotal.value, name: folderCurrent.value })
                  : tr('batchImportHint')),
                folderImporting.value
                  ? h('div', { class: 'skg-progress' }, [
                      h('div', { class: 'skg-progress-fill', style: { width: `${folderPct.value}%` } }),
                    ])
                  : null,
                h('button', { class: 'skg-btn', disabled: busy.value, onClick: () => folderInput.value?.click() }, folderImporting.value ? tr('uploading') : tr('chooseFolder')),
              ]),
              h('div', { class: 'skg-upload-actions' }, [
                h('button', { class: 'skg-btn skg-tonal', disabled: busy.value, onClick: () => (showUpload.value = false) }, tr('cancel')),
                h('button', { class: 'skg-btn skg-primary', disabled: busy.value || !newName.value.trim() || !newContent.value.trim(), onClick: save }, tr('saveSkill')),
              ]),
            ])
          : null,

        h('section', { class: 'skg-toolbar' }, [
          h('label', { class: 'skg-search' }, [searchIcon(), h('input', { 'aria-label': tr('searchAria'), placeholder: tr('searchPlaceholder'), value: query.value, onInput: (e) => (query.value = e.target.value) })]),
          h('span', { class: 'skg-count' }, `${visible.value.length} / ${skills.value.length}`),
        ]),

        visible.value.length === 0
          ? h('div', { class: 'skg-empty' }, [
              h('b', {}, error.value ? tr('emptyErrorTitle') : query.value ? tr('emptyNoMatch') : tr('emptyNoneTitle')),
              h('p', {}, error.value ? tr('emptyErrorHint') : tr('emptyNoneHint')),
            ])
          : h('section', { class: 'skg-grid' },
              visible.value.map((s, i) =>
                h('article', {
                  class: 'skg-card',
                  key: s.name,
                  // Staggered entrance: 40ms per index, capped at ~400ms. Newly
                  // matched/added cards replay the rise animation on mount.
                  style: { animationDelay: `${Math.min(i * 40, 400)}ms` },
                }, [
                  h('div', { class: 'skg-card-top' }, [
                    h('code', { class: 'skg-name' }, `/${s.name}`),
                    h('span', { class: `skg-pill${s.source === 'builtin' ? ' builtin' : ''}` }, s.source === 'builtin' ? tr('pillBuiltin') : tr('pillFile')),
                  ]),
                  h('p', { class: 'skg-desc' }, s.description || tr('noDesc')),
                  s.tags && s.tags.length ? h('div', { class: 'skg-tags' }, s.tags.map((t) => h('span', { class: 'skg-chip', key: t }, `#${t}`))) : null,
                  h('div', { class: 'skg-card-foot' }, [
                    h('span', { class: 'skg-slash' }, tr('slashHint', { name: s.name })),
                    // Built-in skills are managed by the plugin itself — no delete.
                    s.source !== 'builtin'
                      ? h('button', {
                          class: `skg-btn skg-sm ${deleting.value === s.name ? 'skg-danger' : 'skg-tonal'}`,
                          disabled: busy.value,
                          onClick: () => remove(s.name),
                        }, deleting.value === s.name ? tr('confirmDelete') : tr('delete'))
                      : null,
                  ]),
                ]),
              ),
            ),
      ])
  },
}
