import type {ShellController} from '../../browser/controller';
import {observeTabMotion} from './tab-motion';
import {observeTabOverscroll} from './tab-overscroll';
import {observePinLayout} from './pin-layout';
import {observeContour} from './contour';
import {observeOverflow} from '@derpycrabs/ui/overflow';
import {mountWorkspaceSwitch} from './workspace-switch';
import './tabs.css';
import './toolbar.css';

function observeWindowDrag(shell: HTMLElement, controller: ShellController) {
 let press: PointerEvent | undefined;
 let moved = false;
 const clear = () => { press = undefined; };
 const down = (event: PointerEvent) => {
  moved = false;
  clear();
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  // Disabled buttons pass pointer events through to the toolbar or address form.
  if (event.target.closest('.navigation[data-window-drag]') &&
      (event.target.matches('.navigation, .address') || event.target.closest('.navigation > button, .site-settings')))
   press = event;
 };
 const move = (event: PointerEvent) => {
  if (!press || event.pointerId !== press.pointerId || !(event.buttons & 1)) return;
  if (Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < 5) return;
  clear();
  moved = true;
  controller.send({ type: 'window.move' });
 };
 // The compositor may take the release, or return it over the original button.
 const click = (event: MouseEvent) => {
  if (!moved || !event.detail) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  moved = false;
 };
 shell.addEventListener('pointerdown', down, true);
 shell.addEventListener('pointermove', move, true);
 shell.addEventListener('pointerup', clear, true);
 shell.addEventListener('pointercancel', clear, true);
 shell.addEventListener('click', click, true);
 return () => {
  shell.removeEventListener('pointerdown', down, true);
  shell.removeEventListener('pointermove', move, true);
  shell.removeEventListener('pointerup', clear, true);
  shell.removeEventListener('pointercancel', clear, true);
  shell.removeEventListener('click', click, true);
 };
}

function observeAutoHideChrome(shell: HTMLElement, controller: ShellController) {
 const REVEAL_DWELL_MS = 110;
 const HIDE_GRACE_MS = 300;
 const SHOW_ANIMATION_MS = 220;
 const HIDE_ANIMATION_MS = 200;
 let revealTimer: number | undefined;
 let hideTimer: number | undefined;
 let animationTimer: number | undefined;
 let externalDrag = false;
 let pointerInChrome = false;
 let wasRevealed = shell.classList.contains('auto-hide-chrome') && shell.classList.contains('chrome-revealed');
 const clearReveal = () => { if (revealTimer !== undefined) { window.clearTimeout(revealTimer); revealTimer = undefined; } };
 const clearHide = () => { if (hideTimer !== undefined) { window.clearTimeout(hideTimer); hideTimer = undefined; } };
 const clearAnimation = () => {
  if (animationTimer !== undefined) { window.clearTimeout(animationTimer); animationTimer = undefined; }
  delete shell.dataset.chromeAnimating;
 };
 const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
 const syncAnimation = () => {
  const autoHideNow = shell.classList.contains('auto-hide-chrome');
  const revealedNow = autoHideNow && shell.classList.contains('chrome-revealed');
  if (!autoHideNow || reducedMotion()) {
   clearAnimation();
  } else if (revealedNow !== wasRevealed) {
   clearAnimation();
   shell.dataset.chromeAnimating = 'true';
   animationTimer = window.setTimeout(() => {
    animationTimer = undefined;
    delete shell.dataset.chromeAnimating;
   }, revealedNow ? SHOW_ANIMATION_MS : HIDE_ANIMATION_MS);
  }
  wasRevealed = revealedNow;
 };
 const classObserver = new MutationObserver(syncAnimation);
 classObserver.observe(shell, { attributes: true, attributeFilter: ['class'] });
 const isAutoHide = () => controller.state().chromeLayout?.autoHide === true;
 const isChromeTarget = (node: EventTarget | null) =>
  node instanceof Element && !!node.closest('.navigation, .tabs, #sidebar-resize, .chrome-edge-trigger, .browser-menu, .tab-menu, .chrome-menu, .shell-submenu, .vsr-popup, .address-suggestions, .workspace-popover, .haz-workspace-menu, #downloads-popover, dialog');
 const scheduleHide = (delay = HIDE_GRACE_MS) => {
  clearReveal();
  clearHide();
  if (!isAutoHide() || externalDrag || document.body.classList.contains('tab-dragging')) return;
  hideTimer = window.setTimeout(() => {
   hideTimer = undefined;
   if (!pointerInChrome && !externalDrag && !document.body.classList.contains('tab-dragging'))
    controller.setChromeRevealed(false);
  }, delay);
 };
 const onPointerMove = (event: PointerEvent) => {
  if (!isAutoHide()) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('.chrome-edge-trigger')) {
   pointerInChrome = true;
   clearHide();
   if (!controller.state().chromeRevealed && revealTimer === undefined) {
    revealTimer = window.setTimeout(() => {
     revealTimer = undefined;
     if (isAutoHide()) controller.setChromeRevealed(true);
    }, REVEAL_DWELL_MS);
   }
   return;
  }
  if (isChromeTarget(target)) {
   pointerInChrome = true;
   clearHide();
   return;
  }
  pointerInChrome = false;
  clearReveal();
  if (controller.state().chromeRevealed && hideTimer === undefined) scheduleHide();
 };
 const onPointerLeave = () => {
  pointerInChrome = false;
  clearReveal();
  if (isAutoHide() && controller.state().chromeRevealed) scheduleHide();
 };
 const onDeactivate = () => {
  pointerInChrome = false;
  clearReveal();
  clearHide();
  if (isAutoHide() && !externalDrag && controller.state().chromeRevealed)
   controller.setChromeRevealed(false);
 };
 const onExternalDrag = (event: Event) => {
  externalDrag = !!(event as CustomEvent<{ active?: boolean }>).detail?.active;
  clearReveal();
  clearHide();
  if (externalDrag) {
   if (isAutoHide()) controller.setChromeRevealed(true);
  } else if (isAutoHide() && !pointerInChrome) {
   scheduleHide(150);
  }
 };
 shell.addEventListener('pointermove', onPointerMove);
 document.documentElement.addEventListener('pointerleave', onPointerLeave);
 window.addEventListener('derpbird-shell-deactivate', onDeactivate);
 window.addEventListener('derpbird-external-tab-drag', onExternalDrag);
 const stopState = controller.source.subscribe(state => {
  if (state.chromeLayout?.autoHide !== true && (state.chromeRevealed || revealTimer !== undefined || hideTimer !== undefined)) {
   clearReveal();
   clearHide();
   pointerInChrome = false;
   controller.setChromeRevealed(false);
  }
 });
 return () => {
  clearReveal();
  clearHide();
  clearAnimation();
  classObserver.disconnect();
  stopState();
  shell.removeEventListener('pointermove', onPointerMove);
  document.documentElement.removeEventListener('pointerleave', onPointerLeave);
  window.removeEventListener('derpbird-shell-deactivate', onDeactivate);
  window.removeEventListener('derpbird-external-tab-drag', onExternalDrag);
 };
}

