const workletURL=new URL('./session-tap.js',import.meta.url);
const encoderURL=new URL('./session-encoder.js',import.meta.url);
const registered=new WeakMap();
export class SessionRecorder {
  constructor(engine,{onStatus=()=>{},onFile=()=>{}}={}){
    this.engine=engine;this.onStatus=onStatus;this.onFile=onFile;
    this.state='idle';this.token=0;this.frames=0;this.rate=1;this.elapsed=0;
  }
  status(state,message){
    this.state=state;this.onStatus(state,message,this.elapsed);
  }
  async start(){
    if(this.state!=='idle')return;
    const token=++this.token;this.elapsed=0;this.frames=0;this.status('starting','Preparing MP3 recorder…');
    try{
      const ctx=await this.engine.context();
      if(!ctx.audioWorklet||!globalThis.AudioWorkletNode||!globalThis.Worker)throw Error('Live MP3 recording needs a browser with AudioWorklet support.');
      const added=registered.get(ctx)??ctx.audioWorklet.addModule(workletURL);
      registered.set(ctx,added);await added.catch(e=>{registered.delete(ctx);throw e});
      if(token!==this.token)return;
      this.rate=ctx.sampleRate;
      const tap=this.tap=new AudioWorkletNode(ctx,'pressure-session-tap',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:2,channelCountMode:'explicit',processorOptions:{frames:ctx.sampleRate*900}});
      const worker=this.worker=new Worker(encoderURL,{type:'module'});
      worker.onerror=()=>this.fail('The MP3 encoder couldn’t load.');
      worker.onmessage=({data:x})=>{
        if(token!==this.token)return;
        if(x.type==='ready'){
          clearTimeout(this.timer);
          this.engine.master.connect(tap);tap.connect(ctx.destination);
          this.status('recording','Recording the live mix.');tap.port.postMessage('start');
        }else if(x.type==='done'){
          this.cleanup();
          if(this.elapsed<.075||!x.blob?.size){this.status('idle','Nothing long enough to save. Try another take.');return}
          this.onFile(x.blob,this.elapsed);
          this.status('idle','Take ready. Tap Save MP3 to download it.');
        }else if(x.type==='error')this.fail('MP3 encoding failed. Try again.');
      };
      tap.onprocessorerror=()=>this.fail('Audio capture stopped unexpectedly.');
      tap.port.onmessage=({data:x})=>{
        if(token!==this.token)return;
        this.frames=x.frames;const old=this.elapsed;
        this.elapsed=this.frames/this.rate;
        if(x.type==='pcm'){
          worker.postMessage(x,[x.l.buffer,x.r.buffer]);
          if(this.state==='recording'&&Math.floor(old)!==Math.floor(this.elapsed))this.status('recording','Recording the live mix.');
        }else if(x.type==='ended')this.finish();
      };
      this.timer=setTimeout(()=>this.fail('The MP3 recorder couldn’t start.'),10000);
      worker.postMessage({type:'init',rate:this.rate});
    }catch(e){if(token===this.token)this.fail(e?.message??'MP3 recording is unavailable.')}
  }
  stop(){
    if(this.state!=='recording')return;
    this.status('finishing','Finishing the MP3…');
    this.tap.port.postMessage('stop');
    this.timer=setTimeout(()=>this.finish(),1500);
  }
  finish(){
    if(this.finalizing||!this.worker)return;
    this.finalizing=true;clearTimeout(this.timer);
    this.status('finishing','Finishing the MP3…');
    this.worker.postMessage({type:'finish'});
    this.timer=setTimeout(()=>this.fail('The MP3 encoder did not finish.'),15000);
  }
  fail(message){
    this.cleanup();this.status('idle',message);
  }
  cleanup(){
    this.token++;clearTimeout(this.timer);this.finalizing=false;
    if(this.tap){try{this.engine.master.disconnect(this.tap)}catch{}try{this.tap.disconnect()}catch{}this.tap.port.close();this.tap=null;}
    this.worker?.terminate();this.worker=null;
  }
  cancel(){this.cleanup();this.status('idle','Recording ended.');}
}
