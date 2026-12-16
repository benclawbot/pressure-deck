import {Engine} from './engine.js';
import {MicSampler,restoreSample,saveSample} from './sampler.js';
import {captureLoop,loadLoops,saveLoops,importLoop,loopWav,undoLoopDelete,loadLoopUndo} from './looper.js';
import {SessionRecorder} from './session-recorder.js';
import {acidMidi} from './midi.js';
const $=id=>document.getElementById(id);
const moduleTabs=[...document.querySelectorAll('.module-tabs [role=tab]')];
function viewModule(tab,focus=false){
  if(!tab||tab.getAttribute('aria-selected')==='true'){if(focus)tab?.focus();return}
  const pin=document.querySelector('.deck-controls');
  for(const target of moduleTabs){
    const selected=target===tab;
    target.setAttribute('aria-selected',String(selected));
    target.tabIndex=selected?0:-1;
    $(target.getAttribute('aria-controls')).hidden=!selected;
  }
  document.body.dataset.module=tab.id.slice(4);
  if(window.scrollY>pin.offsetTop)window.scrollTo(0,pin.offsetTop);
  if(focus)tab.focus({preventScroll:true});
}
moduleTabs.forEach((tab,i)=>{
  tab.onclick=()=>viewModule(tab);
  tab.onkeydown=e=>{
    const max=moduleTabs.length;
    const target={ArrowRight:(i+1)%max,ArrowLeft:(i+max-1)%max,Home:0,End:max-1}[e.key];
    if(target===undefined)return;e.preventDefault();viewModule(moduleTabs[target],true);
  };
});
const names=['Kick','Clap','Closed hat','Open hat','Tom','Acid bass','Mic'];
const codes=['BD','CP','CH','OH','TM','AC','MIC'];
const defaults={cutoff:.92,drive:.27,delay:.16,reverb:.12,chorus:0,crush:0,pan:0,highpass:0};
const synthDefaults={wave:'sawtooth',attack:.08,decay:.42,sustain:.65,release:.12,cutoff:.50,resonance:.65,env:.72,glide:0};
const synthPatches={
 acid:{...synthDefaults,cutoff:.53,resonance:.81,env:.84,glide:.36},
 sub:{...synthDefaults,wave:'sine',attack:.06,decay:.37,sustain:.86,release:.25,cutoff:.35,resonance:.11,env:.12},
 metal:{...synthDefaults,wave:'square',attack:.02,decay:.62,sustain:.37,release:.4,resonance:.7,cutoff:.67,env:.49,glide:.24},
 soft:{...synthDefaults,wave:'triangle',attack:.22,decay:.35,sustain:.42,release:.35,cutoff:.44,resonance:.17,env:.32}
};
const fxPatches={
 clean:{cutoff:1,drive:0,delay:0,reverb:0},
 warehouse:{cutoff:.95,drive:.45,delay:.21,reverb:.21},
 dub:{cutoff:.72,drive:.14,delay:.67,reverb:.46,chorus:.2,highpass:.12},
 acid:{cutoff:.58,drive:.56,delay:.26,reverb:.14,crush:.12},
 industrial:{cutoff:.86,drive:.74,delay:.27,reverb:.23,crush:.62,highpass:.18},
 motion:{cutoff:.93,drive:.16,delay:.28,reverb:.35,chorus:.58,pan:.68}
};
const synthNames={attack:'Attack',decay:'Decay',sustain:'Sustain',release:'Release',cutoff:'Cutoff',resonance:'Resonance',env:'Filter env',glide:'Glide'};
const cleanSynth=x=>Object.fromEntries(Object.entries(synthDefaults).map(([k,v])=>[k,k==='wave'?(['sawtooth','square','triangle','sine'].includes(x?.[k])?x[k]:v):Math.max(0,Math.min(1,Number.isFinite(x?.[k])?x[k]:v))]));
const fxNames={cutoff:'Low-pass',drive:'Drive',delay:'Delay',reverb:'Reverb',chorus:'Chorus',crush:'Bitcrusher',pan:'Auto-pan',highpass:'High-pass'};
const midiNames=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const noteName=n=>midiNames[n%12]+(Math.floor(n/12)-1);
const tempos={warehouse:137,machine:128,broken:135,dub:126,hardgroove:143,acid:136,blank:137};
const patterns={
warehouse:[[2,0,0,0,2,0,0,0,2,0,0,0,2,0,0,0],[0,0,0,0,2,0,0,0,0,0,0,0,2,0,0,0],[0,1,1,0,0,1,1,1,0,1,1,0,0,1,1,2],[0,0,1,0,0,0,1,0,0,0,1,0,0,0,1,0],[0,0,0,0,0,0,0,1,0,0,0,0,0,1,0,0],[2,0,1,0,0,1,0,2,0,1,0,1,2,0,1,0]],
machine:[[2,0,0,0,1,0,0,1,2,0,0,0,1,0,0,0],[0,0,0,0,2,0,0,1,0,0,0,0,2,0,0,0],[1,0,1,1,0,1,0,1,1,0,1,1,0,1,0,2],[0,0,0,0,0,0,1,0,0,0,0,0,0,0,1,0],[0,1,0,0,0,0,0,1,0,0,1,0,0,1,0,0],[0,1,0,2,0,0,1,0,2,0,0,1,0,1,0,2]]
};
const fromHits=xs=>Array.from({length:16},(_,i)=>xs.includes(i)?(i%4===0?2:1):0);
Object.assign(patterns,Object.fromEntries(Object.entries({
  broken:[[0,6,8,11,14],[4,10,12],[1,2,5,7,9,13,15],[2,10,14],[3,5,11,14],[0,3,6,9,11,14]],
  dub:[[0,4,8,12],[4,12],[2,6,10,14],[6,14],[7,15],[0,7,10]],
  hardgroove:[[0,4,8,12,15],[3,4,11,12],[1,2,5,6,7,9,10,13,14,15],[2,6,10,14],[0,3,6,7,9,12,15],[1,4,7,8,10,13,15]],
  acid:[[0,4,8,12],[4,12],[2,3,6,7,10,14,15],[2,10],[7,15],[0,1,3,4,6,7,8,10,13,14]]
}).map(([k,rows])=>[k,rows.map(fromHits)])));
const pitches=[43,43,43,43,43,38,43,44,43,43,43,41,43,43,38,43];
const makeBank=(id='blank')=>({tracks:names.map((_,i)=>({steps:(patterns[id]?.[i]??Array(16).fill(0)).slice(),level:[.86,.60,.47,.52,.56,.66,.72][i],muted:false})),notes:pitches.slice(),slides:Array(16).fill(false)});
const STORAGE='pressure-deck:v1';
const cl=(n,a,b)=>Math.min(b,Math.max(a,n));
function load(){
  try{const x=JSON.parse(localStorage.getItem(STORAGE));if(!x||!Array.isArray(x.banks)||x.banks.length!==2)return null;
    const bank=b=>{const base=makeBank();b?.tracks?.slice(0,7).forEach((t,i)=>{if(!t)return;base.tracks[i]={steps:base.tracks[i].steps.map((_,j)=>cl(Number(t.steps?.[j])||0,0,2)|0),level:cl(Number.isFinite(t.level)?t.level:base.tracks[i].level,0,1),muted:!!t.muted}});base.notes=base.notes.map((n,j)=>cl(Number(b?.notes?.[j])||n,24,72)|0);base.slides=base.slides.map((_,j)=>!!b?.slides?.[j]);return base};
    return {synth:cleanSynth(x.synth),fxBypass:!!x.fxBypass,division:[.5,1,1.5,2,3,4].includes(x.division)?x.division:3,banks:x.banks.map(bank),bank:x.bank===1?1:0,bpm:cl(Number(x.bpm)||137,70,190),swing:cl(Number(x.swing)||0,0,60),fx:Object.fromEntries(Object.keys(defaults).map(k=>[k,cl(Number.isFinite(x.fx?.[k])?x.fx[k]:defaults[k],0,1)]))};
  }catch{return null}
}
let state=load()??{synth:{...synthDefaults},fxBypass:false,division:3,banks:[makeBank('warehouse'),makeBank('machine')],bank:0,bpm:137,swing:12,fx:{...defaults}};
let loops=Array(6).fill(null),loopBusy=-1,loopBank=0,loopSelection=0,loopUndo=Array(6).fill(false),loopEpoch=0,loopLoaded=false,loopStoreReady=false;
let active=state.bank,queued=null,track=0,step=0,last=-1,playing=false,starting=false,solo=-1,accent=false,throwing=false,sample=null,pointer=null,history=[],fullTried=false;
const data=()=>state.banks[state.bank];
let saveTimer=0, toastTimer=0;
function flushSave(){clearTimeout(saveTimer);saveTimer=0;try{localStorage.setItem(STORAGE,JSON.stringify(state))}catch{say('Device storage is full or unavailable. This edit wasn’t saved.')}}
function save(){clearTimeout(saveTimer);saveTimer=setTimeout(flushSave,220)}
window.addEventListener('pagehide',()=>{if(saveTimer)flushSave()});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&saveTimer)flushSave()});
function say(s){const status=$('status');status.textContent=s;status.classList.add('toast');clearTimeout(toastTimer);toastTimer=setTimeout(()=>status.classList.remove('toast'),3200)}
function undoState(){for(const id of ['undo','undo-pattern'])$(id).disabled=!history.length;}
// Only revert fields this gesture actually edited. In particular a later live
// mix adjustment must survive undo, even inside a copied bank or an FX preset.
function remember(restore){history.push(restore);if(history.length>24)history.shift();undoState()}
function edit(mutate){
  const before=structuredClone(state),changes=[];
  mutate();
  function compare(old,next,path){
    if(old===next)return;
    if(old!==null&&typeof old==='object'){
      for(const k of Object.keys(old))compare(old[k],next[k],[...path,k]);
    }else changes.push({path,old,next});
  }
  compare(before,state,[]);
  if(changes.length)remember(()=>{
    for(const {path,old,next} of changes){
      const object=path.slice(0,-1).reduce((x,k)=>x[k],state),key=path.at(-1);
      if(object[key]===next)object[key]=old;
    }
  });
}
function rememberSteps(){
  const bank=state.bank,lane=track,steps=data().tracks[lane].steps.slice();
  remember(()=>{state.banks[bank].tracks[lane].steps=steps});
}
let playheadFrame=0, bankPaint=false;
const audio=new Engine(i=>{
  last=i;bankPaint ||= i===0;
  if(playheadFrame||document.hidden)return;
  playheadFrame=requestAnimationFrame(()=>{
    playheadFrame=0;if(!playing)return;showHead();
    $('signal').textContent='LIVE · '+String(last+1).padStart(2,'0');
    if(bankPaint){renderBanks();bankPaint=false;}
  });
});
function audible(i){
  if(i===0&&queued!==null){active=queued;queued=null}
  const b=state.banks[active];return {...b,tracks:b.tracks.map((t,k)=>({...t,muted:solo>=0?solo!==k:t.muted})),bpm:state.bpm,swing:state.swing/100,fx:{...state.fx,throw:throwing,bypass:state.fxBypass,division:state.division},synth:state.synth,sample,loops};
}
const smallNames=['Kick','Clap','Closed hat','Open hat','Tom','Bass','Mic'];
const html=(t,i)=>'<span>'+smallNames[i]+'</span><span class="mini" aria-hidden="true">'+t.steps.map(s=>s?'<i class="on"></i>':'<i></i>').join('')+'</span>';
const perf=$('playpads');
const physicalPads=names.map((name,i)=>{
  const b=document.createElement('button');b.className='playpad';b.setAttribute('aria-label','Play '+name);
  b.innerHTML='<i aria-hidden="true"></i><b>'+codes[i]+'</b><small>'+name+'</small>';
  const hit=()=>{if(i===6&&!sample){say('Record a sample to play the Mic pad.');viewModule($('tab-sampler'));$('record').focus({preventScroll:true});return}wakeScope(true);b.classList.remove('fired');requestAnimationFrame(()=>b.classList.add('fired'));audio.audition(i,{...audible(-1),...data(),sample,selectedStep:step}).catch(e=>say(e?.message||'Unable to play pad.'))};
  b.onpointerdown=e=>{if(e.button===0)hit()};b.onclick=e=>{if(e.detail===0)hit()};
  perf.append(b);return b;
});
const selectors=names.map((n,i)=>{
  const b=document.createElement('button');b.className='track';b.setAttribute('aria-label',n);b.onclick=()=>{track=i;step=0;render()};$('tracks').append(b);return b});
