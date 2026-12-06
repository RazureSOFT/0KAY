<script setup lang="ts">
import { computed, ref, nextTick, onMounted, onUnmounted, watch } from 'vue'
import {useI18n} from 'vue-i18n'
import {uid} from '../uid'
const {t}=useI18n()
defineOptions({ inheritAttrs:false })
type Option = { value: string; label: string; disabled?: boolean }
const props = withDefaults(defineProps<{ modelValue?: string; options: Array<string | Option>; disabled?: boolean; placeholder?: string; ariaLabel?: string; searchable?: boolean; inputId?: string }>(), { modelValue:'', placeholder:'', disabled:false, searchable:false })
const emit = defineEmits<{ 'update:modelValue':[value:string]; change:[value:string]; focus:[event:FocusEvent]; open:[] }>()
const trigger=ref<HTMLButtonElement|null>(null), menu=ref<HTMLElement|null>(null), searchInput=ref<HTMLInputElement|null>(null)
const opened=ref(false),active=ref(-1),position=ref<Record<string,string>>({}),upwards=ref(false)
const searchQuery=ref('')
const id=uid('select')
const items=computed<Option[]>(()=>props.options.map(option=>typeof option==='string'?{value:option,label:option}:option))
const visible=computed<Option[]>(()=>{
 if(!props.searchable||!searchQuery.value.trim())return items.value
 const needle=searchQuery.value.trim().toLocaleLowerCase()
 return items.value.filter(item=>item.label.toLocaleLowerCase().includes(needle)||item.value.toLocaleLowerCase().includes(needle))
})
const label=computed(()=>items.value.find(item=>item.value===props.modelValue)?.label || props.modelValue || props.placeholder || t('appSelect.placeholder'))
let typeAhead='',lastKey=0
function layout(){
 const rect=trigger.value?.getBoundingClientRect();if(!rect)return
 const height=window.visualViewport?.height || innerHeight,width=window.visualViewport?.width || innerWidth
 const below=height-rect.bottom-10,above=rect.top-10
 const estimate=visible.value.length*46+(props.searchable?58:12)
 upwards.value=below<Math.min(280,estimate)&&above>below
 const maxHeight=Math.max(48,Math.min(340,upwards.value?above:below))
 const menuWidth=Math.min(Math.max(rect.width,220),width-16)
 position.value={position:'fixed',left:`${Math.max(8,Math.min(rect.left,width-menuWidth-8))}px`,width:`${menuWidth}px`,maxHeight:`${maxHeight}px`,...(upwards.value?{bottom:`${height-rect.top+8}px`}:{top:`${rect.bottom+8}px`})}
}
function close(restore=false){opened.value=false;searchQuery.value='';typeAhead='';if(restore)trigger.value?.focus()}
async function show(){
 if(props.disabled||opened.value)return
 opened.value=true;searchQuery.value=''
 active.value=visible.value.findIndex(item=>item.value===props.modelValue&&!item.disabled)
 if(active.value<0)active.value=visible.value.findIndex(item=>!item.disabled)
 layout();emit('open');await nextTick()
 if(props.searchable)searchInput.value?.focus()
 reveal()
}
function reveal(){menu.value?.querySelector<HTMLElement>(`[data-index="${active.value}"]`)?.scrollIntoView({block:'nearest'})}
function choose(index:number){const item=visible.value[index];if(!item||item.disabled)return;emit('update:modelValue',item.value);emit('change',item.value);close(true)}
async function keydown(event:KeyboardEvent){
 if(props.disabled||event.isComposing)return
 if(event.key==='Tab'){close();return}
 if(event.key==='Escape'){if(opened.value){event.preventDefault();close(true)}return}
 if(['ArrowDown','ArrowUp','Home','End','Enter',' '].includes(event.key)){
  if(props.searchable&&event.key===' '&&event.target===searchInput.value)return
  event.preventDefault()
  if(!opened.value){await show();return}
  if(event.key==='Enter'){choose(active.value);return}
  const enabled=visible.value.map((item,index)=>item.disabled?-1:index).filter(index=>index>=0)
  if(!enabled.length)return
  const current=enabled.indexOf(active.value)
  active.value=event.key==='Home'?enabled[0]:event.key==='End'?enabled[enabled.length-1]:enabled[(current+(event.key==='ArrowDown'?1:-1)+enabled.length)%enabled.length]
  await nextTick();reveal();return
 }
 if(!props.searchable&&event.key.length===1&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
  await show();const now=Date.now();typeAhead=now-lastKey>700?event.key:typeAhead+event.key;lastKey=now
  const index=visible.value.findIndex(item=>!item.disabled&&item.label.toLocaleLowerCase().startsWith(typeAhead.toLocaleLowerCase()))
  if(index>=0){active.value=index;await nextTick();reveal()}
 }
}
function outside(event:PointerEvent){const node=event.target as Node;if(!trigger.value?.contains(node)&&!menu.value?.contains(node))close()}
function scroll(event:Event){if(opened.value&&(!(event.target instanceof Node)||!menu.value?.contains(event.target)))layout()}
watch(()=>props.disabled,value=>{if(value)close()})
watch(visible,()=>{if(opened.value){if(active.value>=visible.value.length)active.value=visible.value.findIndex(item=>!item.disabled);nextTick(layout)}})
watch(searchQuery,()=>{if(opened.value){active.value=visible.value.findIndex(item=>!item.disabled);nextTick(reveal)}})
onMounted(()=>{document.addEventListener('pointerdown',outside,true);window.addEventListener('resize',layout);window.addEventListener('scroll',scroll,true)})
onUnmounted(()=>{document.removeEventListener('pointerdown',outside,true);window.removeEventListener('resize',layout);window.removeEventListener('scroll',scroll,true)})
</script>
<template>
 <div v-bind="$attrs" class="app-select" :class="{ 'is-disabled':disabled, 'is-open':opened }">
  <button ref="trigger" type="button" class="app-select-trigger" :id="inputId || undefined" role="combobox" aria-haspopup="listbox" :aria-expanded="opened" :aria-controls="opened?id:undefined" :aria-activedescendant="opened&&active>=0?`${id}-${active}`:undefined" :aria-label="ariaLabel" :disabled="disabled" @click="opened?close():show()" @keydown="keydown" @focus="emit('focus',$event)">
   <span class="app-select-value">{{ label }}</span><span class="app-select-chevron" aria-hidden="true"><svg :class="{'is-open':opened}" width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
  </button>
  <Teleport to="body"><Transition name="select-menu"><div v-if="opened" :id="id" ref="menu" class="app-select-menu" :class="{'opens-up':upwards}" :style="position" role="listbox" :aria-label="ariaLabel || t('appSelect.label')" @pointerdown.prevent>
   <label v-if="searchable" class="app-select-search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="1.8"/><path d="m20 20-3.5-3.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><input ref="searchInput" v-model="searchQuery" type="text" :placeholder="t('appSelect.searchPlaceholder')" @keydown="keydown" /></label>
   <div v-for="(item,index) in visible" :id="`${id}-${index}`" :key="`${item.value}:${index}`" role="option" :aria-selected="item.value===modelValue" :aria-disabled="!!item.disabled" :data-index="index" class="app-select-option" :class="{highlighted:active===index,selected:item.value===modelValue,disabled:item.disabled}" @pointermove="!item.disabled&&(active=index)" @click.stop="choose(index)"><span>{{ item.label }}</span><span v-if="item.value===modelValue" class="app-select-check" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="m5 12 4 4L19 6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span></div>
   <div v-if="!items.length" class="app-select-empty">{{ t('appSelect.empty') }}</div>
   <div v-else-if="!visible.length" class="app-select-empty">{{ t('appSelect.noMatches') }}</div>
  </div></Transition></Teleport>
 </div>
