// Local, fixed-camera tracking. Input is the 512 px OpenCV warp before
// any grid, annotations or arrows. No chess-piece classifier is required.
const square = s => (8-Number(s[1]))*8+s.charCodeAt(0)-97;
const N=128, cells=N*N;

// Average four well-spaced pixels from each 4 x 4 block. Output is ~48 KiB.
export function sampleBoard(rgba) {
  const rgb=new Uint8Array(cells*3);
  for(let y=0,k=0;y<N;y++) for(let x=0;x<N;x++){
    const a=(y*4+1)*2048+x*16+4;
    for(let c=a;c<a+3;c++)rgb[k++]=(rgba[c]+rgba[c+8]+rgba[c+4096]+rgba[c+4104]+2)>>2;
  }
  return rgb;
}
function median(a) { a.sort((x,y)=>x-y);return a[a.length>>1]; }
const base=i=>((i>>3)*16*N+(i&7)*16)*3;
const change=(a,b,j,r,g,t)=>Math.max(Math.abs(b[j]-a[j]-r),
  Math.abs(b[j+1]-a[j+1]-g), Math.abs(b[j+2]-a[j+2]-t));

// Estimate exposure drift with sparsely sampled channel medians. A hand
// covering much of the image should never count as a change in lighting.
function offset(a,b){
  const d=[[],[],[]];
  for(let i=0;i<cells;i+=31)for(let c=0;c<3;c++)d[c].push(b[i*3+c]-a[i*3+c]);
  return d.map(median);
}
export function moving(a,b){
  const [r,g,t]=offset(a,b);
  if(Math.max(Math.abs(r),Math.abs(g),Math.abs(t))>10)return true;
  for(let i=0;i<64;i++){
    let count=0;
    for(let y=1;y<16;y+=2)for(let j=base(i)+y*N*3+3,x=1;x<16;x+=2,j+=6)
      if(change(a,b,j,r,g,t)>19 && ++count>=6)return true;
  }
  return false;
}
function evidence(a,b) {
  const [r,g,t]=offset(a,b);
  if(Math.max(Math.abs(r),Math.abs(g),Math.abs(t))>32)return {type:'light'};
  const mask=new Uint8Array(cells);
  const hits=[], weak=[];
  for(let i=0;i<64;i++){
    let count=0,core=0,energy=0;
    for(let y=0;y<16;y++)for(let x=0,j=base(i)+y*N*3;x<16;x++,j+=3){
      const diff=change(a,b,j,r,g,t);
      if(diff>=27)mask[j/3]=1;
      if(diff<17 || x<2 || x>13 || y<2 || y>13)continue;
      count++;
      energy+=Math.min(70,diff);
      if(x>=4&&x<=11&&y>=4&&y<=11)core++;
    }
    if(count>=13 && core>=7 && energy>=355)hits.push(i);
    else if(count>=10 && core>=4)weak.push(i);
    if(hits.length>4 || hits.length+weak.length>6)return {type:'covered'};
  }
  if(!hits.length)return {type:weak.length?'uncertain':'still'};
  // A solid changed region crossing multiple cells is usually a hand,
  // sleeve or strong shadow. Use a bounded 4-connected flood fill.
  const queue=new Uint16Array(cells);
  for(let i=0;i<cells;i++){
    if(!mask[i])continue;
    let n=1,minX=N,minY=N,maxX=0,maxY=0;
    mask[i]=0;queue[0]=i;
    function push(k){if(mask[k]){mask[k]=0;queue[n++]=k;}}
    for(let j=0;j<n;j++){
      const k=queue[j],x=k%N,y=k>>7;
      minX=Math.min(x,minX);maxX=Math.max(x,maxX);
      minY=Math.min(y,minY);maxY=Math.max(y,maxY);
      if(n>300 || (n>60&&Math.max(maxX-minX,maxY-minY)>22))return {type:'covered'};
      if(x)push(k-1);if(x<N-1)push(k+1);
      if(y)push(k-N);if(y<N-1)push(k+N);
    }
  }
  return {type:weak.length?'uncertain':'changed', hits};
}

