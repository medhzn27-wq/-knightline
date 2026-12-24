'use strict';

// CrispChess MobileNetV3-Small pair. Class order comes from the training
// folders, not the chess.js piece order. All URLs are local to this worker.
const labels='bknpqrBKNPQR';
const mean=[.485,.456,.406], std=[.229,.224,.225];
const normalized=mean.map((m,i)=>Float32Array.from({length:256},(_,n)=>(n/255-m)/std[i]));
function progress(text,percent){postMessage({type:'progress',text,percent});}

// The 400 px playing area sits inside an 800 px warp. Use the full
// field outside the grid for the parts of pieces extending past the board.
function extract(image,ids,pieces){
  const height=pieces?200:100,plane=100*height;
  const tensor=new Float32Array(ids.length*3*plane);
  ids.forEach((i,n)=>{
    const row=i>>3,col=i%8;
    let x0=175+50*col,y0=175+50*row,w=100,h=100;
    if(pieces){
      const left=col<4 ? (4-col)*.25 : 0;
      const right=col>=4 ? (col-3)*.25 : 0;
      x0=Math.floor(200+50*(col-left));
      y0=Math.floor(200+50*(row-1-2*(7-row)/7));
      w=Math.floor(200+50*(col+1+right))-x0;
      h=250+50*row-y0;
    }
    for(let ch=0;ch<3;ch++){
      const map=normalized[ch],start=(3*n+ch)*plane;
      if(pieces)tensor.fill(map[0],start,start+plane);
      const flip=pieces&&col<4,step=flip?-4:4;
      for(let y=0;y<h;y++){
        let src=((y0+y)*800+x0+(flip?w-1:0))*4+ch;
        let dst=start+100*(height-h+y);
        for(let x=0;x<w;x++,src+=step)tensor[dst++]=map[image[src]];
      }
    }
  });
  return new ort.Tensor('float32',tensor,[ids.length,3,height,100]);
}
function probability(logits,base,width){
  let j=0,sum=0;
  for(let i=1;i<width;i++)if(logits[base+i]>logits[base+j])j=i;
  for(let i=0;i<width;i++)sum+=Math.exp(logits[base+i]-logits[base+j]);
  if(!Number.isFinite(sum))throw Error('Invalid classifier scores.');
  return {best:j,p:1/sum};
}
async function predict(img,ids,pieces){
  const file=pieces?'board_photo_pieces.onnx':'board_photo_occupancy.onnx';
  const label=pieces?'Identifying pieces':'Checking squares';
  progress(label,pieces?56:9);
  const net=await ort.InferenceSession.create(new URL(file,location.href).href,{
    executionProviders:['wasm'],graphOptimizationLevel:'all',executionMode:'sequential'
  });
  const results=[];
  try{
    for(let k=0;k<ids.length;k+=4){
      const group=ids.slice(k,k+4),input=extract(img,group,pieces);
      const {logits}=await net.run({input});
      const width=pieces?12:2;
      if(logits.data.length!==width*group.length)throw Error('Model dimensions do not match.');
      group.forEach((i,n)=>{results[i]=probability(logits.data,n*width,width);});
      const done=k+group.length;
      progress(label+' · '+done+' / '+ids.length,(pieces?56:10)+Math.round(43*done/ids.length));
    }
  } finally {await net.release();}
  return results;
}
// Translate photo-order grid cells to White's view using the calibration,
// independent of how the physical board or the phone is oriented.
function canonical(i,rotation){
  let r=i>>3,c=i%8;
  for(let k=0;k<rotation;k++)[r,c]=[c,7-r];
  return r*8+c;
}
self.onmessage=async ({data:{pixels,rotation}})=>{
  try {
    importScripts('./ort.wasm.min.js');
    ort.env.wasm.numThreads=1;
    ort.env.wasm.proxy=false;
    ort.env.wasm.wasmPaths=new URL('./',location.href).href;
    const all=Array.from({length:64},(_,i)=>i);
    const occupied=await predict(pixels,all,false);
    const ids=all.filter(i=>occupied[i].best===1);
    const pieces=ids.length?await predict(pixels,ids,true):[];
    const list=Array(64),confidence=Array(64);
    for(const i of all){
      const k=canonical(i,rotation);
      list[k]=pieces[i]?labels[pieces[i].best]:'';
      confidence[k]=occupied[i].p*(pieces[i]?.p??1);
    }
    postMessage({type:'result',list,confidence});
  } catch(err) {postMessage({type:'error',text:String(err?.message||err).slice(0,320)});}
};