/** The same chrome lifecycle is used by the native shell and deterministic demos. */
export function mountBrowserChrome(controller:ShellController){
 const suppressPageMenu = (event: Event) => event.preventDefault();
 document.addEventListener("contextmenu", suppressPageMenu);
 const shell=document.querySelector<HTMLElement>('.shell')!;
 const list=shell.querySelector<HTMLElement>('.tab-list')!;
 const tabs=shell.querySelector<HTMLElement>('.tabs')!;
 document.body.classList.add('haz-proposal','preferences-theme','haz-always-close');
 const stopWindowDrag = observeWindowDrag(shell, controller);
 const motion=observeTabMotion(list),overscroll=observeTabOverscroll(shell,tabs,list),pins=observePinLayout(shell),spaces=mountWorkspaceSwitch(controller),autoHide=observeAutoHideChrome(shell,controller);
 const mountContour=()=>observeContour(tabs,list,()=>shell.classList.contains('horizontal')&&!shell.classList.contains('wrap-tabs')?(()=>{const tab=shell.querySelector<HTMLElement>('.tab.active');return tab?.closest<HTMLElement>('.split-tab')??tab;})():null,()=>tabs.clientHeight-.5,.5);
 let axis=controller.state().layout==='vertical'||controller.state().wrapTabs;
 let contour:(()=>void)|null=axis?null:mountContour();
 let overflow=observeOverflow(list,axis),frame=0;
 const appearance=()=>{
  const prefs=controller.state().browser.preferences;
  const theme=prefs.theme??'dark';
  if(document.body.dataset.theme!==theme)document.body.dataset.theme=theme;
  if(document.documentElement.dataset.theme!==theme)document.documentElement.dataset.theme=theme;
  const isDark=theme!=='light';
  if(document.documentElement.classList.contains('dark')!==isDark)document.documentElement.classList.toggle('dark',isDark);
  const alwaysClose=prefs.alwaysClose!==false;
  if(document.body.classList.contains('haz-always-close')!==alwaysClose)document.body.classList.toggle('haz-always-close',alwaysClose);
  if(document.body.classList.contains('haz-quiet-close')!==!alwaysClose)document.body.classList.toggle('haz-quiet-close',!alwaysClose);
 };
 appearance();
 const stop=controller.source.subscribe(state=>{
  appearance();
  const next=state.layout==='vertical'||state.wrapTabs;
  if(next===axis)return;axis=next;cancelAnimationFrame(frame);
  if(axis){contour?.();contour=null;}else if(!contour){contour=mountContour();}
  frame=requestAnimationFrame(()=>{overflow();overflow=observeOverflow(list,axis);});
 });
 return()=>{document.removeEventListener("contextmenu", suppressPageMenu);cancelAnimationFrame(frame);stop();stopWindowDrag();autoHide();overflow();contour?.();spaces();pins();overscroll();motion();document.body.classList.remove('haz-proposal','preferences-theme','haz-always-close','haz-quiet-close');};
}
