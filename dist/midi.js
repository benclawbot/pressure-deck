// Type-0 MIDI clip: one bar of the selected bass pattern with tempo and swing.
const vlq=n=>{const r=[Math.round(n)&0x7f];n=Math.round(n)>>>7;while(n){r.unshift((n&0x7f)|0x80);n>>>=7}return r};
const ascii=s=>Array.from(s,c=>c.charCodeAt(0));
const big32=n=>[n>>>24&255,n>>>16&255,n>>>8&255,n&255];
export function acidMidi(bank,bpm,swing){
  const bpmSafe=Math.max(70,Math.min(190,Number(bpm)||137));
  const swingSafe=Math.max(0,Math.min(.60,Number(swing)||0))*.36;
  const raw=Math.round(60_000_000/bpmSafe);
  const track=[0,0xff,0x51,3,raw>>>16&255,raw>>>8&255,raw&255,0,0xff,0x58,4,4,2,24,8];
  const label=ascii('Pressure Deck Acid');track.push(0,0xff,0x03,label.length,...label);
  let tick=0,previous=0;
  for(let i=0;i<16;i++){
    const length=Math.round(120*(1+(i%2?-1:1)*swingSafe));const intensity=bank.tracks[5].steps[i];
    if(intensity){
      const pitch=Math.min(127,Math.max(0,bank.notes[i]|0));
      track.push(...vlq(tick-previous),0x90,pitch,intensity===2?113:84);
      const gate=bank.slides[(i+1)%16]&&bank.tracks[5].steps[(i+1)%16]?length:Math.round(length*.79);
      track.push(...vlq(gate),0x80,pitch,0);previous=tick+gate;
    }
    tick+=length;
  }
  track.push(...vlq(tick-previous),0xff,0x2f,0);
  return new Blob([new Uint8Array([...ascii('MThd'),0,0,0,6,0,0,0,1,1,224,...ascii('MTrk'),...big32(track.length),...track])],{type:'audio/midi'});
}
