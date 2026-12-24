'use strict';
// The pinned OpenCV.js bundle includes WASM, so no CDN or second fetch is needed.
let src, dest, transform, id;
function clear() {
  for (const m of [src, dest, transform]) m?.delete();
  src = dest = transform = null;
}
function fail(e) {
  const text = typeof e === 'number' && self.cv?.exceptionFromPtr ?
    self.cv.exceptionFromPtr(e).msg : String(e?.message || e);
  postMessage({type:'error', text, id});
}
function setup(cv, data) {
  clear();
  id = data.id;
  let a, b, inverse;
  try {
    a = cv.matFromArray(4, 1, cv.CV_32FC2, data.corners);
    // Coordinates are the outside of the playing area, half a pixel from its edge centers.
    b = cv.matFromArray(4, 1, cv.CV_32FC2, [-.5,511.5, 511.5,511.5, 511.5,-.5, -.5,-.5]);
    transform = cv.getPerspectiveTransform(a,b);
    inverse = cv.getPerspectiveTransform(b,a);
    src = new cv.Mat(data.height, data.width, cv.CV_8UC4);
    dest = new cv.Mat(512,512,cv.CV_8UC4);
    postMessage({type:'mapped', id, inverse:Array.from(inverse.data64F)});
  } finally { a?.delete(); b?.delete(); inverse?.delete(); }
}
// Make a separate padded warp in camera order for chesscog-style crops.
// A fresh full frame preserves the context clipped out of the tracking warp.
function scan(cv,data) {
  const {width,height,rotation,corners,token}=data;
  const mats=[];
  function hold(mat){mats.push(mat);return mat;}
  try {
    const snap=hold(new cv.Mat(height,width,cv.CV_8UC4));
    snap.data.set(new Uint8Array(data.buffer));
    const from=hold(cv.matFromArray(4,1,cv.CV_32FC2,corners));
    const to=hold(cv.matFromArray(4,1,cv.CV_32FC2,[200,200,600,200,600,600,200,600]));
    const matrix=hold(cv.getPerspectiveTransform(from,to));
    const padded=hold(new cv.Mat());
    cv.warpPerspective(snap,padded,matrix,new cv.Size(800,800),cv.INTER_LINEAR,cv.BORDER_CONSTANT);
    const pixels=new Uint8ClampedArray(padded.data);
    // The review photo and classifiers must see the exact same frame.
    const grid=[-.5,-.5,511.5,-.5,511.5,511.5,-.5,511.5];
    const order=grid.slice(rotation*2).concat(grid.slice(0,rotation*2));
    const canonical=hold(cv.matFromArray(4,1,cv.CV_32FC2,order));
    const rect=hold(cv.getPerspectiveTransform(from,canonical));
    const preview=hold(new cv.Mat());
    cv.warpPerspective(snap,preview,rect,new cv.Size(512,512),cv.INTER_LINEAR,cv.BORDER_REPLICATE);
    const photo=new Uint8ClampedArray(preview.data);
    postMessage({type:'snapshot',id,token,rotation,pixels,photo},[pixels.buffer,photo.buffer]);
  } catch(e){postMessage({type:'snapshot',id,token,error:'Capture failed. '+String(e)});}
  finally {for(const m of mats)m.delete();}
}
function ready(cv) {
  self.onmessage = ({data}) => {
    try {
      if (data.type === 'setup') return setup(cv, data);
      if(data.type==='scan' && data.id===id)return scan(cv,data);
      if (data.type !== 'frame' || data.id !== id) return;
      src.data.set(new Uint8Array(data.buffer));
      cv.warpPerspective(src,dest,transform,new cv.Size(512,512),cv.INTER_LINEAR,cv.BORDER_REPLICATE);
      const pixels = new Uint8ClampedArray(dest.data);
      postMessage({type:'frame', id, pixels},[pixels.buffer]);
    } catch(e) {fail(e);}
  };
  postMessage({type:'ready'});
}
try {
  importScripts('./opencv.js');
  if (self.cv.Mat) ready(self.cv);
  else self.cv.then(ready);
} catch(e) {fail(e);}
