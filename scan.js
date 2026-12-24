import {moving,sampleBoard} from './tracking.js';

// With no prior position, reject large regions that obscure the grid.
// A small, motionless finger can still fool this test. Always review.
function obscured(frame){
  const colors=[];
  for(let i=0;i<64;i++){
    const start=((i>>3)*16*128+(i%8)*16)*3;
    colors.push([0,1,2].map(c=>{
      const v=[130,141,1794,1805].map(x=>frame[start+x*3+c]).sort((a,b)=>a-b);
      return (v[1]+v[2])/2;
    }));
  }
  let missing=0;
  for(let i=0;i<64;i++)for(const j of [i+1,i+8]){
    if(j>=64 || (i+1===j&&!(j%8)))continue;
    if(colors[i].every((a,c)=>Math.abs(a-colors[j][c])<14))missing++;
  }
  return missing>=7;
}

export function readPosition(board,progress,signal){
  return new Promise((resolve,reject)=>{
    let stopped=false,worker,timer,anchor,time,count=0,release,watching=false;
    function finish(err,value){
      if(stopped)return;
      stopped=true;
      clearTimeout(timer);
      if(watching)board.follow(null);
      release?.();
      worker?.terminate();
      signal.removeEventListener('abort',cancel);
      if(err)reject(err);else resolve(value);
    }
    function cancel(){finish(new DOMException('Scan cancelled.','AbortError'));}
    signal.addEventListener('abort',cancel,{once:true});
    function wait(ms,message){
      clearTimeout(timer);timer=setTimeout(()=>finish(Error(message)),ms);
    }
    function classify({pixels,rotation,error,photo}){
      if(stopped)return;
      if(error){finish(Error(error));return;}
      try{
        const current=sampleBoard(photo);
        // Reject a hand entering between the last stability check and capture.
        // Allow small resampling differences from the higher-resolution snapshot.
        let shifted=0;
        for(let i=0;i<current.length;i+=3){
          if(Math.abs(current[i]-anchor[i])+Math.abs(current[i+1]-anchor[i+1])+
             Math.abs(current[i+2]-anchor[i+2])>120)shifted++;
        }
        if(obscured(current)||shifted>current.length/150)
          throw Error('Board moved or covered. Remove hands and scan again.');
        progress('Loading local models…',7);
        worker=new Worker('./scan-worker.js');
        worker.onerror=e=>{e.preventDefault();finish(Error(e.message||'Could not start scan worker.'));};
        worker.onmessage=({data})=>{
          if(stopped)return;
          if(data.type==='error')finish(Error(data.text));
          else if(data.type==='progress'){
            progress(data.text,data.percent);
            wait(60000,'The scan stalled. Check offline files and retry.');
          } else if(data.type==='result'){
            if(data.list?.length!==64||data.confidence?.length!==64)finish(Error('Incomplete scan.'));
            else finish(null,{...data,photo});
          }
        };
        worker.postMessage({pixels,rotation},[pixels.buffer]);
      }catch(e){finish(e);}
    }
    progress('Hold still and remove your hands.',1);
    wait(16000,'No clear board. Check lighting, corners and camera, then try again.');
    watching=true;
    board.follow((pixels,now)=>{
      if(stopped||!watching)return;
      try{
        const small=sampleBoard(pixels);
        if(obscured(small)){
          anchor=null;progress('Clear the board edges and check the grid.',1);return;
        }
        if(!anchor||moving(anchor,small)||now-time>2300){
          anchor=small;time=now;count=1;progress('Hold still and remove your hands.',2);return;
        }
        if(++count<4||now-time<700)return;
        board.follow(null);watching=false;
        wait(60000,'Scan timed out. Check the model files in Diagnostics.');
        progress('Preparing a still frame…',5);
        release=board.capture(classify);
      }catch(e){finish(e);}
    });
  });
}
