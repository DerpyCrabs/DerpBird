import type {ShellController} from '../../browser/controller';
import {observeTabMotion} from './tab-motion';
import {observeTabOverscroll} from './tab-overscroll';
import {observePinLayout} from './pin-layout';
import {observeContour} from './contour';
import {observeOverflow} from '@derpycrabs/ui/overflow';
import {mountWorkspaceSwitch} from './workspace-switch';
import './tabs.css';
import './toolbar.css';

/** The same chrome lifecycle is used by the native shell and deterministic demos. */
export function mountBrowserChrome(controller:ShellController){
 const suppressPageMenu = (event: Event) => event.preventDefault();
 document.addEventListener("contextmenu", suppressPageMenu);
 const shell=document.querySelector<HTMLElement>('.shell')!;
 const list=shell.querySelector<HTMLElement>('.tab-list')!;
 const tabs=shell.querySelector<HTMLElement>('.tabs')!;
 document.body.classList.add('haz-proposal','preferences-theme','haz-always-close');
 const motion=observeTabMotion(list),overscroll=observeTabOverscroll(shell,tabs,list),pins=observePinLayout(shell),spaces=mountWorkspaceSwitch(controller);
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
 return()=>{document.removeEventListener("contextmenu", suppressPageMenu);cancelAnimationFrame(frame);stop();overflow();contour?.();spaces();pins();overscroll();motion();document.body.classList.remove('haz-proposal','preferences-theme','haz-always-close','haz-quiet-close');};
}