// Compare square interiors to their own perimeter. A vacated source
// should resemble its background even when the hand is motionless.
function contrast(img,i){
  const ring=[[],[],[]];
  for(let x=2;x<14;x+=2){
    for(const [u,v] of [[x,1],[x,14],[1,x],[14,x]]){
      const j=base(i)+(v*N+u)*3;
      for(let c=0;c<3;c++)ring[c].push(img[j+c]);
    }
  }
  const [r,g,b]=ring.map(median);
  let energy=0;
  for(let y=3;y<13;y++)for(let x=3;x<13;x++){
    const j=base(i)+(y*N+x)*3;
    const diff=Math.max(Math.abs(img[j]-r),Math.abs(img[j+1]-g),Math.abs(img[j+2]-b));
    energy+=Math.min(85,Math.max(0,diff-9));
  }
  return energy/100;
}
// At startup we have no clean comparison frame yet. Check the pattern of
// expected empty cells and look for connected areas where several board
// boundaries disappear. This is a sanity check, not piece identification.
function referenceProblem(frame,occupied){
  let seen=0,pieces=0,unexpected=0;
  const means=[];
  for(let i=0;i<64;i++){
    const signal=contrast(frame,i);
    if(occupied[i]){pieces++;if(signal>=3)seen++;}
    else if(signal>21)unexpected++;
    const channels=[[],[],[]];
    for(const u of [2,13])for(const v of [2,13])
      for(let c=0;c<3;c++)channels[c].push(frame[base(i)+(v*N+u)*3+c]);
    means.push(channels.map(median));
  }
  let lost=0,shared=0;
  for(let i=0;i<64;i++){
    for(const j of [i+1,i+8]){
      if(j>63||(j===i+1&&j%8===0))continue;
      if(means[i].every((a,c)=>Math.abs(a-means[j][c])<14)){
        lost++;if(!occupied[i]||!occupied[j])shared++;
      }
    }
  }
  if(lost>34 || seen<Math.floor(pieces/3))return 'alignment';
  if(shared>=4 || unexpected>=4)return 'obstruction';
  return '';
}
function descriptor(move){
  const from=square(move.from), to=square(move.to);
  const leave=[from],arrive=[to];
  if(move.flags.includes('e'))leave.push((from&56)+(to&7));
  if(move.flags.includes('k')){leave.push((from&56)+7);arrive.push((from&56)+5);}
  if(move.flags.includes('q')){leave.push(from&56);arrive.push((from&56)+3);}
  return {move,leave,arrive,all:leave.concat(arrive)};
}
function match(a,b,legal){
  const diff=evidence(a,b);
  if(diff.type!=='changed')return diff;
  const fits=legal.filter(d=>d.all.length===diff.hits.length && d.all.every(i=>diff.hits.includes(i)));
  if(!fits.length)return {type:'uncertain',hits:diff.hits};
  const d=fits[0];
  // Refuse two different moves explaining the same changes. Promotions
  // are the one expected case of multiple legal moves on the same pair.
  if(fits.some(f=>f.move.from!==d.move.from||f.move.to!==d.move.to))return {type:'uncertain'};
  for(const i of d.leave){
    const was=contrast(a,i), now=contrast(b,i);
    if(now>Math.max(12,was*.58) || was<3)return {type:'uncertain',hits:diff.hits};
  }
  for(const i of d.arrive){
    if(contrast(b,i)<3)return {type:'uncertain',hits:diff.hits};
  }
  const castleRisk=d.move.piece==='r' && legal.some(c=>c.all.length===4&&c.leave.includes(d.leave[0])&&c.arrive.includes(d.arrive[0]));
  return {type:'candidate',choices:fits.map(f=>f.move),delay:castleRisk?2300:780};
}

export class MoveTracker {
  constructor(game){
    this.game=game;
    this.legal=game.moves({verbose:true}).map(descriptor);
    this.reference=null;
    this.last=null;
    this.proposal=null;
    this.reset();
  }
  reset(){
    this.anchor=null;this.count=0;this.proposal=null;
  }
  accept(move,frame){
    const accepted=this.game.move({from:move.from,to:move.to,promotion:move.promotion});
    this.legal=this.game.moves({verbose:true}).map(descriptor);
    this.reference=frame;
    this.reset();
    return {type:'move',move:accepted};
  }
  promote(type){
    const move=this.proposal?.choices.find(m=>m.promotion===type);
    if(!move)return null;
    return this.accept(move,this.last);
  }
  feed(rgba,now){
    const frame=sampleBoard(rgba);
    const old=this.last;this.last=frame;
    if(!old||now-this.time>750||moving(old,frame)||this.anchor&&moving(this.anchor,frame)){
      this.time=now;this.reset();
      return {type:this.reference?'moving':'starting'};
    }
    this.time=now;
    if(!this.anchor){this.anchor=frame;this.since=now;}
    this.count++;
    if(!this.reference){
      if(now-this.since<1150||this.count<5)return {type:'starting'};
      const issue=referenceProblem(frame,this.game.board().flat());
      if(issue){this.reset();return {type:issue};}
      this.reference=frame;this.reset();return {type:'ready'};
    }
    const result=match(this.reference,frame,this.legal);
    if(result.type!=='candidate'){
      this.proposal=null;
      return result;
    }
    const id=result.choices[0].lan;
    if(this.proposal?.id!==id)this.proposal={id,choices:result.choices,start:now,samples:0};
    this.proposal.samples++;
    if(now-this.proposal.start<result.delay||this.proposal.samples<4)return {type:'settling'};
    if(result.choices.length>1)return {type:'promotion',move:result.choices[0]};
    return this.accept(result.choices[0],frame);
  }
}
