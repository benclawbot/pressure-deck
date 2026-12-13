import {Engine} from './engine.js';
import {MicSampler,restoreSample,saveSample} from './sampler.js';
import {captureLoop,loadLoops,saveLoops} from './looper.js';
import {SessionRecorder} from './session-recorder.js';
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
const defaults={cutoff:.92,drive:.27,delay:.16,reverb:.12};
const fxNames={cutoff:'Low-pass',drive:'Drive',delay:'Tempo delay',reverb:'Reverb'};
const midiNames=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const noteName=n=>midiNames[n%12]+(Math.floor(n/12)-1);
const tempos={warehouse:137,machine:128,blank:137};
const patterns={
warehouse:[[2,0,0,0,2,0,0,0,2,0,0,0,2,0,0,0],[0,0,0,0,2,0,0,0,0,0,0,0,2,0,0,0],[0,1,1,0,0,1,1,1,0,1,1,0,0,1,1,2],[0,0,1,0,0,0,1,0,0,0,1,0,0,0,1,0],[0,0,0,0,0,0,0,1,0,0,0,0,0,1,0,0],[2,0,1,0,0,1,0,2,0,1,0,1,2,0,1,0]],
machine:[[2,0,0,0,1,0,0,1,2,0,0,0,1,0,0,0],[0,0,0,0,2,0,0,1,0,0,0,0,2,0,0,0],[1,0,1,1,0,1,0,1,1,0,1,1,0,1,0,2],[0,0,0,0,0,0,1,0,0,0,0,0,0,0,1,0],[0,1,0,0,0,0,0,1,0,0,1,0,0,1,0,0],[0,1,0,2,0,0,1,0,2,0,0,1,0,1,0,2]]
};
const pitches=[43,43,43,43,43,38,43,44,43,43,43,41,43,43,38,43];
const makeBank=(id='blank')=>({tracks:names.map((_,i)=>({steps:(patterns[id]?.[i]??Array(16).fill(0)).slice(),level:[.86,.60,.47,.52,.56,.66,.72][i],muted:false})),notes:pitches.slice(),slides:Array(16).fill(false)});
const STORAGE='pressure-deck:v1';
const cl=(n,a,b)=>Math.min(b,Math.max(a,n));
function load(){
  try{const x=JSON.parse(localStorage.getItem(STORAGE));if(!x||!Array.isArray(x.banks)||x.banks.length!==2)return null;
    const bank=b=>{const base=makeBank();b?.tracks?.slice(0,7).forEach((t,i)=>{if(!t)return;base.tracks[i]={steps:base.tracks[i].steps.map((_,j)=>cl(Number(t.steps?.[j])||0,0,2)|0),level:cl(Number.isFinite(t.level)?t.level:base.tracks[i].level,0,1),muted:!!t.muted}});base.notes=base.notes.map((n,j)=>cl(Number(b?.notes?.[j])||n,24,72)|0);base.slides=base.slides.map((_,j)=>!!b?.slides?.[j]);return base};
    return {banks:x.banks.map(bank),bank:x.bank===1?1:0,bpm:cl(Number(x.bpm)||137,70,190),swing:cl(Number(x.swing)||0,0,60),fx:Object.fromEntries(Object.keys(defaults).map(k=>[k,cl(Number.isFinite(x.fx?.[k])?x.fx[k]:defaults[k],0,1)]))};
  }catch{return null}
}
let state=load()??{banks:[makeBank('warehouse'),makeBank('machine')],bank:0,bpm:137,swing:12,fx:{...defaults}};
let loops=[null,null,null],loopBusy=-1;
let active=state.bank,queued=null,track=0,step=0,last=-1,playing=false,starting=false,solo=-1,accent=false,throwing=false,sample=null,pointer=null,history=[],fullTried=false;
const data=()=>state.banks[state.bank];
function save(){try{localStorage.setItem(STORAGE,JSON.stringify(state))}catch{}}
function say(s){$('status').textContent=s}
function snapshot(){history.push(JSON.stringify(state));if(history.length>24)history.shift();$('undo').disabled=false;}
const audio=new Engine(i=>{last=i;showHead();$('signal').textContent='LIVE · '+String(i+1).padStart(2,'0');if(i===0)renderBanks()});
function audible(i){
  if(i===0&&queued!==null){active=queued;queued=null}
  const b=state.banks[active];return {...b,tracks:b.tracks.map((t,k)=>({...t,muted:solo>=0?solo!==k:t.muted})),bpm:state.bpm,swing:state.swing/100,fx:{...state.fx,throw:throwing},sample,loops};
}
const html=(t,i)=>'<span>'+codes[i]+' <small>'+names[i]+'</small></span><span class="mini" aria-hidden="true">'+t.steps.map(s=>s?'<i class="on"></i>':'<i></i>').join('')+'</span>';
const perf=$('playpads');
const physicalPads=names.map((name,i)=>{
  const b=document.createElement('button');b.className='playpad';b.setAttribute('aria-label','Play '+name);
  b.innerHTML='<i aria-hidden="true"></i><b>'+codes[i]+'</b><small>'+name+'</small>';
  const hit=()=>{if(i===6&&!sample){say('Record a sample to play the Mic pad.');viewModule($('tab-sampler'));$('record').focus({preventScroll:true});return}b.classList.remove('fired');requestAnimationFrame(()=>b.classList.add('fired'));audio.audition(i,{...audible(-1),...data(),sample,selectedStep:step}).catch(e=>say(e?.message||'Unable to play pad.'))};
  b.onpointerdown=e=>{if(e.button===0)hit()};b.onclick=e=>{if(e.detail===0)hit()};
  perf.append(b);return b;
});
const selectors=names.map((n,i)=>{
  const b=document.createElement('button');b.className='track';b.setAttribute('aria-label',n);b.onclick=()=>{track=i;step=0;render()};$('tracks').append(b);return b});
