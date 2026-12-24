import {Chess, DEFAULT_POSITION, validateFen} from './chess.js';

const $ = id=>document.getElementById(id);
const {board,log}=window.knightline;
const names={p:'pawn',r:'rook',n:'knight',b:'bishop',q:'queen',k:'king'};
const files='abcdefgh';
const coord=i=>files[i%8]+(8-Math.floor(i/8));
const idx=s=>(8-Number(s[1]))*8+files.indexOf(s[0]);
const side=t=>t==='w'?'White':'Black';
const colors=['#67f88c','#ffce57','#72c9ff'];
const puzzle='rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq g3 0 2';
const canvas=$('arrows'), ctx=canvas.getContext('2d'), editor=$('editor');
let game=new Chess(), draft, setup=false, selected=-1, pending=null, brush='K';
let active=false, rows=[], focus=-1, engine=null, watchdog, busy=false, status='', failed=false;
let frame;
const squares=[];
function position(chess) {
  return chess.board().flat().map(p=>p?(p.color==='w'?p.type.toUpperCase():p.type):'');
}
function pieceName(p){return p?((p===p.toUpperCase()?'White ':'Black ')+names[p.toLowerCase()]):'empty';}

// Original monochrome pieces, drawn from paths in a 100-unit square.
const shapes={
  p:'M30 70 Q43 57 40 45 A16 16 0 1 1 60 45 Q57 57 70 70 Z',
  n:'M23 70 Q23 59 46 43 L49 35 L31 48 L20 43 L18 36 L37 18 L37 8 L50 16 Q80 16 78 70 Z M39 27 L42 26 M58 24 Q71 37 68 61',
  r:'M28 69 L34 43 L25 35 L25 15 L37 15 L37 25 L44 25 L44 15 L56 15 L56 25 L63 25 L63 15 L75 15 L75 35 L66 43 L72 69 Z M34 43 H66 M26 35 H74',
  b:'M27 70 Q41 56 35 49 Q20 34 50 13 Q80 34 65 49 Q59 56 73 70 Z M60 22 L47 39 M36 51 H64 M40 57 H60',
  q:'M29 68 L17 24 L37 43 L34 17 L46 38 L50 12 L54 38 L66 17 L63 43 L83 24 L71 68 Z M27 57 Q50 51 73 57 M29 64 Q50 58 71 64',
  k:'M29 69 Q31 58 23 48 Q12 26 35 29 Q40 29 50 40 Q60 29 65 29 Q88 26 77 48 Q69 58 71 69 Z M50 40 V8 M40 18 H60 M29 57 Q50 49 71 57 M30 64 Q50 56 70 64'
};
function drawPiece(c,p,x,y,size){
  const type=p.toLowerCase();
  c.save(); c.translate(x,y); c.scale(size/100,size/100);
  c.fillStyle=p===type?'#202922':'#fffdf2'; c.strokeStyle=p===type?'#080e0a':'#263329';
  c.lineJoin=c.lineCap='round'; c.lineWidth=4;
  for(const path of [shapes[type],'M25 69 H75 L81 82 Q81 86 77 86 H23 Q19 86 19 82 Z M24 77 H76']){
    const shape=new Path2D(path); c.fill(shape);c.stroke(shape);
  }
  if(type==='q') for(const [u,v] of [[17,24],[34,17],[50,12],[66,17],[83,24]]){
    c.beginPath();c.arc(u,v,4.5,0,7);c.fill();c.stroke();
  }
  c.restore();
}
function drawBoard(c,list,left,top,sz,origin=-1,hints=[]){
  const cell=sz/8;
  c.save();c.translate(left,top);c.scale(cell/100,cell/100);
  for(let i=0;i<64;i++){
    const x=i%8*100,y=Math.floor(i/8)*100,dark=(i+Math.floor(i/8))%2;
    c.fillStyle=i===origin?'#dcf572':dark?'#729079':'#e0e7cc';c.fillRect(x,y,100.4,100.4);
    c.fillStyle=dark?'#edf4df':'#415e48';c.font='bold 19px system-ui';c.textBaseline='middle';
    if(i%8===0)c.fillText(coord(i)[1],x+4,y+13);
    if(i>=56)c.fillText(coord(i)[0],x+85,y+87);
    if(list[i])drawPiece(c,list[i],x,y,100);
    if(hints.includes(i)){
      c.fillStyle=c.strokeStyle='#19372088'; c.lineWidth=9;c.beginPath();
      c.arc(x+50,y+50,list[i]?43:13,0,7);
      if(list[i])c.stroke();else c.fill();
    }
  }
  c.restore();
}