const undoQuick=document.createElement('button');
undoQuick.id='undo-pattern';undoQuick.type='button';undoQuick.disabled=true;undoQuick.textContent='Undo';
$('tracks').append(undoQuick);
const keys=Array.from({length:16},(_,i)=>{
  const b=document.createElement('button');b.className='step';b.dataset.step=i;b.onclick=e=>{if(e.detail===0)writeStep(i);};$('steps').append(b);return b;
});
function renderBanks(){
  $('preset-bank').textContent=state.bank?'B':'A';
  [0,1].forEach((i)=>{const b=$(i?'pattern-b':'pattern-a');b.setAttribute('aria-pressed',String(state.bank===i));b.textContent=(i?'B':'A')+(queued===i?' ·':playing&&active===i?' ▸':'')});
}
function showHead(){keys.forEach((b,i)=>b.classList.toggle('now',playing&&last===i&&state.bank===active))}
function render(){
  renderBanks(); const bank=data();const t=bank.tracks[track];$('steps').dataset.voice=track;
  selectors.forEach((b,i)=>{const next=html(bank.tracks[i],i);if(b.dataset.markup!==next){b.innerHTML=next;b.dataset.markup=next;}b.classList.toggle('is-solo',i===solo);b.classList.toggle('active',i===track);b.setAttribute('aria-pressed',String(i===track));b.classList.toggle('is-muted',bank.tracks[i].muted)});
  $('voice').textContent=names[track];$('mute').setAttribute('aria-pressed',String(t.muted));$('solo').setAttribute('aria-pressed',String(solo===track));$('accent').setAttribute('aria-pressed',String(accent));
  $('bass-note').hidden=track!==5;$('note').value=bank.notes[step];$('level').value=Math.round(t.level*100);
  keys.forEach((b,i)=>{const level=t.steps[i];b.classList.toggle('on',!!level);b.classList.toggle('strike',level===2);b.classList.toggle('chosen',track===5&&i===step);b.setAttribute('aria-pressed',String(level>0));b.setAttribute('aria-label',`${names[track]} step ${i+1}${level===2?', accented':''}${track===5?', '+noteName(bank.notes[i]):''}`);b.innerHTML='<span>'+String(i+1).padStart(2,'0')+'</span>'+(track===5&&level?'<small>'+noteName(bank.notes[i])+'</small>':level===2?'<small>◆</small>':'')});
  $('solo').textContent=solo>=0?'Unsolo':'Solo';$('solo').setAttribute('aria-pressed',String(solo>=0));
  showHead();$('bpm').value=state.bpm;$('swing').value=state.swing;$('swing-value').value=state.swing+'%';for(const k of Object.keys(defaults))updateEffect(k);renderSynth();
}
let stepPaint=0;
function writeStep(i,forced){
  const t=data().tracks[track];step=i;
  if(forced===undefined){rememberSteps();const level=accent?2:1;t.steps[i]=t.steps[i]===level?0:level}else t.steps[i]=forced;
  save();if(!stepPaint)stepPaint=requestAnimationFrame(()=>{stepPaint=0;render()});
}
$('steps').addEventListener('pointerdown',e=>{
  const x=e.target.closest('[data-step]');if(!x||e.button!==0)return;
  e.preventDefault();const i=Number(x.dataset.step),level=accent?2:1;
  rememberSteps();pointer={id:e.pointerId,value:data().tracks[track].steps[i]===level?0:level,visited:new Set([i])};
  $('steps').setPointerCapture(e.pointerId);writeStep(i,pointer.value);
});
$('steps').addEventListener('pointermove',e=>{
  if(pointer?.id!==e.pointerId)return;const x=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-step]');
  if(!x||!$('steps').contains(x))return;const i=Number(x.dataset.step);if(pointer.visited.has(i))return;pointer.visited.add(i);writeStep(i,pointer.value);
});
for(const event of ['pointerup','pointercancel','lostpointercapture'])$('steps').addEventListener(event,e=>{if(pointer?.id===e.pointerId)pointer=null});
function selectBank(i){if(state.bank===i)return;state.bank=i;if(playing)queued=i===active?null:i;else active=i;save();render();say(queued===i?'Pattern '+(i?'B':'A')+' queued for next bar.':'Editing pattern '+(i?'B':'A')+'.')}
$('pattern-a').onclick=()=>selectBank(0);$('pattern-b').onclick=()=>selectBank(1);
$('mute').onclick=()=>{edit(()=>{const t=data().tracks[track];t.muted=!t.muted});save();render()};$('solo').onclick=()=>{if(solo>=0){solo=-1;say('All unmuted voices are audible.')}else{if(track===6&&!sample){say('Record a Mic sample before soloing it.');return}solo=track;say(names[track]+' soloed. Tap Unsolo to hear the mix.')}render()};
$('accent').onclick=()=>{accent=!accent;render()};$('clear').onclick=()=>{rememberSteps();data().tracks[track].steps.fill(0);save();render();say(names[track]+' cleared. Undo is available.')};
$('level').oninput=()=>{data().tracks[track].level=Number($('level').value)/100;save()};
$('bpm').onchange=()=>{state.bpm=cl(Number($('bpm').value)||137,70,190);save();render()};
$('swing').oninput=()=>{state.swing=Number($('swing').value);$('swing-value').value=state.swing+'%';save()};
for(let n=24;n<=72;n++)$('note').add(new Option(noteName(n),n));
$('note').onchange=()=>{edit(()=>{data().notes[step]=Number($('note').value);if(!data().tracks[track].steps[step])data().tracks[track].steps[step]=1});save();render()};
$('copy').onclick=()=>{edit(()=>{state.banks[1-state.bank]=structuredClone(data())});save();say('Pattern copied to bank '+(state.bank?'A':'B')+'.')};
$('undo-pattern').onclick=$('undo').onclick=()=>{if(!history.length)return;history.pop()();save();render();renderRack();applyFX();undoState();say('Previous edit restored.')};
$('preset').onchange=()=>{const id=$('preset').value;if(!id)return;edit(()=>{state.banks[state.bank]=makeBank(id);state.bpm=tempos[id]});save();$('preset').value='';render();say(id==='blank'?'This bank is now empty.':'Preset loaded in this bank.')};
function updateEffect(k){const el=$('fx-'+k);el.value=Math.round(state.fx[k]*100);$('out-'+k).value=el.value+'%';el.setAttribute('aria-valuetext',el.value+'%');$('dial-'+k).style.setProperty('--angle',(-135+state.fx[k]*270)+'deg')}
let fxFrame=0;
function applyFX(){
  if(fxFrame)return;
  fxFrame=requestAnimationFrame(()=>{
    fxFrame=0;audio.setFX({...state.fx,throw:throwing,bypass:state.fxBypass,division:state.division});
  });
}
for(const [k,label] of Object.entries(fxNames)){const box=document.createElement('div');box.className='effect';box.innerHTML=`<label for="fx-${k}">${label}<output id="out-${k}" aria-hidden="true"></output></label><div class="effect-control"><span id="dial-${k}" class="dial" aria-hidden="true"></span><input id="fx-${k}" aria-label="${label}" type="range" min="0" max="100"></div>`;box.dataset.effect=k;$( ['cutoff','drive','delay','reverb'].includes(k)?'fx-master':'fx-motion').append(box);$('fx-'+k).oninput=()=>{state.fx[k]=Number($('fx-'+k).value)/100;$('fx-style').value='custom';updateEffect(k);applyFX();save()};const dial=$('dial-'+k);let grab;
dial.onpointerdown=e=>{if(e.button!==0)return;dial.setPointerCapture(e.pointerId);grab={y:e.clientY,v:state.fx[k]};};
dial.onpointermove=e=>{if(!grab)return;state.fx[k]=cl(grab.v+(grab.y-e.clientY)/110,0,1);$('fx-style').value='custom';updateEffect(k);applyFX();save()};
dial.onlostpointercapture=()=>{grab=null};dial.ondblclick=()=>{state.fx[k]=defaults[k];updateEffect(k);applyFX();save()};
}
$('reset-fx').onclick=()=>{edit(()=>{state.fx={...defaults};state.fxBypass=false;state.division=3});$('fx-style').value='custom';save();render();renderRack();applyFX();say('Effects reset. Undo is in Pattern or Session.')};
function renderRack(){
  $('fx-bypass').setAttribute('aria-pressed',String(state.fxBypass));$('fx-bypass').textContent=state.fxBypass?'Bypassed':'Bypass';$('effects').classList.toggle('bypassed',state.fxBypass);$('fx-division').value=String(state.division);
}
$('fx-division').onchange=()=>{edit(()=>{state.division=Number($('fx-division').value)});applyFX();save()};
$('fx-bypass').onclick=()=>{edit(()=>{state.fxBypass=!state.fxBypass});renderRack();applyFX();save()};
$('fx-style').onchange=()=>{
  const patch=fxPatches[$('fx-style').value];if(!patch)return;
  edit(()=>{state.fx={cutoff:1,drive:0,delay:0,reverb:0,chorus:0,crush:0,pan:0,highpass:0,...patch};
  state.fxBypass=false});render();renderRack();applyFX();save()
};
renderRack();
let octave=2,writeNotes=false;
for(let i=0;i<16;i++)$('synth-step').add(new Option(String(i+1),String(i)));
const synthKeys=Array.from({length:12},(_,i)=>{
  const b=document.createElement('button');b.className='synth-key'+([1,3,6,8,10].includes(i)?' sharp':'');
  const hit=()=>{
    const note=(octave+1)*12+i, bank=data();
    if(writeNotes){edit(()=>{bank.notes[step]=note;if(!bank.tracks[5].steps[step])bank.tracks[5].steps[step]=1});save();render()}
    const notes=bank.notes.slice();notes[step]=note;
    wakeScope(true);b.classList.remove('fired');requestAnimationFrame(()=>b.classList.add('fired'));
    audio.audition(5,{...audible(-1),tracks:bank.tracks,notes,slides:bank.slides,selectedStep:step}).catch(e=>say(e.message));
  };
  b.onpointerdown=e=>{if(e.button===0)hit()};b.onclick=e=>{if(e.detail===0)hit()};
  $('synth-keys').append(b);return b
});
for(const [k,label] of Object.entries(synthNames)){
  const wrap=document.createElement('label');wrap.className='synth-param';
  wrap.innerHTML=`${label}<output id="synth-value-${k}"></output><input id="synth-${k}" aria-label="${label}" type="range" min="0" max="100">`;
  $('synth-controls').append(wrap);
  $('synth-'+k).oninput=()=>{state.synth[k]=Number($('synth-'+k).value)/100;$('synth-preset').value='custom';renderSynth();save()};
}
function renderSynth(){
  $('synth-wave').value=state.synth.wave;$('synth-oct').value='C'+octave;
  $('synth-step').value=String(step);$('synth-write').setAttribute('aria-pressed',String(writeNotes));
  $('synth-slide').setAttribute('aria-pressed',String(!!data().slides[step]));
  synthKeys.forEach((b,i)=>{b.textContent=midiNames[i];b.setAttribute('aria-label','Play synth '+midiNames[i]+octave)});
  for(const k of Object.keys(synthNames)){const n=Math.round(state.synth[k]*100);$('synth-'+k).value=n;$('synth-value-'+k).value=n+'%'}
}
$('oct-down').onclick=()=>{octave=Math.max(1,octave-1);renderSynth()};
$('oct-up').onclick=()=>{octave=Math.min(4,octave+1);renderSynth()};
$('synth-step').onchange=()=>{step=Number($('synth-step').value);render()};
$('synth-write').onclick=()=>{writeNotes=!writeNotes;renderSynth()};
$('synth-slide').onclick=()=>{edit(()=>{data().slides[step]=!data().slides[step]});save();render()};
$('synth-wave').onchange=()=>{edit(()=>{state.synth.wave=$('synth-wave').value});$('synth-preset').value='custom';save();render()};
$('synth-preset').onchange=()=>{const patch=synthPatches[$('synth-preset').value];if(!patch)return;edit(()=>{state.synth={...patch}});save();render()};
function setThrow(v){throwing=v;$('throw').setAttribute('aria-pressed',String(v));applyFX()}
$('throw').onpointerdown=e=>{$('throw').setPointerCapture(e.pointerId);setThrow(true)};
for(const ev of ['pointerup','pointercancel','lostpointercapture','blur'])$('throw').addEventListener(ev,()=>setThrow(false));
$('throw').onkeydown=e=>{if(e.code==='Space'||e.code==='Enter'){e.preventDefault();setThrow(true)}};
$('throw').onkeyup=e=>{if(e.code==='Space'||e.code==='Enter'){e.preventDefault();setThrow(false)}};
async function fullscreen(){try{if(document.fullscreenElement){await document.exitFullscreen();return}const el=document.documentElement;const call=el.requestFullscreen||el.webkitRequestFullscreen;if(call)await call.call(el);else say('Fullscreen isn’t supported here. The deck still fills the page.')}catch{say('Fullscreen isn’t available in this browser view.')}}
$('full').onclick=fullscreen;
async function transport(){
  if(starting)return;
  if(playing){audio.stop();playing=false;last=-1;active=state.bank;queued=null;render();$('signal').textContent='STANDBY'}
  else {starting=true;active=state.bank;queued=null;
    const result=audio.play(audible);
    if(!fullTried&&!matchMedia('(display-mode: standalone)').matches&&matchMedia('(max-width: 680px), (pointer: coarse)').matches){fullTried=true;if(!document.fullscreenElement)void fullscreen()}
    try{await result;playing=true;render();wakeScope()}catch(e){say('Audio couldn’t start. Tap Play to try again.');console.error(e)}finally{starting=false}
  }
  $('play').setAttribute('aria-pressed',String(playing));$('play').innerHTML=playing?'<span class="transport-glyph" aria-hidden="true">■</span><span>Stop</span>':'<span class="transport-glyph" aria-hidden="true">▶︎</span><span>Play</span>';
}
$('play').onclick=transport;
document.addEventListener('keydown',e=>{if(e.repeat||e.metaKey||e.ctrlKey||e.altKey||e.target.closest('button,input,select,a'))return;if(e.code==='Space'){e.preventDefault();transport()}else if(/^Digit[1-7]$/.test(e.code)){e.preventDefault();physicalPads[Number(e.code.at(-1))-1].click()}});
$('wav').onclick=async()=>{const b=$('wav');b.disabled=true;const bars=loops.some(x=>x&&!x.muted&&x.bars===4&&x.halfSpeed)?8:4;say('Rendering '+bars+' bars…');try{const s={...audible(-1),...data(),tracks:data().tracks.map((t,i)=>({...t,muted:solo>=0?solo!==i:t.muted})),sample};const blob=await audio.exportWav(s,bars);const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='pressure-deck-'+(state.bank?'B':'A')+'.wav';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);say(bars+'-bar WAV exported.')}catch(e){console.error(e);say('Couldn’t export WAV on this browser.')}finally{b.disabled=false}};
let mp3File=null;
// Only onFile replaces the previous take. A failed start, empty take or
// encoder failure must leave it available for another download.
const guard=$('take-guard');
$('take-cancel').onclick=()=>guard.close();
$('take-download').onclick=()=>{if(downloadTake())guard.close()};
$('take-replace').onclick=()=>{guard.close();if(recorder.state==='idle')void recorder.start()};
const clockText=n=>Math.floor(n/60)+':'+String(Math.floor(n)%60).padStart(2,'0');
const recorder=new SessionRecorder(audio,{
  onStatus:(mode,message,elapsed)=>{
    const btn=$('mp3-record'),recording=mode==='recording',pending=mode==='starting'||mode==='finishing';
    $('record-indicator').hidden=!recording;$('record-clock').textContent=clockText(elapsed);
    btn.disabled=pending;btn.setAttribute('aria-pressed',String(recording));
    btn.textContent=recording?'■ Stop MP3':'● Record MP3';
    $('mp3-save').disabled=!mp3File||mode!=='idle';
    const copy=recording?'Recording '+clockText(elapsed)+' / 15:00 · live mix':message;
    $('mp3-status').textContent=copy;
  },
  onFile:(blob,seconds)=>{mp3File={blob,seconds,requested:false,name:'pressure-deck-'+new Date().toISOString().replace(/[:.]/g,'-').slice(0,19)+'.mp3'};}
});
$('mp3-record').onclick=()=>{
  if(recorder.state==='recording')return recorder.stop();
  if(recorder.state!=='idle')return;
  if(mp3File&&!mp3File.requested)return guard.showModal();
  void recorder.start();
};
function downloadTake(){
  if(!mp3File)return false;
  try{
    const url=URL.createObjectURL(mp3File.blob),a=document.createElement('a');
    setTimeout(()=>URL.revokeObjectURL(url),30000);
    a.href=url;a.download=mp3File.name;a.click();mp3File.requested=true;
    $('mp3-status').textContent='MP3 requested · '+clockText(mp3File.seconds)+' · Check downloads before recording again.';
    return true;
  }catch{
    $('mp3-status').textContent='Could not start the download. Your take is still here.';
    guard.close();return false;
  }
}
$('mp3-save').onclick=downloadTake;
window.addEventListener('pagehide',()=>recorder.cancel());
$('midi-export').onclick=()=>{
  const blob=acidMidi(data(),state.bpm,state.swing/100),url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download='pressure-deck-acid-'+(state.bank?'B':'A')+'.mid';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);say('Acid bass MIDI download started.')
};
const mic=new MicSampler();let recording=false,monitor;
function showSample(msg){$('preview-sample').disabled=!sample;$('clear-sample').disabled=!sample;$('sample-status').textContent=msg??(sample?`${(sample.pcm.length/sample.sampleRate).toFixed(2)}s clip · stored on this device`:'Record a sound and sequence it on the Mic voice.')}
function showRecord(){const b=$('record');b.setAttribute('aria-pressed',String(recording));b.textContent=recording?'■ Stop':'● Record'}
async function acceptSample(value,error){recording=false;showRecord();if(!value){if(error)showSample(error.message||'No sample captured.');return;}sample=value;track=6;render();try{await saveSample(sample);showSample()}catch{showSample('Clip ready for this session. Local storage is unavailable.')}}
$('record').onclick=async()=>{
  const b=$('record');b.disabled=true;
  try{if(recording){const value=await mic.stop();if(recording)await acceptSample(value)}else{await mic.start(acceptSample);recording=true;showRecord();showSample('Recording for up to 4 seconds…')}}
  catch(e){recording=false;showRecord();showSample(e?.message||'Mic recording is unavailable here.')}
  finally{b.disabled=false}
};
$('preview-sample').onclick=async()=>{if(!sample)return;try{const C=window.AudioContext||window.webkitAudioContext;monitor??=new C();await monitor.resume();const b=monitor.createBuffer(1,sample.pcm.length,sample.sampleRate);b.copyToChannel(sample.pcm,0);const node=monitor.createBufferSource(), gain=monitor.createGain();node.buffer=b;gain.gain.value=.55;node.connect(gain).connect(monitor.destination);node.start()}catch{showSample('Could not play back the sample.')}};
$('clear-sample').onclick=async()=>{sample=null;if(solo===6)solo=-1;render();showSample();try{await saveSample(null);showSample()}catch{showSample('Cleared for this session. Couldn’t delete the saved clip on this device.')}};
window.addEventListener('pagehide',()=>mic.cancel());restoreSample().then(v=>{if(v&&!sample&&!recording){sample=v;showSample()}}).catch(()=>{});
const loopSay=s=>{$('loop-status').textContent=s};
const loo=(offset)=>loopBank*3+offset;
const availableBars=()=>[1,2,4].includes(Number($('loop-bars').value))?Number($('loop-bars').value):1;
let showLoopEditor=false;
function visitBank(index){loopBank=index;loopSelection=index*3;showLoopEditor=false;renderLoops()}
$('loop-bank-a').onclick=()=>visitBank(0);
$('loop-bank-b').onclick=()=>visitBank(1);
const sessionOnly=new Set();
async function persistLoops(){
  ++loopEpoch;
  if(!loopStoreReady)throw Error('Saved rack unavailable.');
  const rack=loops.slice();
  await saveLoops(rack);
  // A later successful whole-rack write also saves previously failed imports.
  rack.forEach((clip,i)=>{if(clip===loops[i])sessionOnly.delete(i)});
  loopUndo=await loadLoopUndo();renderLoops();
}
const loopButtons=Array.from({length:3},(_,offset)=>{
  const div=document.createElement('div');div.className='loop-pad';
  div.innerHTML='<span class="loop-name"></span><span class="loop-state"></span><button class="capture"></button><div class="loop-actions"><button class="loop-mute">Mute</button><button class="loop-remove">Clear</button></div><button class="loop-config">Edit</button>';
  $('loops').append(div);
  const capture=div.querySelector('.capture'),mute=div.querySelector('.loop-mute'),remove=div.querySelector('.loop-remove'),edit=div.querySelector('.loop-config');
  edit.onclick=()=>{const i=loo(offset);showLoopEditor=!(showLoopEditor&&loopSelection===i);loopSelection=i;renderLoops()};
  capture.onclick=async()=>{
    if(!loopLoaded||loopBusy!==-1)return;
    const i=loo(offset),bars=availableBars();loopBusy=i;renderLoops();loopSay('Rendering '+bars+' bar'+(bars===1?'':'s')+'…');
    try{
      const type=$('loop-source').value, current=type==='current'?data():makeBank(type);
      const source={...audible(-1),...current,tracks:current.tracks.map((t,k)=>({...t,steps:t.steps.slice(),muted:type==='current'&&solo>=0?solo!==k:t.muted})),notes:current.notes.slice(),slides:current.slides.slice(),fx:{...state.fx,bypass:state.fxBypass,division:state.division},loops:[]};
      loops[i]=await captureLoop(audio,source,bars);sessionOnly.add(i);
      try{await persistLoops();loopSay('Pad '+(i+1)+' ready for the next downbeat.');}catch{loopSay('Loop ready for this session. Local storage unavailable.')}
    }catch(e){loopSay(e?.message||'Could not capture the loop.')}
    finally{loopBusy=-1;renderLoops()}
  };
  mute.onclick=()=>{const i=loo(offset);if(!loops[i])return;loops[i]={...loops[i],muted:!loops[i].muted};renderLoops();persistLoops().catch(()=>loopSay('Changed for this session. Local storage unavailable.'));};
  remove.onclick=async()=>{const i=loo(offset);
    if(!loops[i]&&loopUndo[i]){try{loops[i]=(await undoLoopDelete(i))[i];sessionOnly.delete(i);loopUndo=await loadLoopUndo();renderLoops();loopSay('Pad '+(i+1)+' restored.')}catch{loopSay('Could not restore that pad.')}return}
    if(!loops[i])return;
    loops[i]=null;sessionOnly.delete(i);renderLoops();try{await persistLoops();loopSay('Pad '+(i+1)+' cleared. Undo is available until reload.')}catch{loopSay('Pad cleared for this session. Local deletion failed.')}
  };
  return {div,capture,mute,remove,edit,name:div.querySelector('.loop-name'),label:div.querySelector('.loop-state')};
});
function renderLoops(){
  $('loop-bank-a').setAttribute('aria-pressed',String(loopBank===0));$('loop-bank-b').setAttribute('aria-pressed',String(loopBank===1));
  loopButtons.forEach(({div,capture,mute,remove,edit,name,label},offset)=>{
    const i=loo(offset),slot=loops[i];
    name.textContent='PAD '+(i+1);div.classList.toggle('loaded',!!slot&&!slot.muted);
    div.classList.toggle('picked',showLoopEditor&&loopSelection===i);
    capture.setAttribute('aria-label','Capture loop on pad '+(i+1));mute.setAttribute('aria-label','Mute loop pad '+(i+1));remove.setAttribute('aria-label',(slot?'Clear':'Undo clear on')+' loop pad '+(i+1));edit.setAttribute('aria-label','Edit loop pad '+(i+1));
    capture.textContent=loopBusy===i?'Working…':slot?'Replace':'Capture';capture.disabled=!loopLoaded||loopBusy!==-1;
    mute.disabled=!slot||loopBusy===i;remove.disabled=(!slot&&!loopUndo[i])||loopBusy===i;
    mute.textContent=slot?.muted?'Unmute':'Mute';mute.setAttribute('aria-pressed',String(!!slot?.muted));
    remove.textContent=!slot&&loopUndo[i]?'Undo':'Clear';
    label.textContent=slot&&sessionOnly.has(i)?'SESSION ONLY':slot?((slot.bars??1)+' BAR · '+(slot.muted?'MUTED':slot.bpm+' BPM')):'EMPTY';
  });
  const slot=loops[loopSelection];
  $('loop-editor').hidden=!showLoopEditor;
  $('loop-edit-name').textContent='PAD '+(loopSelection+1);
  $('loop-reverse').setAttribute('aria-pressed',String(!!slot?.reverse));$('loop-half').setAttribute('aria-pressed',String(!!slot?.halfSpeed));
  $('loop-level').value=Math.round((slot?.level??1)*100);$('loop-pan').value=Math.round((slot?.pan??0)*100);
  for(const id of ['loop-level','loop-pan','loop-reverse','loop-half','loop-export'])$(id).disabled=!slot||loopBusy===loopSelection;
  $('loop-import').disabled=!loopLoaded||loopBusy!==-1;
}
function tweakLoop(changes){const i=loopSelection;if(!loops[i])return;loops[i]={...loops[i],...changes};renderLoops();persistLoops().catch(()=>loopSay('Changed for this session. Local storage unavailable.'))}
$('loop-level').onchange=()=>tweakLoop({level:Number($('loop-level').value)/100});
$('loop-pan').onchange=()=>tweakLoop({pan:Number($('loop-pan').value)/100});
$('loop-reverse').onclick=()=>tweakLoop({reverse:!loops[loopSelection]?.reverse});
$('loop-half').onclick=()=>tweakLoop({halfSpeed:!loops[loopSelection]?.halfSpeed});
$('loop-export').onclick=()=>{
  try{const blob=loopWav(loops[loopSelection]);const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='pressure-deck-loop-'+(loopSelection+1)+'.wav';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)}
  catch(e){loopSay(e.message||'Could not export the loop.')}
};
$('loop-import').onclick=()=>$('loop-file').click();
$('loop-file').onchange=async()=>{
  const input=$('loop-file'),file=input.files[0];input.value='';if(!file||!loopLoaded||loopBusy!==-1)return;
  const i=loopSelection,bars=availableBars();loopBusy=i;renderLoops();loopSay('Decoding imported audio…');
  try{
    loops[i]=await importLoop(file,state.bpm,bars);
    sessionOnly.add(i);
    try{
      await persistLoops();
      loopSay('Imported to pad '+(i+1)+' · fitted to '+bars+' bar'+(bars===1?'':'s')+'.');
    }catch{
      loopSay('Pad '+(i+1)+' imported, not saved. Use Edit → WAV before leaving.');
    }
  }
  catch(e){loopSay(e.message||'Could not import this audio.')}
  finally{loopBusy=-1;renderLoops()}
};
renderLoops();
Promise.all([loadLoops(),loadLoopUndo()]).then(([v,undo])=>{if(!loopEpoch&&loopBusy===-1&&Array.isArray(v)&&v.length===6){loops=v;loopUndo=undo;loopStoreReady=true}}).catch(()=>loopSay('Saved pads could not be opened.')).finally(()=>{loopLoaded=true;renderLoops()});
const screen=$('scope'),c=screen.getContext('2d'),wave=new Uint8Array(512);
let scopeTimer=0, scopeUntil=0;
function paintScope(live){
  const w=screen.width,h=screen.height;c.clearRect(0,0,w,h);c.strokeStyle='#26455a';c.lineWidth=1;
  c.beginPath();for(let i=1;i<8;i++){const x=i*w/8;c.moveTo(x,0);c.lineTo(x,h)}for(let i=1;i<4;i++){const y=i*h/4;c.moveTo(0,y);c.lineTo(w,y)}c.stroke();
  if(live&&audio.analyser)audio.analyser.getByteTimeDomainData(wave);else wave.fill(128);
  c.strokeStyle=live?'#83c4ff':'#426f88';c.lineWidth=2;c.beginPath();
  for(let i=0;i<wave.length;i+=4){const x=i*w/(wave.length-4),y=h*.5+(wave[i]-128)*h/230;c[i?'lineTo':'moveTo'](x,y)}
  c.stroke();
}
function wakeScope(tap=false){
  if(tap)scopeUntil=performance.now()+700;
  if(scopeTimer||document.hidden)return;
  const tick=()=>{scopeTimer=0;if(document.hidden)return;const live=playing||performance.now()<scopeUntil;paintScope(live);if(live)scopeTimer=setTimeout(tick,50)};
  scopeTimer=setTimeout(tick,0);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)wakeScope()});
render();paintScope(false);
