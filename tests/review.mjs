import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

// Exercise the shipped page's handlers with deterministic fake audio/storage.
// No microphones, MP3s or user device data are accessed.
const source=readFileSync(new URL('../dist/main.js',import.meta.url),'utf8').replace(/^import .*$/gm,'');
const element=()=>({
  dataset:{},style:{setProperty(){}},classList:{add(){},toggle(){},remove(){}},
  append(){},add(){},setAttribute(){},addEventListener(){},getContext(){return new Proxy({},{get:()=>()=>{}})},
  showModal(){this.open=true},close(){this.open=false},querySelector:element
});
async function studio({loadFailure=false,full=false}={}){
  const els=new Map(),get=id=>{if(!els.has(id))els.set(id,element());return els.get(id)};
  let starts=0,callbacks,downloads=[],fail=false,storageFull=full;
  const context={
    window:element(),document:{...element(),getElementById:get,createElement:()=>({...element(),click(){if(fail)throw Error();downloads.push(this.download)}}),querySelectorAll:()=>[]},
    localStorage:{getItem(){return null}},structuredClone,Option:class{},requestAnimationFrame:()=>1,setTimeout(){},clearTimeout(){},
    Engine:class{},MicSampler:class{},SessionRecorder:class{constructor(_,c){callbacks=c;this.state='idle'}start(){starts++; callbacks.onStatus('idle','Fake failure',0)}},
    restoreSample:async()=>null,saveSample:async()=>null,loadLoops:async()=>{if(loadFailure)throw Error();return Array(6).fill(null)},
    saveLoops:async()=>{if(storageFull)throw Error('QuotaExceededError')},loadLoopUndo:async()=>Array(6).fill(false),
    importLoop:async file=>{if(!file.valid)throw Error('Decode failed');return {bars:1,bpm:123}},
    loopWav:()=>new Blob(['wav']),URL
  };
  const run=script=>runInNewContext(script,context);
  run(source);
  await new Promise(resolve=>setImmediate(resolve));
  return {get,run,downloads,callbacks,starts:()=>starts,block:v=>{fail=v},free:()=>{storageFull=false}};
}
test('C1-1 Cancel, save and discard: keep prior MP3 through a failed start or download',async()=>{
  const {get,run,downloads,callbacks,starts,block}=await studio();
  const first=new Blob(['take 1']);
  callbacks.onFile(first,5);get('mp3-record').onclick();
  assert.ok(get('take-guard').open);get('take-cancel').onclick();assert.equal(starts(),0);
  get('mp3-record').onclick();get('take-replace').onclick();assert.equal(starts(),1);assert.equal(run('mp3File.blob'),first);
  block(true);get('mp3-record').onclick();get('take-download').onclick();assert.equal(run('mp3File.requested'),false);
  block(false);get('mp3-record').onclick();get('take-download').onclick();assert.equal(downloads.length,1);assert.equal(starts(),1);
  get('mp3-record').onclick();assert.equal(starts(),2);assert.equal(run('mp3File.blob'),first);
});
test('C1-2 removing the mic releases only mic solo, not the other track mutes',async()=>{
  const {get,run}=await studio();
  run('data().tracks[0].muted=true;sample={};track=6');get('solo').onclick();assert.ok(run('audible(-1).tracks[1].muted'));
  await get('clear-sample').onclick();assert.equal(get('solo').textContent,'Solo');
  assert.ok(run('audible(-1).tracks[0].muted'));assert.equal(run('audible(-1).tracks[1].muted'),false);
  run('sample={};track=1');get('solo').onclick();await get('clear-sample').onclick();assert.equal(run('solo'),1);
});
test('C1-3 steps, bank presets and FX reset leave later mix adjustments alone',async()=>{
  const {get,run}=await studio();
  run('writeStep(1)');get('bpm').value=155;get('bpm').onchange();get('level').value=36;get('level').oninput();
  get('undo').onclick();assert.equal(run('data().tracks[0].steps[1]'),0);
  assert.equal(run('state.bpm'),155);assert.equal(run('data().tracks[0].level'),.36);
  get('preset').value='dub';get('preset').onchange();get('level').value=20;get('level').oninput();get('undo').onclick();
  assert.equal(run('data().tracks[0].level'),.20);assert.equal(run('state.bpm'),155);
  run('state.fx.drive=.52;state.fx.cutoff=.28');get('reset-fx').onclick();get('fx-drive').value=80;get('fx-drive').oninput();get('undo').onclick();
  assert.equal(run('state.fx.drive'),.8);assert.equal(run('state.fx.cutoff'),.28);
});
for(const problem of ['loadFailure','full']){
  test('C1-4 imported audio stays playable and exportable on '+problem,async()=>{
    const {get,run,free,downloads}=await studio({[problem]:true});
    const input=get('loop-file');input.files=[{valid:true}];await input.onchange();
    assert.equal(run('audible(-1).loops[0].bpm'),123);assert.match(get('loop-status').textContent,/imported, not saved.*WAV/);
    assert.equal(run('loopButtons[0].label.textContent'),'SESSION ONLY');assert.equal(get('loop-export').disabled,false);
    get('loop-export').onclick();assert.match(downloads[0],/\.wav$/);
    input.files=[{}];await input.onchange();assert.match(get('loop-status').textContent,/Decode failed/);assert.equal(run('loops[0].bpm'),123);
    if(problem==='full'){free();await run('persistLoops()');assert.match(run('loopButtons[0].label.textContent'),/123 BPM/)}
  });
}