// Validate user-provided positions before sending a normalized FEN to Stockfish.
function parse(fen){
  const clean=fen.trim().replace(/\s+/g,' '), tokens=clean.split(' ');
  const check=validateFen(clean);
  if(!check.ok)throw Error(check.error);
  if(!/^(-|K?Q?k?q?)$/.test(tokens[2]) || !/^\d{1,5}$/.test(tokens[4]) || !/^[1-9]\d{0,5}$/.test(tokens[5]) || /[09]/.test(tokens[0]))throw Error('Check castling rights and move counters.');
  const c=new Chess(clean), list=position(c);
  const at=s=>list[idx(s)];
  for(const [right,sq,rook,king] of [['K','h1','R','K'],['Q','a1','R','K'],['k','h8','r','k'],['q','a8','r','k']]){
    if(tokens[2].includes(right)&&(at(sq)!==rook||at('e'+sq[1])!==king))throw Error('Remove castling right '+right+' or restore the king and rook.');
  }
  for(const color of ['w','b']){
    const own=list.filter(p=>p&&(color==='w'?p===p.toUpperCase():p===p.toLowerCase())).map(p=>p.toLowerCase());
    const count=p=>own.filter(t=>t===p).length;
    const extra=['q','r','b','n'].reduce((n,p)=>n+Math.max(0,count(p)-(p==='q'?1:2)),0);
    if(own.length>16||count('p')+extra>8)throw Error('Too many pieces for '+side(color)+'.');
  }
  const ep=tokens[3];
  if(ep!=='-'){
    const w=c.turn()==='w';
    if(at(ep)||at(ep[0]+(w?'5':'4'))!==(w?'p':'P')||at(ep[0]+(w?'7':'2'))||Number(tokens[4])!==0) throw Error('En passant must follow a two-square pawn move.');
  }
  const other=c.turn()==='w'?'k':'K';
  if(c.isAttacked(coord(list.indexOf(other)),c.turn()))throw Error('The side that just moved cannot be in check. Check both kings and whose turn it is.');
  return c;
}
const draftFrom=c=>({list:position(c),turn:c.turn(),rights:c.fen().split(' ')[2].replace('-',''),ep:c.fen().split(' ')[3]});
function draftFen(){
  const ranks=[];
  for(let i=0;i<64;i+=8)ranks.push(draft.list.slice(i,i+8).map(p=>p||'.').join('').replace(/\.+/g,m=>m.length));
  return [ranks.join('/'),draft.turn,draft.rights||'-',draft.ep,0,1].join(' ');
}
function error(message=''){
  $('editorError').textContent=message;
  $('editorError').hidden=!message;
}
function redraw(){
  const list=setup?draft.list:position(game);
  const turn=setup?draft.turn:game.turn();
  const hints=selected===-1?[]:game.moves({square:coord(selected),verbose:true}).map(m=>idx(m.to));
  drawBoard($('manual').getContext('2d'),list,0,0,800,selected,hints);
  squares.forEach((button,i)=>button.setAttribute('aria-label',coord(i)+' '+pieceName(list[i])));
  $('editMessage').textContent=pending?'Choose a promotion piece.':setup?
    (brush?'Tap a square to place a '+pieceName(brush)+'.':'Tap a piece to remove it.'):
    side(turn)+' to move'+(game.inCheck()?' · Check':'')+' · '+(selected<0?'Tap a piece':coord(selected)+' selected');
  $('placePanel').hidden=!setup;
  $('choices').hidden=!pending;
  $('takeBack').disabled=setup||!game.history().length;
  $('analyze').disabled=!!pending;
  for(const [id,on] of Object.entries({playMode:!setup,setupMode:setup,whiteTurn:turn==='w',blackTurn:turn==='b',erase:!brush})){
    $(id).setAttribute('aria-pressed',String(on));
  }
  for(const b of $('tray').children)b.setAttribute('aria-pressed',String(brush===b.dataset.piece));
  for(const cb of $('rightsList').querySelectorAll('input'))cb.checked=draft.rights.includes(cb.value);
  $('ep').value=draft.ep;
  $('fen').value=setup?draftFen():game.fen();
  error();
}
function apply(m){
  game.move(m);pending=null;selected=-1;redraw();
}
function clickSquare(i){
  if(setup){
    draft.list[i]=brush;draft.ep='-';
    const affects={e1:'KQ',e8:'kq',a1:'Q',a8:'q',h1:'K',h8:'k'};
    draft.rights=[...draft.rights].filter(r=>!affects[coord(i)]?.includes(r)).join('');
  } else {
    pending=null;
    const piece=game.get(coord(i));
    if(selected===i)selected=-1;
    else if(piece?.color===game.turn())selected=i;
    else if(selected>=0){
      const matches=game.moves({square:coord(selected),verbose:true}).filter(m=>m.to===coord(i));
      if(matches.length===1){apply(matches[0]);return;}
      if(matches.length>1)pending=matches;
      else {redraw();error('Choose a highlighted destination.');return;}
    }
  }
  redraw();
}
function button(parent,label,handler){
  const b=document.createElement('button');b.textContent=label;b.onclick=handler;
  $(parent).appendChild(b);return b;
}
for(let i=0;i<64;i++)squares.push(button('squares','',()=>clickSquare(i)));
for(const p of 'KQRBNPkqrbnp'){
  const b=button('tray','',()=>{brush=p;redraw();});
  b.dataset.piece=p;b.setAttribute('aria-label',pieceName(p));
  const cv=document.createElement('canvas');cv.width=cv.height=100;
  drawPiece(cv.getContext('2d'),p,0,0,100); b.appendChild(cv);
}
for(const p of 'qrbn')button('choices',names[p],()=>apply(pending.find(m=>m.promotion===p)));
for(const right of 'KQkq'){
  const label=document.createElement('label'), cb=document.createElement('input');
  cb.type='checkbox'; cb.value=right;
  cb.onchange=()=>{
    draft.rights=Array.from($('rightsList').querySelectorAll('input:checked'),b=>b.value).join('');
    redraw();
  };
  label.append(cb,right);$('rightsList').appendChild(label);
}
$('ep').add(new Option('None','-'));
for(const rank of '36')for(const f of files)$('ep').add(new Option(f+rank,f+rank));
$('ep').onchange=()=>{draft.ep=$('ep').value;redraw();};
$('erase').onclick=()=>{brush='';redraw();};
$('empty').onclick=()=>{draft.list.fill('');draft.rights='';draft.ep='-';brush='K';redraw();};
for(const t of ['white','black'])$(t+'Turn').onclick=()=>{draft.turn=t[0];draft.ep='-';redraw();};
$('takeBack').onclick=()=>{game.undo();pending=null;selected=-1;redraw();};
function reset(chess){
  game=chess;selected=-1;pending=null;setup=false;draft=draftFrom(game);redraw();
}
function load(text){
  try{reset(parse(text));$('fenBox').open=false;editor.scrollTop=0;return true;}
  catch(e){error(e.message);return false;}
}
$('initial').onclick=()=>load(DEFAULT_POSITION);
$('puzzle').onclick=()=>load(puzzle);
$('loadFen').onclick=()=>load($('fen').value);
$('setupMode').onclick=()=>{
  if(setup)return;
  draft=draftFrom(game);setup=true;selected=-1;pending=null;brush='K';redraw();
};
$('playMode').onclick=()=>{if(setup)load(draftFen());};
let previous;
function copyGame(source){
  const h=source.history({verbose:true});
  const c=new Chess(h[0]?.before||source.fen());
  h.forEach(m=>c.move(m));return c;
}
function openEditor(){
  if(busy){stopEngine();status='Analysis stopped.';refresh();return;}
  previous=copyGame(game);
  reset(game);
  $('fenBox').open=false;$('rights').open=false;
  editor.showModal();editor.scrollTop=0;
}
function cancel(){
  if(previous)game=previous;
  previous=null;editor.close();refresh();
}
$('cancelPos').onclick=cancel;
editor.oncancel=e=>{e.preventDefault();cancel();};
$('position').onclick=openEditor;
$('analyze').onclick=()=>{
  if(pending)return;
  const manual=setup?draftFen():game.fen();
  if($('fenBox').open && $('fen').value.trim()!==manual){
    if(!load($('fen').value))return;
  } else if(setup&&!load(manual))return;
  previous=null;
  editor.close();
  window.scrollTo(0,0);
  run();
};

