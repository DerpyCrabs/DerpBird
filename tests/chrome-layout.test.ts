import {expect,test} from 'bun:test';
import {decodeChromeLayout,layoutFromSettings,layoutToSettings,verticalLayout,type ChromeLayout} from '../src/browser/chrome-layout';
import {createController} from '../src/browser/controller';
import {decodeSnapshot,type NativePort,type Command} from '../src/browser/protocol';
import {paletteItems} from '../src/browser/address-palette';
const tab=(id:string,privateTab=false)=>({id,url:`https://${id}.test/`,title:id,private:privateTab,loading:false,canGoBack:false,canGoForward:false,pinned:false,audible:false,muted:false});
const arrangements:ChromeLayout[]=[{preset:'classic',side:'left',address:'top'},{preset:'bottom',side:'left',address:'bottom'},...(['left','right'] as const).flatMap(side=>[{preset:'compact',side,address:'top'} as ChromeLayout,...(['top','bottom'] as const).map(address=>({preset:'sidebar',side,address} as ChromeLayout))])];
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
function fixture(layout:ChromeLayout=arrangements[0]!) {
 let revision=0, listener:((value:unknown)=>void)|undefined;
 let chromeLayout=layout;
 const commands:Command[]=[];
 const snapshot=()=>({version:1,revision:++revision,preferences:{layout:verticalLayout(chromeLayout)?'vertical':'horizontal',chromeLayout},tabs:[tab('a'),{...tab('b'),parentId:'a'},tab('private',true)],activeTabId:'a'});
 const port:NativePort={version:1,snapshot:async()=>snapshot(),subscribe:cb=>{listener=cb;return()=>{listener=undefined}},request:async c=>{commands.push(c)}};
 return {port,commands,snapshot,emit:(patch:any={})=>listener?.({...snapshot(),...patch}),setLayout:(layout:ChromeLayout)=>{chromeLayout=layout;listener?.(snapshot())}};
}
for(const layout of arrangements) test(`saved ${layout.preset}/${layout.side}/${layout.address} restores atomically and retains groups`,async()=>{
 expect(layoutFromSettings(layoutToSettings(layout))).toEqual(layout);
 const f=fixture(),c=createController(f.port);await c.ready;
 const tabs=c.state().browser.tabs;
 c.setChromeLayout(layout);await tick();
 expect(f.commands.at(-1)).toEqual({type:'shell.set-chrome-layout',layout});
 expect(c.state().chromeLayout).toEqual(arrangements[0]);
 f.setLayout(layout);
 expect(c.state().chromeLayout).toEqual(layout);
 expect(c.state().layout).toBe(verticalLayout(layout)?'vertical':'horizontal');
 expect(c.state().browser.tabs[0]).toBe(tabs[0]);
 await c.close();
 const restored=createController({...f.port,snapshot:async()=>({...f.snapshot(),preferences:{layout:verticalLayout(layout)?'vertical':'horizontal',chromeLayout:layout}})});await restored.ready;
 expect(restored.state().chromeLayout).toEqual(layout);await restored.close();
});
test('legacy tab settings migrate without losing side or compact mode',()=>{
 expect(layoutFromSettings({})).toEqual(arrangements[0]);
 expect(layoutFromSettings({verticalTabsEnabled:true,everythingInSidebar:true,verticalTabsPosition:'right'})).toEqual({preset:'compact',side:'right',address:'top'});
 for(const malformed of [null,{}, {preset:'sidebar',side:'middle',address:'top'}, {preset:'other',side:'left',address:'top'}])expect(()=>decodeChromeLayout(malformed)).toThrow();
 const f=fixture();expect(()=>decodeSnapshot({...f.snapshot(),preferences:{layout:'vertical',chromeLayout:{preset:'sidebar'}}})).toThrow();
});
test('palette keeps query and selection through native refreshes; ignores stale responses and closes on layout change',async()=>{
 const f=fixture({preset:'compact',side:'left',address:'top'}),c=createController(f.port);await c.ready;
 c.openAddressPalette();expect(c.state().addressInput).toBe('https://a.test/');
 expect(paletteItems(c.state())).toEqual([]);
 c.editAddress('b');const query=c.state().addressQuery;
 f.emit({addressSuggestions:{query,items:[{title:'Bookmark',text:'https://b.test/bookmark',source:'bookmark'}]}});
 expect(paletteItems(c.state()).map(i=>i.id)).toEqual(['https://b.test/bookmark']);
 c.selectPaletteItem(1);expect(c.state().addressSelection).toBe(0);
 f.emit();expect(c.state().addressSelection).toBe(0);expect(c.state().addressInput).toBe('b');
 c.editAddress('new');f.emit({addressSuggestions:{query,items:[{title:'Stale',text:'https://stale.test/'}]}});
 expect(paletteItems(c.state()).some(i=>i.title==='Stale')).toBe(false);
 f.setLayout({preset:'sidebar',side:'right',address:'bottom'});
 expect(c.state().addressPaletteOpen).toBe(false);expect(c.state().addressInput).toBeNull();await c.close();
});
test('palette navigation, Escape and late replies never reopen it or offer open-tab switches',async()=>{
 const f=fixture({preset:'compact',side:'left',address:'top'}),c=createController(f.port);await c.ready;
 c.openAddressPalette();expect(paletteItems(c.state())).toEqual([]);
 c.editAddress('b');const q=c.state().addressQuery;
 f.emit({addressSuggestions:{query:q,items:[{title:'b',text:'b',source:'search',autoSelect:true,verbatim:true}]}});
 expect(paletteItems(c.state()).some(i=>i.id==='b'&&i.source!=='search')).toBe(false);
 c.openAddressPalette();c.editAddress('example.org');c.choosePaletteItem(-1);await tick();
 expect(f.commands.filter(cmd=>cmd.type==='tab.navigate-input').at(-1)).toEqual({type:'tab.navigate-input',tabId:'a',url:'example.org'});expect(c.state().addressPaletteOpen).toBe(false);
  c.openAddressPalette();c.editAddress('test');const query=c.state().addressQuery;c.dismissAddress();f.emit({addressSuggestions:{query,items:[{title:'Late',text:'https://late.test'}]}});
  expect(c.state().addressPaletteOpen).toBe(false);expect(c.state().addressSuggestionsOpen).toBe(false);await c.close();
});
test('palette offers top suggestion inline while typing, supports Tab/Delete/Backspace, and sends weighted engagement metadata',async()=>{
  const f=fixture({preset:'compact',side:'left',address:'top'}),c=createController(f.port);await c.ready;
  c.openAddressPalette();
  c.editAddress('b');const q1=c.state().addressQuery;
  await tick();
  // Local query starts immediately without a 160ms stall.
  expect(f.commands.at(-1)).toEqual({type:'browser.suggest',input:'b',query:q1});
  f.emit({addressSuggestions:{query:q1,items:[
    {title:'Blog',text:'https://blog.example/',source:'history',autoSelect:true,inlineComplete:true},
    {title:'b',text:'b',source:'search',autoSelect:true,verbatim:true},
  ]}});
  // Top auto-completed destination surfaces at index 0 ahead of open tab 'b' and exposes inline completion.
  expect(paletteItems(c.state())[0]?.text).toBe('https://blog.example/');
  expect(c.state().addressSelection).toBe(0);
  expect(c.state().addressInline).toEqual({typed:'b',suffix:'log.example',full:'blog.example',target:'https://blog.example/',source:'history'});
  // Typing forward continues inline completion synchronously without flicker.
  c.editAddress('bl');
  expect(c.state().addressSelection).toBe(0);
  expect(c.state().addressInline?.suffix).toBe('og.example');
  // Tab accepts inline completion into the input and suppresses immediate re-completion.
  expect(c.acceptInlineCompletion()).toBe(true);
  expect(c.state().addressInput).toBe('blog.example');
  expect(c.state().addressInline).toBeNull();
  // Fresh forward typing, then pressing Delete clears inline suggestion while keeping typed text.
  c.openAddressPalette();c.editAddress('blog.e');const q2=c.state().addressQuery;
  f.emit({addressSuggestions:{query:q2,items:[{title:'Blog',text:'https://blog.example/',source:'history',autoSelect:true,inlineComplete:true}]}});
  expect(c.state().addressSelection).toBe(0);
  expect(c.clearInlineCompletion()).toBe(true);
  expect(c.state().addressInline).toBeNull();
  expect(c.state().addressSelection).toBe(-1);
  // Deleting a character suppresses re-completion on subsequent matching responses.
  c.editAddress('blog.');const q3=c.state().addressQuery;
  f.emit({addressSuggestions:{query:q3,items:[{title:'Blog',text:'https://blog.example/',source:'history',autoSelect:true,inlineComplete:true}]}});
  expect(c.state().addressInline).toBeNull();
  expect(c.state().addressSelection).toBe(-1);
  // Picking default auto-selected top suggestion sends query + destinationKind (default engagement).
  c.editAddress('blog.ex');const q4=c.state().addressQuery;
  f.emit({addressSuggestions:{query:q4,items:[{title:'Blog',text:'https://blog.example/',source:'history',autoSelect:true,inlineComplete:true}]}});
  c.choosePaletteItem(c.state().addressSelection);await tick();
  expect(f.commands.filter(cmd=>cmd.type==='tab.navigate-input').at(-1)).toEqual({type:'tab.navigate-input',tabId:'a',url:'https://blog.example/',query:'blog.ex',destinationKind:'url'});
  // Explicitly clicking or arrow-selecting a suggestion marks explicit: true.
  c.openAddressPalette();c.editAddress('blog');const q5=c.state().addressQuery;
  f.emit({addressSuggestions:{query:q5,items:[
    {title:'Blog',text:'https://blog.example/',source:'history',autoSelect:true,inlineComplete:true},
    {title:'Blog Docs',text:'https://blog.example/docs',source:'history'},
  ]}});
  c.choosePaletteItem(1,true);await tick();
  expect(f.commands.filter(cmd=>cmd.type==='tab.navigate-input').at(-1)).toEqual({type:'tab.navigate-input',tabId:'a',url:'https://blog.example/docs',query:'blog',explicit:true,destinationKind:'url'});
  await c.close();
});

test('address palette and suggestion styles use classes so exit ghosts keep icons and layout after id stripping', async () => {
  const css = await Bun.file(new URL('../src/style.css', import.meta.url)).text();
  expect(css).not.toContain('#palette-results');
  expect(css).not.toContain('#address-suggestions');
  expect(css).not.toContain('.address-palette #palette-location');
  expect(css).toContain('.address-palette .derp-palette-list .suggestion-favicon:not([data-loaded])');
  expect(css).toContain('.address-palette .derp-palette-list .suggestion-favicon[data-loaded] + svg');
});