const keys=Array.from({length:16},(_,i)=>{
  const b=document.createElement('button');b.className='step';b.dataset.step=i;b.onclick=e=>{if(e.detail===0)writeStep(i);};$('steps').append(b);return b;
});
function renderBanks(){
  [0,1].forEach((i)=>{const b=$(i?'pattern-b':'pattern-a');b.setAttribute('aria-pressed',String(state.bank===i));b.textContent=(i?'B':'A')+(queued===i?' ·':playing&&active===i?' ▸':'')});
}
function showHead(){keys.forEach((b,i)=>b.classList.toggle('now',playing&&last===i&&state.bank===active))}
function render(){
  renderBanks(); const bank=data();const t=bank.tracks[track];$('steps').dataset.voice=track;
  selectors.forEach((b,i)=>{b.innerHTML=html(bank.tracks[i],i);b.classList.toggle('active',i===track);b.setAttribute('aria-pressed',String(i===track));b.classList.toggle('is-muted',bank.tracks[i].muted)});
  $('voice').textContent=names[track];$('mute').setAttribute('aria-pressed',String(t.muted));$('solo').setAttribute('aria-pressed',String(solo===track));$('accent').setAttribute('aria-pressed',String(accent));
  $('bass-note').hidden=track!==5;$('note').value=bank.notes[step];$('level').value=Math.round(t.level*100);
  keys.forEach((b,i)=>{const level=t.steps[i];b.classList.toggle('on',!!level);b.classList.toggle('strike',level===2);b.classList.toggle('chosen',track===5&&i===step);b.setAttribute('aria-pressed',String(level>0));b.setAttribute('aria-label',`${names[track]} step ${i+1}${level===2?', accented':''}${track===5?', '+noteName(bank.notes[i]):''}`);b.innerHTML='<span>'+String(i+1).padStart(2,'0')+'</span>'+(track===5&&level?'<small>'+noteName(bank.notes[i])+'</small>':level===2?'<small>◆</small>':'')});
  showHead();$('bpm').value=state.bpm;$('swing').value=state.swing;$('swing-value').value=state.swing+'%';for(const k of Object.keys(defaults))updateEffect(k);
}
function writeStep(i,forced){
  const t=data().tracks[track];step=i;
  if(forced===undefined){snapshot();const level=accent?2:1;t.steps[i]=t.steps[i]===level?0:level}else t.steps[i]=forced;
  save();render();
}
$('steps').addEventListener('pointerdown',e=>{
  const x=e.target.closest('[data-step]');if(!x||e.button!==0)return;
  e.preventDefault();const i=Number(x.dataset.step),level=accent?2:1;
  snapshot();pointer={id:e.pointerId,value:data().tracks[track].steps[i]===level?0:level,visited:new Set([i])};
  $('steps').setPointerCapture(e.pointerId);writeStep(i,pointer.value);
});
$('steps').addEventListener('pointermove',e=>{
  if(pointer?.id!==e.pointerId)return;const x=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-step]');
  if(!x||!$('steps').contains(x))return;const i=Number(x.dataset.step);if(pointer.visited.has(i))return;pointer.visited.add(i);writeStep(i,pointer.value);
});
for(const event of ['pointerup','pointercancel','lostpointercapture'])$('steps').addEventListener(event,e=>{if(pointer?.id===e.pointerId)pointer=null});
function selectBank(i){if(state.bank===i)return;state.bank=i;if(playing)queued=i===active?null:i;else active=i;save();render();say(queued===i?'Pattern '+(i?'B':'A')+' queued for next bar.':'Editing pattern '+(i?'B':'A')+'.')}
$('pattern-a').onclick=()=>selectBank(0);$('pattern-b').onclick=()=>selectBank(1);
$('mute').onclick=()=>{snapshot();const t=data().tracks[track];t.muted=!t.muted;save();render()};$('solo').onclick=()=>{solo=solo===track?-1:track;render()};
$('accent').onclick=()=>{accent=!accent;render()};$('clear').onclick=()=>{snapshot();data().tracks[track].steps.fill(0);save();render();say(names[track]+' cleared. Undo is available.')};
$('level').oninput=()=>{data().tracks[track].level=Number($('level').value)/100;save()};
$('bpm').onchange=()=>{state.bpm=cl(Number($('bpm').value)||137,70,190);save();render()};
$('swing').oninput=()=>{state.swing=Number($('swing').value);$('swing-value').value=state.swing+'%';save()};
for(let n=24;n<=72;n++)$('note').add(new Option(noteName(n),n));
$('note').onchange=()=>{snapshot();data().notes[step]=Number($('note').value);if(!data().tracks[track].steps[step])data().tracks[track].steps[step]=1;save();render()};
$('copy').onclick=()=>{snapshot();state.banks[1-state.bank]=structuredClone(data());save();say('Pattern copied to bank '+(state.bank?'A':'B')+'.')};
$('undo').onclick=()=>{if(!history.length)return;state=JSON.parse(history.pop());if(playing)queued=state.bank===active?null:state.bank;else active=state.bank;save();render();$('undo').disabled=!history.length;say('Previous edit restored.')};
$('preset').onchange=()=>{const id=$('preset').value;if(!id)return;snapshot();state.banks[state.bank]=makeBank(id);state.bpm=tempos[id];save();$('preset').value='';render();say(id==='blank'?'This bank is now empty.':'Preset loaded in this bank.')};
function updateEffect(k){const el=$('fx-'+k);el.value=Math.round(state.fx[k]*100);$('out-'+k).value=el.value+'%';$('dial-'+k).style.setProperty('--angle',(-135+state.fx[k]*270)+'deg')}
function applyFX(){audio.setFX({...state.fx,throw:throwing})}
for(const [k,label] of Object.entries(fxNames)){const box=document.createElement('div');box.className='effect';box.innerHTML=`<label for="fx-${k}">${label}<output id="out-${k}"></output></label><div class="effect-control"><span id="dial-${k}" class="dial" aria-hidden="true"></span><input id="fx-${k}" aria-label="${label}" type="range" min="0" max="100"></div>`;$('effects').append(box);$('fx-'+k).oninput=()=>{state.fx[k]=Number($('fx-'+k).value)/100;updateEffect(k);applyFX();save()};const dial=$('dial-'+k);let grab;
dial.onpointerdown=e=>{if(e.button!==0)return;dial.setPointerCapture(e.pointerId);grab={y:e.clientY,v:state.fx[k]};};
dial.onpointermove=e=>{if(!grab)return;state.fx[k]=cl(grab.v+(grab.y-e.clientY)/110,0,1);updateEffect(k);applyFX();save()};
dial.onlostpointercapture=()=>{grab=null};dial.ondblclick=()=>{state.fx[k]=defaults[k];updateEffect(k);applyFX();save()};
}
$('reset-fx').onclick=()=>{snapshot();state.fx={...defaults};save();render();applyFX()};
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
    if(!fullTried&&matchMedia('(max-width: 680px), (pointer: coarse)').matches){fullTried=true;if(!document.fullscreenElement)void fullscreen()}
    try{await result;playing=true;render()}catch(e){say('Audio couldn’t start. Tap Play to try again.');console.error(e)}finally{starting=false}
  }
  $('play').setAttribute('aria-pressed',String(playing));$('play').innerHTML=playing?'<span class="transport-glyph" aria-hidden="true">■</span><span>Stop</span>':'<span class="transport-glyph" aria-hidden="true">▶︎</span><span>Play</span>';
}
$('play').onclick=transport;
document.addEventListener('keydown',e=>{if(e.repeat||e.metaKey||e.ctrlKey||e.altKey||e.target.closest('button,input,select,a'))return;if(e.code==='Space'){e.preventDefault();transport()}else if(/^Digit[1-7]$/.test(e.code)){e.preventDefault();physicalPads[Number(e.code.at(-1))-1].click()}});
$('wav').onclick=async()=>{const b=$('wav');b.disabled=true;say('Rendering four bars…');try{const s={...audible(-1),...data(),tracks:data().tracks.map((t,i)=>({...t,muted:solo>=0?solo!==i:t.muted})),sample};const blob=await audio.exportWav(s,4);const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='pressure-deck-'+(state.bank?'B':'A')+'.wav';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);say('Four-bar WAV exported.')}catch(e){console.error(e);say('Couldn’t export WAV on this browser.')}finally{b.disabled=false}};
let mp3File=null;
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
  onFile:(blob,seconds)=>{mp3File={blob,seconds,name:'pressure-deck-'+new Date().toISOString().replace(/[:.]/g,'-').slice(0,19)+'.mp3'};}
});
$('mp3-record').onclick=()=>{if(recorder.state==='recording')recorder.stop();else void recorder.start()};
$('mp3-save').onclick=()=>{if(!mp3File)return;const url=URL.createObjectURL(mp3File.blob),a=document.createElement('a');a.href=url;a.download=mp3File.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);$('mp3-status').textContent='MP3 download started · '+clockText(mp3File.seconds);};
window.addEventListener('pagehide',()=>recorder.cancel());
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
$('clear-sample').onclick=async()=>{sample=null;try{await saveSample(null);showSample()}catch{showSample('Cleared for this session. Couldn’t delete the saved clip on this device.')}};
window.addEventListener('pagehide',()=>mic.cancel());restoreSample().then(v=>{if(v&&!sample&&!recording){sample=v;showSample()}}).catch(()=>{});
const loopSay=s=>{$('loop-status').textContent=s};
const loopButtons=loops.map((_,i)=>{
  const div=document.createElement('div');div.className='loop-pad';
  div.innerHTML=`<span class="loop-name">PAD ${i+1}</span><span class="loop-state"></span><button class="capture"></button><div class="loop-actions"><button class="loop-mute">Mute</button><button class="loop-remove">Clear</button></div>`;
  $('loops').append(div);
  const capture=div.querySelector('.capture'),mute=div.querySelector('.loop-mute'),remove=div.querySelector('.loop-remove');
  capture.setAttribute('aria-label','Capture loop on pad '+(i+1));mute.setAttribute('aria-label','Mute loop pad '+(i+1));remove.setAttribute('aria-label','Clear loop pad '+(i+1));
  capture.onclick=async()=>{
    if(loopBusy!==-1)return;
    loopBusy=i;renderLoops();loopSay('Capturing the current pattern…');
    try{
      const current=data(), source={...audible(-1),...current,tracks:current.tracks.map((t,k)=>({...t,steps:t.steps.slice(),muted:solo>=0?solo!==k:t.muted})),notes:current.notes.slice(),slides:current.slides.slice(),loops:[]};
      loops[i]=await captureLoop(audio,source);
      try{await saveLoops(loops);loopSay('Pad '+(i+1)+' ready. It joins at the next bar.');}catch{loopSay('Loop ready for this session. Local storage unavailable.')}
    }catch(e){loopSay(e?.message||'Could not capture the loop.')}
    finally{loopBusy=-1;renderLoops()}
  };
  mute.onclick=()=>{if(!loops[i])return;loops[i]={...loops[i],muted:!loops[i].muted};renderLoops();saveLoops(loops).catch(()=>{});};
  remove.onclick=async()=>{loops[i]=null;renderLoops();try{await saveLoops(loops);loopSay('Pad '+(i+1)+' cleared.')}catch{loopSay('Pad cleared for this session. Local deletion failed.')}};
  return {div,capture,mute,remove,label:div.querySelector('.loop-state')};
});
function renderLoops(){loopButtons.forEach(({div,capture,mute,remove,label},i)=>{
  const slot=loops[i];
  div.classList.toggle('loaded',!!slot&&!slot.muted);
  capture.textContent=loopBusy===i?'Capturing…':slot?'Replace':'Capture';
  capture.disabled=loopBusy!==-1;mute.disabled=remove.disabled=!slot||loopBusy===i;
  mute.textContent=slot?.muted?'Unmute':'Mute';mute.setAttribute('aria-pressed',String(!!slot?.muted));
  label.textContent=slot?('1 BAR · '+(slot.muted?'MUTED':slot.bpm+' BPM')):'EMPTY';
})}
renderLoops();
loadLoops().then(v=>{if(loopBusy===-1&&loops.every(x=>!x)&&Array.isArray(v)&&v.length===3){loops=v;renderLoops()}}).catch(()=>{});
const screen=$('scope'),c=screen.getContext('2d'),wave=new Uint8Array(512);
function scope(){
  const w=screen.width,h=screen.height;c.clearRect(0,0,w,h);c.strokeStyle='#26455a';c.lineWidth=1;
  c.beginPath();for(let i=1;i<8;i++){const x=i*w/8;c.moveTo(x,0);c.lineTo(x,h)}for(let i=1;i<4;i++){const y=i*h/4;c.moveTo(0,y);c.lineTo(w,y)}c.stroke();
  if(audio.analyser)audio.analyser.getByteTimeDomainData(wave);else wave.fill(128);
  c.strokeStyle=audio.analyser?'#83c4ff':'#426f88';c.lineWidth=2;c.beginPath();wave.forEach((a,i)=>{const x=i*w/(wave.length-1),y=h*.5+(a-128)*h/230;c[i?'lineTo':'moveTo'](x,y)});c.stroke();requestAnimationFrame(scope)
}
render();scope();