// A single transparent layer is repainted only when the view or analysis changes.
function repaint(){
  cancelAnimationFrame(frame);frame=requestAnimationFrame(paint);
}
function paint(){
  const bd=board.projection();
  const digital=document.body.classList.contains('digital');
  canvas.hidden=!active||(!digital&&!bd);
  if(canvas.hidden)return;
  const W=canvas.clientWidth,H=canvas.clientHeight;
  if(!W||!H)return;
  const d=Math.min(3,window.devicePixelRatio||1,1700/Math.max(W,H));
  canvas.width=Math.round(W*d);canvas.height=Math.round(H*d);
  ctx.setTransform(d,0,0,d,0,0);
  const video=$('video'), box=canvas.getBoundingClientRect();
  let unit,project;
  if(digital || bd?.flat){
    const size=Math.min(W,H)*(digital?1:512/576);
    unit=size/8;
    project=(x,y)=>[(W-size)/2+x*unit,(H-size)/2+y*unit];
    if(digital)drawBoard(ctx,position(previous||game),(W-size)/2,(H-size)/2,size);
  } else {
    const rect=video.getBoundingClientRect();
    const fit=Math.min(rect.width/video.videoWidth,rect.height/video.videoHeight);
    const w=fit*video.videoWidth,h=fit*video.videoHeight;
    project=(x,y)=>{
      const [u,v]=bd.project(x,y);
      return [rect.left-box.left+(rect.width-w)/2+u*w,rect.top-box.top+(rect.height-h)/2+v*h];
    };
    const [a,b]=project(4,4),[x,y]=project(5,4),[u,v]=project(4,5);
    unit=(Math.hypot(a-x,b-y)+Math.hypot(a-u,b-v))/2;
  }
  function center(s){
    const i=idx(s);return project(i%8+.5,Math.floor(i/8)+.5);
  }
  const badges=[];
  for(let rank=rows.length-1;rank>=0;rank--){
    if(focus>=0&&focus!==rank)continue;
    const move=rows[rank].move;
    const [x,y]=center(move.from),[u,v]=center(move.to);
    const len=Math.hypot(u-x,v-y);
    if(!len)continue;
    const scale=Math.max(3,Math.min(unit,len));
    const thick=scale*.18, head=scale*.38, gap=scale*.06;
    ctx.save();ctx.translate(x,y);ctx.rotate(Math.atan2(v-y,u-x));
    ctx.fillStyle=colors[rank];ctx.strokeStyle='#111d19';ctx.lineJoin='round';
    ctx.lineWidth=Math.max(.9,scale*.038);
    ctx.beginPath();ctx.moveTo(scale*.04,-thick/2);
    ctx.lineTo(len-gap-head,-thick/2);ctx.lineTo(len-gap-head,-head*.64);
    ctx.lineTo(len-gap,0);ctx.lineTo(len-gap-head,head*.64);
    ctx.lineTo(len-gap-head,thick/2);ctx.lineTo(scale*.04,thick/2);
    ctx.closePath();ctx.globalAlpha=.92;ctx.fill();ctx.stroke();ctx.restore();
    badges.push({rank,x:x+(u-x)*.46,y:y+(v-y)*.46});
  }
  for(const {rank,x,y} of badges){
    const r=Math.max(6,Math.min(13,unit*.21));
    ctx.fillStyle=colors[rank];ctx.strokeStyle='#182118';ctx.lineWidth=1.2;
    ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.fill();ctx.stroke();
    ctx.fillStyle='#101710';ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.font='bold '+r*1.42+'px system-ui';ctx.fillText(String(rank+1),x,y);
  }
}
new ResizeObserver(repaint).observe($('preview'));
window.addEventListener('resize',repaint);
window.addEventListener('boardview',()=>refresh());
$('video').addEventListener('resize',repaint);
function refresh(){
  const idle=document.body.dataset.mode==='idle';
  const digital=active&&idle;
  document.body.classList.toggle('digital',digital);
  $('engineHead').hidden=!active;
  $('position').disabled=false;
  $('position').querySelector('span').textContent=busy?'Stop analysis':active?'Edit position':'Analyze a position';
  $('analysisNote').hidden=!active;
  const needMapping=active&&!idle&&!board.projection();
  $('analysisNote').textContent=status+(needMapping?' Calibrate to place arrows on this board.':'');
  $('analysisNote').classList.toggle('warn',failed);
  $('turnLabel').textContent=side((previous||game).turn())+' to move';
  $('suggestions').replaceChildren();
  rows.forEach(({move,score},i)=>{
    const b=button('suggestions','',()=>{focus=focus===i?-1:i;refresh();});
    b.style.setProperty('--color',colors[i]);
    b.classList.toggle('dim',focus!==-1&&focus!==i);
    b.setAttribute('aria-pressed',String(focus===i));
    const n=document.createElement('b'), label=document.createElement('small'), value=document.createElement('span');
    n.textContent=i+1;label.textContent=move.from+' → '+move.to+(move.promotion?'='+move.promotion.toUpperCase():'');
    value.textContent=score;b.append(n,move.san,label,value);
  });
  repaint();
}
function stopEngine(){
  clearTimeout(watchdog);
  engine?.terminate();engine=null;busy=false;
}
$('dismiss').onclick=()=>{
  stopEngine();active=false;rows=[];focus=-1;status='';refresh();
};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&busy){stopEngine();status='Paused. Reopen Edit position to analyze again.';refresh();}
});
function scoreText(kind,number,turn){
  const n=Number(number)*(turn==='w'?1:-1);
  const sign=n===0?'':n>0?'+':'−';
  return sign+(kind==='mate'?'M'+Math.abs(n):(Math.abs(n)/100).toFixed(2));
}
function engineFailure(reason){
  stopEngine();failed=true;status=reason+' Check offline files and retry.';log(status,true);refresh();
}
function run(){
  stopEngine();active=true;failed=false;
  rows=[];focus=-1;$('depthLabel').textContent='';
  const turn=game.turn();
  const over=game.isCheckmate()?'Checkmate. '+side(turn==='w'?'b':'w')+' wins.':
    game.isStalemate()?'Stalemate. Draw.':game.isInsufficientMaterial()?'Draw by insufficient material.':
    game.isThreefoldRepetition()?'Draw by repetition can be claimed.':
    game.isDrawByFiftyMoves()?'Draw by the fifty-move rule can be claimed.':'';
  if(over){status=over;refresh();return;}
  const moves=new Map(game.moves({verbose:true}).map(m=>[m.lan,m]));
  const count=Math.min(3,moves.size);
  const batches=new Map();
  let depth=0, started=false;
  busy=true;status='Loading Stockfish 18 Lite…';refresh();
  let sf;
  try{sf=new Worker('./stockfish-18-lite-single.js');}
  catch(e){engineFailure('Cannot start engine. '+e.message);return;}
  engine=sf;
  watchdog=setTimeout(()=>engineFailure('Engine timed out.'),35000);
  sf.onerror=e=>{e.preventDefault(); if(engine===sf)engineFailure(e.message||'Stockfish failed to load.');};
  function handle(line){
    if(engine!==sf)return;
    if(line==='uciok'){
      sf.postMessage('setoption name Hash value 16');
      sf.postMessage('setoption name MultiPV value '+count);
      sf.postMessage('isready');
    } else if(line==='readyok'&&!started){
      started=true;
      const history=game.history({verbose:true});
      const command=history.length?'position fen '+history[0].before+' moves '+history.map(m=>m.lan).join(' '):'position fen '+game.fen();
      sf.postMessage(command);
      sf.postMessage('go movetime '+($('quality').value==='low'?900:2000));
      status='Searching · scores favor White when positive.';refresh();
    } else if(line.startsWith('info depth ')&&!/upperbound|lowerbound/.test(line)){
      const d=Number(line.match(/\bdepth (\d+)/)?.[1]);
      const i=Number(line.match(/\bmultipv (\d+)/)?.[1]||1);
      const score=line.match(/\bscore (cp|mate) (-?\d+)/);
      const move=moves.get(line.match(/\bpv (\S+)/)?.[1]);
      if(!d||!score||!move||i>count||d<=depth)return;
      if(!batches.has(d))batches.set(d,new Map());
      const batch=batches.get(d);
      batch.set(i,{move,score:scoreText(score[1],score[2],turn)});
      if(batch.size===count){
        const set=Array.from({length:count},(_,n)=>batch.get(n+1));
        if(new Set(set.map(r=>r.move.lan)).size!==count)return;
        depth=d;rows=set;
        $('depthLabel').textContent='Depth '+d;
        refresh();
      }
    } else if(line.startsWith('bestmove ')){
      if(!rows.length){engineFailure('No complete move evaluation received.');return;}
      stopEngine();
      status='White’s score · Tap a move to isolate its arrow.';
      log('Stockfish 18 Lite · '+rows.length+' line(s) at depth '+depth+'.');
      refresh();
    }
  }
  sf.onmessage=e=>String(e.data).split(/\r?\n/).forEach(s=>handle(s.trim()));
  sf.postMessage('uci');
}
reset(game);refresh();log('Manual analysis ready · chess.js 1.4.0.');
