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
function ready(cv) {
  self.onmessage = ({data}) => {
    try {
      if (data.type === 'setup') return setup(cv, data);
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