</template>
<style>

#app .app-select{min-width:0;position:relative;font-size:inherit}
#app .app-select.input{padding:0;border:0;min-height:0;background:transparent}
#app .app-select-trigger{
 display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;
 min-height:52px;padding:0 14px 0 16px;border:1px solid transparent;border-radius: var(--md-shape-large);
 background-color:var(--md-surface-container-high);color:var(--md-on-surface);
 font:inherit;font-size:var(--font-size-base);text-align:left;cursor:pointer;box-shadow:none;
 transition:background-color var(--duration-short) var(--ease-out),border-color var(--duration-short) var(--ease-out),box-shadow var(--duration-medium) var(--ease-out);
}
#app .app-select-trigger:hover:not(:disabled){background-color:var(--md-surface-container-highest)}
#app .app-select-trigger[aria-expanded="true"],#app .app-select-trigger:focus-visible{
 border-color:var(--md-primary);background-color:var(--md-surface-container-lowest);
 box-shadow:0 0 0 3px color-mix(in srgb,var(--md-primary) 16%,transparent);outline:none;
}
#app .app-select-trigger:disabled{opacity:.5;cursor:not-allowed}
.app-select-value{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.app-select-chevron{flex-shrink:0;width:26px;height:26px;display:grid;place-items:center;border-radius: var(--md-shape-full);color:var(--md-on-surface-variant);transition:transform var(--duration-medium) var(--ease-spring),background-color var(--duration-short) var(--ease-out)}
#app .app-select-trigger:hover .app-select-chevron{background:color-mix(in srgb,var(--md-on-surface) 8%,transparent)}
.app-select-chevron svg{transition:transform var(--duration-medium) var(--ease-spring)}
.app-select-chevron svg.is-open{transform:rotate(180deg)}
.app-select-menu{
 position:fixed;z-index:var(--z-popover,5000);overflow-y:auto;overscroll-behavior:contain;
 padding:8px;border:1px solid color-mix(in srgb,var(--md-outline-variant) 55%,transparent);
 border-radius: var(--md-shape-xl);background:var(--md-surface-container-low);color:var(--md-on-surface);
 box-shadow:0 18px 50px -12px color-mix(in srgb,var(--md-scrim,#000) 45%,transparent),0 4px 14px -4px #16244026;
 font-family:var(--font-family);font-size:14px;transform-origin:top;
}
.app-select-menu.opens-up{transform-origin:bottom}
.app-select-option{
 display:flex;justify-content:space-between;align-items:center;gap:12px;
 min-height:48px;padding:0 14px;border-radius: var(--md-shape-large);cursor:pointer;
 overflow-wrap:anywhere;line-height:1.4;color:var(--md-on-surface);
 transition:background-color var(--duration-short) var(--ease-out),border-radius var(--duration-medium) var(--ease-out),color var(--duration-short) var(--ease-out);
}
.app-select-option>span{min-width:0}
.app-select-check{flex-shrink:0;width:24px;height:24px;display:grid;place-items:center;border-radius: var(--md-shape-full);color:var(--md-primary)}
.app-select-option.highlighted{background:color-mix(in srgb,var(--md-on-surface) 8%,transparent)}
.app-select-option.selected{background:var(--md-primary-container);color:var(--md-on-primary-container);font-weight: var(--md-type-weight-medium)}
.app-select-option.selected .app-select-check{background:var(--md-primary);color:var(--md-on-primary)}
.app-select-option.selected.highlighted{background:color-mix(in srgb,var(--md-primary-container) 88%,var(--md-primary) 12%)}
.app-select-option.disabled{opacity:.4;cursor:not-allowed}
.app-select-search{position:sticky;top:-8px;z-index:1;display:flex;align-items:center;gap:10px;margin:-8px -8px 8px;padding:13px 16px;background:var(--md-surface-container-low);border-bottom:1px solid color-mix(in srgb,var(--md-outline-variant) 55%,transparent);border-radius: var(--md-shape-xl) var(--md-shape-xl) var(--md-shape-none) var(--md-shape-none);color:var(--md-on-surface-variant)}
.app-select-search input{flex:1;min-width:0;border:0;background:transparent;padding:0;font:inherit;color:var(--md-on-surface);outline:none}
.app-select-empty{padding:18px;color:var(--md-on-surface-variant);text-align:center;font-size:var(--font-size-base)}
/* Split by property kind, not by "one transition for everything".
 *
 * `transform` moves the menu, so it takes a spatial spring and may overshoot a
 * little. `opacity` must not — a critically damped effects spring approaches its
 * target without crossing it, which is what stops the panel from flickering past
 * fully-opaque and back. The old version used one spring-named bezier for both,
 * so the fade overshot by 3%. */
.select-menu-enter-active{transition:opacity var(--md-spring-expressive-fast-effects-dur, 101ms) var(--md-spring-flat, ease-out),transform var(--md-spring-expressive-fast-spatial-dur, 366ms) var(--md-spring-bounce, ease-out)}
.select-menu-leave-active{transition:opacity var(--md-spring-expressive-fast-effects-dur, 101ms) var(--md-spring-flat, ease-out),transform var(--md-spring-expressive-fast-spatial-dur, 366ms) var(--md-spring-bounce, ease-out)}
.select-menu-enter-from,.select-menu-leave-to{opacity:0;transform:translateY(-6px) scale(.97)}
@media (prefers-reduced-motion: reduce){
 .app-select-chevron,.app-select-chevron svg,.app-select-option{transition:none}
 .select-menu-enter-active,.select-menu-leave-active{transition:opacity var(--duration-short)}
 .select-menu-enter-from,.select-menu-leave-to{transform:none}
}
</style>
