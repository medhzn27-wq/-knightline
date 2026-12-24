'use strict';

function createBoardCamera(video, log) {
  const $ = id => document.getElementById(id);
  const target = $('points'), pen = target.getContext('2d');
  const photo = document.createElement('canvas'), crop = document.createElement('canvas');
  const input = crop.getContext('2d', {willReadFrequently:true});
  const output = $('result').getContext('2d');
  const storageKey = 'knightline.board.v2';
  const names = ['a1','h1','h8','a8'];
  const near = ['near left','near right','far right','far left'];
  let running = false, editing = false, showBoard = false, loaded = false;
  let snapToken=0;
  let observer=null, lastVideoTime=-1;
  let worker, timer, timeout, config, mapping, stored, signature, track, source, profile;
  let points = [], pointer, box, inverse, key = 0, painting = false;
  const valid = p => Array.isArray(p) && p.length===2 && p.every(x=>Number.isFinite(x) && x>=0 && x<=1);

  function status(text, error=false) {
    $('visionStatus').textContent = text;
    $('visionStatus').classList.toggle('warn', error);
    if (error) log(text,true);
  }
  function snapshotKey() {
    const info = track.getSettings?.() || {};
    const angle = screen.orientation?.angle ?? window.orientation ?? 0;
    // Store a lens label, never a persistent hardware identifier or a photograph.
    return JSON.stringify([video.videoWidth,video.videoHeight,profile,track.label || '',
      ['rear','default'].includes(source)?source:'selected',info.facingMode,info.zoom,angle]);
  }
  function readSaved() {
    try {
      const item = JSON.parse(localStorage.getItem(storageKey));
      if (item?.points?.length===4 && item.points.every(valid) && !problem(item.points)) return item;
    } catch { log('Saved calibration unavailable.'); }
    return null;
  }
  function problem(list) {
    const w=video.videoWidth, h=video.videoHeight;
    const xy=list.map(([x,y])=>[x*w,y*h]);
    let area=0;
    for(let i=0;i<4;i++){
      const [x,y]=xy[i], [u,v]=xy[(i+1)%4], [a,b]=xy[(i+2)%4];
      const len=Math.hypot(u-x,v-y);
      const cross=(u-x)*(b-v)-(v-y)*(a-u);
      if(len<64) return 'Two corners are too close. Move closer or check your taps.';
      if(cross>=0) return 'Check the order. Start at a1, then h1, h8 and a8. Use an unmirrored view.';
      if(-cross < len*Math.hypot(a-u,b-v)*0.16) return 'The angle is too shallow. Raise the stand and center the lens.';
      area+=x*v-y*u;
    }
    return -area/2 < Math.max(128*128,w*h*.035) ? 'Board too small. Move closer and include all four corners.' : '';
  }

  function drawGrid() {
    const ctx=$('lines').getContext('2d');
    ctx.clearRect(0,0,576,576);
    ctx.strokeStyle='rgba(214,255,154,.78)';
    ctx.lineWidth=1.4;
    ctx.fillStyle='#e0f7c4';
    ctx.font='600 18px system-ui';
    ctx.textAlign='center'; ctx.textBaseline='middle';
    for(let i=0;i<=8;i++){
      const a=32+i*64;
      ctx.beginPath(); ctx.moveTo(a,32);ctx.lineTo(a,544);
      ctx.moveTo(32,a);ctx.lineTo(544,a);ctx.stroke();
      if(i<8) {
        for(const margin of [15,561]){
          ctx.fillText('abcdefgh'[i],a+32,margin);
          ctx.fillText(String(8-i),margin,a+32);
        }
      }
    }
  }
  drawGrid();
  function switchView(on) {
    showBoard = on;
    document.body.classList.toggle('boardView',on);
    $('flat').hidden=!on;
    $('original').setAttribute('aria-pressed',String(!on));
    $('warped').setAttribute('aria-pressed',String(on));
    $('grid').disabled=!on;
    clearTimeout(timer);
    window.dispatchEvent(new Event("boardview"));
    if((on || observer) && !painting) sample();
  }
  function resetJob() {
    observer=null;
    key++;
    clearTimeout(timer); clearTimeout(timeout);
    painting=false; mapping=null; inverse=null;
    switchView(false);
    output.clearRect(0,0,512,512);
    crop.width=crop.height=1;
  }
  function shutdown(){
    resetJob();
    worker?.terminate();
    worker=null; loaded=false;
  }
  function fail(reason) {
    shutdown();
    if (editing) exitEditor();
    $('views').hidden=true;
    $('vision').classList.remove('hasBoard');
    $('calibrate').querySelector('span').textContent='Retry calibration';
    status(reason+' Check offline files and retry.',true);
  }
  function prepare() {
    if (!worker) {
      try { worker = new Worker('./vision-worker.js'); }
      catch(e) {fail('Cannot open vision worker. '+e.message);return;}
      worker.onerror = event => {event.preventDefault();fail(event.message || 'Vision worker failed.');};
      worker.onmessage = ({data}) => {
        if(data.type==='ready'){
          loaded=true;
          log('OpenCV.js 4.10.0 ready on device.');
          if(mapping) configure();
          else clearTimeout(timeout);
          return;
        }
        if(data.id !== undefined && data.id!==key) return;
        if(data.type==='error') { fail('OpenCV error · '+data.text);return; }
        if(data.type==='mapped'){
          clearTimeout(timeout);
          inverse=data.inverse;
          if(!inverse?.every(Number.isFinite)) {fail('Invalid perspective.');return;}
          if(editing){ render(); prompt(); }
          else activate();
        } else if(data.type==='frame'){
          clearTimeout(timeout);
          painting=false;
          if((!showBoard && !observer) || editing) return;
          if(observer && video.currentTime!==lastVideoTime){
            lastVideoTime=video.currentTime;
            observer(data.pixels,performance.now());
          }
          if(showBoard)output.putImageData(new ImageData(data.pixels,512,512),0,0);
          timer=setTimeout(sample,profile==='low'?200:125);
        }
      };
    }
    if(loaded && mapping) configure();
    else if(!loaded) {
      clearTimeout(timeout);
      timeout=setTimeout(()=>fail('OpenCV load timed out.'),60000);
    }
  }
  function configure() {
    clearTimeout(timeout);
    timeout=setTimeout(()=>fail('Mapping timed out.'),10000);
    worker.postMessage({type:'setup',id:key,...mapping});
  }
  function mapCorners(list) {
    resetJob();
    const xs=list.map(p=>p[0]), ys=list.map(p=>p[1]);
    const x=Math.max(0,Math.min(...xs)-.01), y=Math.max(0,Math.min(...ys)-.01);
    const w=Math.min(1,Math.max(...xs)+.01)-x, h=Math.min(1,Math.max(...ys)+.01)-y;
    const sw=w*video.videoWidth, sh=h*video.videoHeight;
    const scale=Math.min(1,(profile==='low'?512:800)/Math.max(sw,sh));
    const width=crop.width=Math.round(sw*scale), height=crop.height=Math.round(sh*scale);
    mapping={x,y,w,h,width,height,corners:list.flatMap(([u,v])=>[(u-x)*width/w-.5,(v-y)*height/h-.5])};
    prepare();
  }
  function activate(){
    $('views').hidden=false;
    $('vision').classList.add('hasBoard');
    $('calibrate').querySelector('span').textContent='Recalibrate';
    status(config.persisted?'Saved on this phone · 8 × 8':'Session only · 8 × 8');
    switchView(true);
    log('Board ready · 512 × 512 · 64 squares · '+(profile==='low'?5:8)+' fps target.');
  }
  function sample() {
    if(!running || editing || (!showBoard && !observer) || !mapping || !inverse || painting) return;
    if(video.readyState<2 || video.paused || track.muted) {
      timer=setTimeout(sample,250);return;
    }
    try {
      const {x,y,w,h,width,height}=mapping, W=video.videoWidth,H=video.videoHeight;
      input.drawImage(video,x*W,y*H,w*W,h*H,0,0,width,height);
      const buffer=input.getImageData(0,0,width,height).data.buffer;
      painting=true;
      timeout=setTimeout(()=>fail('Board update timed out.'),6000);
      worker.postMessage({type:'frame',id:key,buffer},[buffer]);
    } catch(e){fail('Cannot read camera frame. '+e.message);}
  }

  // Apply the inverse homography to the boundaries of each square in the frozen image.
  function project(i,j) {
    const u=i*64-.5,v=j*64-.5,m=inverse, k=m[6]*u+m[7]*v+m[8];
    return [mapping.x+((m[0]*u+m[1]*v+m[2])/k+.5)*mapping.w/mapping.width,
            mapping.y+((m[3]*u+m[4]*v+m[5])/k+.5)*mapping.h/mapping.height];
  }
  const screenPoint=([x,y])=>[box.x+x*box.w,box.y+y*box.h];
  function render(){
    if(!editing || !target.clientWidth || !target.clientHeight)return;
    const W=target.clientWidth,H=target.clientHeight,d=Math.min(2,devicePixelRatio||1);
    if(target.width!==Math.round(W*d)||target.height!==Math.round(H*d)){
      target.width=Math.round(W*d);target.height=Math.round(H*d);
    }
    const s=Math.min(W/photo.width,H/photo.height),w=photo.width*s,h=photo.height*s;
    box={x:(W-w)/2,y:(H-h)/2,w,h};
    pen.setTransform(d,0,0,d,0,0);
    pen.fillStyle='#080b09';pen.fillRect(0,0,W,H);
    pen.drawImage(photo,box.x,box.y,w,h);
    pen.strokeStyle='#caff77';pen.lineWidth=1.6;
    pen.shadowBlur=3;pen.shadowColor='#000';
    pen.beginPath();
    if(inverse){
      for(let i=0;i<=8;i++){
        pen.moveTo(...screenPoint(project(i,0)));pen.lineTo(...screenPoint(project(i,8)));
        pen.moveTo(...screenPoint(project(0,i)));pen.lineTo(...screenPoint(project(8,i)));
      }
    } else points.forEach((p,i)=>i?pen.lineTo(...screenPoint(p)):pen.moveTo(...screenPoint(p)));
    pen.stroke();pen.shadowBlur=0;
    pen.font='bold 13px system-ui';pen.textAlign='center';pen.textBaseline='middle';
    points.forEach((p,i)=>{
      const [x,y]=screenPoint(p);
      pen.fillStyle='#ccfb78';pen.beginPath();pen.arc(x,y,5,0,7);pen.fill();
      const a=Math.max(16,Math.min(W-16,x+(x<W/2?-19:19))),b=Math.max(16,Math.min(H-16,y+(y<H/2?-19:19)));
      pen.beginPath();pen.arc(a,b,14,0,7);pen.fill();
      pen.fillStyle='#101311';pen.fillText(names[i],a,b);
    });
    if(pointer){
      const [x,y]=screenPoint(pointer.p);
      const a=x<W/2?W-61:61,b=y<H/2?H-61:61;
      pen.save();pen.beginPath();pen.arc(a,b,53,0,7);pen.clip();
      pen.fillStyle='#101311';pen.fillRect(a-54,b-54,108,108);
      pen.drawImage(photo,a-(x-box.x)*3,b-(y-box.y)*3,w*3,h*3);
      pen.restore();pen.stroke();
      for(const [cx,cy] of [[x,y],[a,b]]){
        pen.beginPath();pen.moveTo(cx-18,cy);pen.lineTo(cx+18,cy);pen.moveTo(cx,cy-18);pen.lineTo(cx,cy+18);
        pen.shadowBlur=3;pen.stroke();pen.shadowBlur=0;
      }
    }
  }
  function prompt(message=''){
    const n=points.length;
    $('stepName').textContent=n<4?'Tap '+names[n]+' · '+near[n]:'Check the grid';
    $('stepsDone').textContent=n+' / 4';
    $('stepHelp').classList.toggle('warn',!!message);
    $('stepHelp').textContent=message || (n<4?'From White’s side, tap the outer corner of the squares. Hold and drag to magnify.':
      inverse?'Check all 64 squares. If the lines miss, undo and tap again.':'Preparing OpenCV on this phone…');
    $('undo').disabled=!n;
    $('save').disabled=n!==4 || !inverse;
  }
  function begin(){
    if(!running || video.readyState<2){status('Wait for a clear live picture.',true);return;}
    const w=video.videoWidth,h=video.videoHeight,scale=Math.min(1,1600/Math.max(w,h));
    photo.width=Math.round(w*scale);photo.height=Math.round(h*scale);
    photo.getContext('2d').drawImage(video,0,0,photo.width,photo.height);
    resetJob();
    editing=true; points=[];pointer=null;
    document.body.classList.add('calibrating');
    document.querySelector('.controls').inert=true;
    document.querySelector('header').inert=true;
    target.hidden=false;$('steps').hidden=false;
    render();prompt();prepare();
  }
  function exitEditor(){
    editing=false;points=[];pointer=null;
    target.hidden=true;$('steps').hidden=true;
    photo.width=photo.height=target.width=target.height=1;
    document.body.classList.remove('calibrating');
    document.querySelector('.controls').inert=false;
    document.querySelector('header').inert=false;
  }
  function cancel(){
    if(!editing)return;
    exitEditor();resetJob();
    if(config) mapCorners(config.points);
    else shutdown();
  }
  function locate(e){
    const r=target.getBoundingClientRect();
    return [(e.clientX-r.left-box.x)/box.w,(e.clientY-r.top-box.y)/box.h];
  }
  target.onpointerdown=e=>{
    if(!editing || pointer || points.length===4 || !e.isPrimary)return;
    const p=locate(e);
    if(!valid(p)){prompt('Tap inside the camera image.');return;}
    target.setPointerCapture(e.pointerId);
    pointer={id:e.pointerId,p};render();
  };
  target.onpointermove=e=>{
    if(pointer?.id!==e.pointerId)return;
    pointer.p=locate(e).map(a=>Math.max(0,Math.min(a,1)));render();
  };
  target.onpointercancel=target.onlostpointercapture=e=>{
    if(pointer?.id===e.pointerId){pointer=null;render();}
  };
  target.onpointerup=e=>{
    if(pointer?.id!==e.pointerId)return;
    const p=locate(e);pointer=null;
    if(!valid(p)){render();prompt('Release inside the camera image.');return;}
    points.push(p);
    if(points.length===4) {
      const reason=problem(points);
      if(reason){points.pop();render();prompt(reason);return;}
      mapCorners(points);
    }
    if(editing){render();prompt();}
  };
  $('undo').onclick=()=>{pointer=null;points.pop();resetJob();render();prompt();};
  $('abandon').onclick=cancel;
  window.addEventListener('keydown',e=>{if(e.key==='Escape')cancel();});
  $('save').onclick=()=>{
    if(!inverse || points.length!==4)return;
    config={points,signature,persisted:false};
    try {
      localStorage.setItem(storageKey,JSON.stringify({points,signature}));
      config.persisted=true; stored=config;
    } catch {log('Storage blocked. Using calibration for this session.',true);}
    $('clear').hidden=!stored;
    exitEditor();activate();
  };
  $('clear').onclick=()=>{
    try {localStorage.removeItem(storageKey);}
    catch {status('Cannot erase calibration. Check site storage permissions.',true);return;}
    stored=null;config=null;shutdown();showEmpty();log('Forgot calibration.');
  };
  $('original').onclick=()=>switchView(false);
  $('warped').onclick=()=>switchView(true);
  $('grid').onclick=()=>{
    $('lines').hidden=!$('lines').hidden;
    $('grid').setAttribute('aria-pressed',String(!$('lines').hidden));
  };
  $('calibrate').onclick=begin;
  if(window.ResizeObserver)new ResizeObserver(render).observe(target);
  function showEmpty(){
    $('clear').hidden=!stored;
    $('views').hidden=true;
    $('vision').classList.remove('hasBoard');
    $('calibrate').querySelector('span').textContent='Calibrate board';
    status(stored?'Camera setup changed. Calibrate again.':'Four corners · White side first');
  }
  function restore(){
    signature=snapshotKey();
    stored=readSaved();config=null;
    showEmpty();
    if(stored?.signature===signature){
      config={...stored,persisted:true};
      status('Restoring board…');
      mapCorners(config.points);
    }
  }
  function resize(){
    if(!running || !video.videoWidth)return;
    if(signature!==snapshotKey()){
      if(editing) exitEditor();
      shutdown();restore();log('Camera geometry changed. Checking calibration.');
    } else render();
  }
  video.addEventListener('resize',resize);
  window.addEventListener('resize',resize);
  window.addEventListener('orientationchange',()=>setTimeout(resize,300));
  return {
    capture(done){
      if(!running || !inverse || editing || video.readyState<2 || video.paused || track.muted)
        throw Error('Wait for a clear camera frame.');
      const scale=Math.min(1,1600/Math.max(video.videoWidth,video.videoHeight));
      const width=Math.round(video.videoWidth*scale),height=Math.round(video.videoHeight*scale);
      const tmp=document.createElement('canvas');
      tmp.width=width;tmp.height=height;
      const ctx=tmp.getContext('2d');
      ctx.drawImage(video,0,0,width,height);
      const buffer=ctx.getImageData(0,0,width,height).data.buffer;
      tmp.width=tmp.height=1;
      const all=[[0,0],[8,0],[8,8],[0,8]].map(([a,b])=>{
        const [x,y]=project(a,b);return [x*width,y*height];
      });
      let rotation=0,maximum=-Infinity;
      // Choose the cyclic order whose top edge is most horizontal, with
      // the board running downwards. Preserve the calibration for labels.
      for(let k=0;k<4;k++){
        const [a,b,c,d]=[0,1,2,3].map(i=>all[(i+k)%4]);
        const score=b[0]-a[0]+c[0]-d[0]+c[1]-b[1]+d[1]-a[1];
        if(score>maximum){maximum=score;rotation=k;}
      }
      const corners=[0,1,2,3].flatMap(i=>all[(rotation+i)%4]);
      const token=++snapToken,w=worker;
      function handler({data}){
        if(data.type!=='snapshot'||data.token!==token)return;
        w.removeEventListener('message',handler);
        if(data.id===key)done(data);
      }
      w.addEventListener('message',handler);
      w.postMessage({type:'scan',token,id:key,buffer,width,height,rotation,corners},[buffer]);
      return ()=>w.removeEventListener('message',handler);
    },
    // File/rank grid units to normalized coordinates of the original camera image.
    follow(callback){
      observer=callback;
      lastVideoTime=-1;
      if(callback&&!painting){clearTimeout(timer);sample();}
    },
    projection(){
      return running && inverse && !editing ? {flat:showBoard,project} : null;
    },
    start(t,s,q){
      running=true;track=t;source=s;profile=q;
      $('vision').hidden=false;
      restore();
    },
    stop(){
      running=false;
      if(editing) exitEditor();
      shutdown();track=config=stored=null;
      $('vision').hidden=true;
    }
  };
}
