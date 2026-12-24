'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const video = $('video');
  const source = $('source');
  const quality = $('quality');
  const VERSION = '5.0.0';
  const installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const web = location.protocol === 'https:' || (location.protocol === 'http:' && window.isSecureContext);
  const journal = [];

  function log(message, error = false) {
    const stamp = new Date().toTimeString().slice(0, 8);
    journal.unshift(stamp + (error ? '  ERROR  ' : '  ') + message);
    if (journal.length > 70) journal.pop();
    $('log').textContent = journal.join('\n');
    if (error && !$('diagnostics').open) $('logCaption').textContent = 'Check log';
  }

  function notice(id, message = '') {
    $(id).textContent = message;
    $(id).hidden = !message;
    if (message) log(message, true);
  }

  function describe(error) {
    return [error?.name, error?.message || String(error)].filter(Boolean).join(' · ');
  }

  window.addEventListener('error', event => {
    if (event.message) notice('cameraError', 'App error at line ' + event.lineno + ' · ' + event.message);
  });
  window.addEventListener('unhandledrejection', event => {
    notice('cameraError', 'Unexpected error · ' + describe(event.reason));
  });

  $('diagnostics').addEventListener('toggle', () => {
    if ($('diagnostics').open) $('logCaption').textContent = '';
  });
  $('copy').addEventListener('click', async () => {
    const text = journal.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      $('copyLabel').textContent = 'Copied';
      $('fallback').hidden = true;
    } catch {
      $('copyLabel').textContent = 'Select and copy below';
      const box = $('fallback');
      box.hidden = false;
      box.value = text;
      box.focus();
      box.select();
    }
    setTimeout(() => { $('copyLabel').textContent = 'Copy log'; }, 3200);
  });

  function showGuide() {
    const dialog = $('guide');
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    dialog.scrollTop = 0;
  }
  $('guide').querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    const dialog = $('guide');
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  });
  $('offline').addEventListener('click', showGuide);
  $('help').addEventListener('click', showGuide);

  // The browser can keep a permission prompt open indefinitely. A sequence
  // number lets Cancel, switching lenses and leaving the page win that race.
  let sequence = 0;
  let mode = 'idle';
  let current = null;
  let wake = null;
  let meterId;
  let startTimer;
  let pausedTimer;
  let secondsWaiting;
  let fps = '';
  const profiles = {
    low: [854, 480, 15],
    balanced: [1280, 720, 24],
    high: [1920, 1080, 30]
  };

  if (typeof createBoardCamera !== 'function') {
    $('boot').textContent = 'Missing board.js. Check that all Phase 5 files are uploaded together, then refresh.';
    return;
  }
  const board = createBoardCamera(video, log);
  window.knightline = { board, log };
  window.addEventListener('load', () => {
    if (!$('position') || !$('position').disabled) return;
    const msg = 'Analysis failed to load. Check scan.js, tracking.js, analysis.js and chess.js on GitHub, then reload.';
    $('position').querySelector('span').textContent = 'Analysis unavailable';
    $('analysisNote').hidden = false;
    $('analysisNote').textContent = msg;
    log(msg, true);
  });
  function drawMode(next, hint = 'Keep all four corners in view.') {
    mode = next;
    document.body.dataset.mode = mode;
    const active = mode === 'live';
    const pending = mode === 'starting';
    $('idle').hidden = active;
    $('telemetry').hidden = !active;
    $('state').textContent = pending ? 'Opening' : 'Standby';
    $('action').textContent = active ? 'Stop camera' : pending ? 'Cancel' : 'Start camera';
    $('startIcon').setAttribute('href', mode === 'idle' ? '#i-camera' : pending ? '#i-close' : '#i-stop');
    $('hint').textContent = hint;
    quality.disabled = pending;
    source.disabled = pending;
    window.dispatchEvent(new Event("boardview"));
    if (active) board.start(current.getVideoTracks()[0], source.value, quality.value);

  }

  function expand(on) {
    document.body.classList.toggle('expanded', on);
    $('expand').setAttribute('aria-pressed', String(on));
    $('expand').setAttribute('aria-label', on ? 'Exit expanded view' : 'Expand view');
    $('viewIcon').setAttribute('href', on ? '#i-small' : '#i-zoom');
    document.querySelector('header').inert = on;
    document.querySelector('.controls').inert = on;
  }
  $('expand').addEventListener('click', () => expand(!document.body.classList.contains('expanded')));
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.body.classList.contains('calibrating')) expand(false);
  });

  function stopTracks(stream) {
    stream?.getTracks().forEach(track => track.stop());
  }

  function release(hint) {
    sequence++;
    clearInterval(meterId);
    clearTimeout(startTimer);
    clearTimeout(pausedTimer);
    clearTimeout(secondsWaiting);
    const old = current;
    current = null;
    board.stop();
    video.pause();
    video.srcObject = null;
    stopTracks(old);
    if (wake && !wake.released) wake.release().catch(() => {});
    wake = null;
    expand(false);
    fps = '';
    drawMode('idle', hint);
  }

  async function keepAwake(attempt) {
    if (!navigator.wakeLock?.request) {
      log('Screen wake lock unavailable. The phone may auto-lock.');
      return;
    }
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (sequence !== attempt) { await lock.release(); return; }
      wake = lock;
      log('Keeping screen awake while the camera is live.');
      lock.addEventListener('release', () => {
        if (sequence === attempt) log('Screen wake lock released by phone.');
      });
    } catch (error) { log('Screen may auto-lock · ' + error.name); }
  }

  function cameraMessage(error) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Camera blocked. Open the HTTPS site in Safari or Chrome, allow camera access in website and phone settings, then try again.';
      case 'NotReadableError':
      case 'AbortError':
      case 'TrackStartError':
        return 'Camera busy or interrupted. Close other camera apps and tap Start camera again.';
      case 'NotFoundError':
      case 'OverconstrainedError':
        return source.value === 'rear' ?
          'Rear camera unavailable. Choose another lens under Camera, or choose System default and check which side it uses.' :
          'This camera or setting is unavailable. Try Rear camera and 480p, then restart.';
      default:
        return 'Camera could not start. Check permissions and retry in Safari or Chrome. ' + describe(error);
    }
  }

  function failCamera(attempt, message) {
    if (sequence !== attempt) return;
    release('Check the camera message.');
    notice('cameraError', message);
  }

  function updateValues() {
    $('sourceValue').textContent = source.selectedOptions[0]?.textContent || 'Rear camera';
    $('qualityValue').textContent = quality.selectedOptions[0].textContent;
  }

  async function listLenses(attempt) {
    if (!navigator.mediaDevices.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (sequence !== attempt) return;
      const selected = source.value;
      const lenses = devices.filter(d => d.kind === 'videoinput' && d.deviceId);
      const selectedLabel = source.selectedOptions[0]?.textContent;
      while (source.options.length > 2) source.remove(2);
      lenses.forEach((d, index) => source.add(new Option(d.label || 'Camera ' + (index + 1), d.deviceId)));
      if (!Array.from(source.options).some(o => o.value === selected)) {
        source.add(new Option(selectedLabel || 'Selected camera', selected));
      }
      source.value = selected;
      updateValues();
      log(lenses.length + ' selectable camera(s) reported.');
    } catch (error) { log('Lens list unavailable · ' + error.name); }
  }

  function dimensions() {
    return video.videoWidth + ' × ' + video.videoHeight;
  }
  function updateMetrics() {
    $('metrics').textContent = dimensions() + (fps ? ' · ' + fps : '');
  }
  function setPaused(paused) {
    $('feedStatus').textContent = paused ? 'Paused' : 'Live';
    $('feedStatus').parentElement.classList.toggle('paused', paused);
  }

  // Poll playback counters at low frequency. There is no canvas readback,
  // pixel processing, camera recording or per-frame application loop.
  function startMeter(attempt, track) {
    const count = () => video.getVideoPlaybackQuality?.().totalVideoFrames;
    let last = count();
    let then = performance.now();
    let firstReport = true;
    let stalled = 0;
    setPaused(false);
    updateMetrics();
    meterId = setInterval(() => {
      if (attempt !== sequence) return;
      const now = performance.now();
      const next = count();
      const reported = track.getSettings?.().frameRate;
      if (next > 0 && next >= last && now > then) {
        const rate = Math.round((next - last) * 1000 / (now - then));
        fps = rate + ' fps';
        stalled = next === last ? stalled + 1 : 0;
      } else {
        fps = reported ? '~' + Math.round(reported) + ' fps' : '';
        stalled = 0;
      }
      if (track.muted || video.paused || stalled) {
        setPaused(true);
        if (stalled >= 4 || video.paused) {
          failCamera(attempt, 'The picture stopped. Close other camera apps and restart the camera.');
          return;
        }
      } else setPaused(false);
      last = next;
      then = now;
      updateMetrics();
      if (firstReport) {
        log('Preview ' + $('metrics').textContent);
        firstReport = false;
      }
    }, 2000);
  }

  video.addEventListener('resize', () => {
    if (mode === 'live' && video.videoWidth) {
      updateMetrics();
      log('Frame size changed to ' + dimensions());
    }
  });
  video.addEventListener('error', () => {
    if (current && video.error) failCamera(sequence, 'Preview error ' + video.error.code + '. Try 480p and restart.');
  });

  async function startCamera() {
    release();
    const attempt = sequence;
    notice('cameraError');
    if (!web || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      failCamera(attempt, 'Open the published HTTPS link in Safari or Chrome. Files and in-app previews cannot run this camera app.');
      return;
    }
    const supported = navigator.mediaDevices.getSupportedConstraints?.();
    if (source.value === 'rear' && supported && !supported.facingMode) {
      failCamera(attempt, 'This browser cannot select a rear lens. Choose System default, allow access, then select the back lens under Camera.');
      return;
    }
    const [width, height, rate] = profiles[quality.value];
    const target = {width:{ideal:width}, height:{ideal:height}, frameRate:{ideal:rate, max:30}};
    // Ask for the rear camera strictly. Never retry with the selfie camera
    // without the user choosing a different source.
    const lens = source.value === 'rear' ? {facingMode:{exact:'environment'}} :
                 source.value === 'default' ? {} : {deviceId:{exact:source.value}};
    const kind = source.value === 'rear' ? 'rear' : source.value === 'default' ? 'system default' : 'selected lens';
    drawMode('starting', 'Allow camera access if prompted.');
    log('Opening ' + kind + ' · target ' + width + ' × ' + height + ' · ' + rate + ' fps.');
    secondsWaiting = setTimeout(() => {
      if (attempt === sequence) $('hint').textContent = 'Check the permission prompt or tap Cancel.';
    }, 10000);
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({audio:false, video:{...target, ...lens}});
      } catch (error) {
        if (attempt !== sequence) return;
        if (error.name !== 'OverconstrainedError' || ['deviceId','facingMode'].includes(error.constraint)) throw error;
        log('Retrying the same lens with flexible frame rate.');
        delete target.frameRate.max;
        stream = await navigator.mediaDevices.getUserMedia({audio:false, video:{...target, ...lens}});
      }
      if (attempt === sequence) clearTimeout(secondsWaiting);
      if (attempt !== sequence || document.hidden) {
        stopTracks(stream);
        if (attempt === sequence) release('Tap Start camera to resume.');
        return;
      }
      current = stream;
      const [track] = stream.getVideoTracks();
      if (!track || track.readyState !== 'live') throw new DOMException('No active video track.', 'NotReadableError');
      const facing = track.getSettings?.().facingMode;
      if (source.value === 'rear' && facing && facing !== 'environment') {
        failCamera(attempt, 'The browser chose a different camera. Select the rear lens under Camera and try again.');
        return;
      }
      log('Facing ' + (facing || 'unreported, verify the view') + '. No audio requested.');
      track.addEventListener('ended', () => failCamera(attempt, 'Camera disconnected. Check access, then tap Start camera.'));
      track.addEventListener('mute', () => {
        if (attempt !== sequence) return;
        setPaused(true);
        log('Camera interrupted.');
        clearTimeout(pausedTimer);
        pausedTimer = setTimeout(() => failCamera(attempt, 'Camera still paused. Close other camera apps and restart.'), 8500);
      });
      track.addEventListener('unmute', () => {
        if (attempt !== sequence) return;
        clearTimeout(pausedTimer);
        setPaused(false);
      });
      $('hint').textContent = 'Waiting for the first frame…';
      startTimer = setTimeout(() => failCamera(attempt, 'No video after 12 seconds. Close other camera apps and try 480p.'), 12000);
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      if (sequence !== attempt) return;
      clearTimeout(startTimer);
      if (!video.videoWidth || !video.videoHeight) {
        failCamera(attempt, 'Empty preview. Tap Start camera again or choose a different lens.');
        return;
      }
      drawMode('live');
      log('Live · ' + dimensions());
      startMeter(attempt, track);
      listLenses(attempt);
      keepAwake(attempt);
    } catch (error) {
      if (attempt !== sequence) return;
      log('Camera API · ' + error.name + (error.constraint ? ' · ' + error.constraint : ''), true);
      failCamera(attempt, cameraMessage(error));
    }
  }

  $('start').addEventListener('click', () => {
    if (mode === 'idle') startCamera();
    else {
      log(mode === 'starting' ? 'Start cancelled.' : 'Camera stopped.');
      release();
    }
  });
  [source, quality].forEach(control => control.addEventListener('change', () => {
    updateValues();
    if (current || mode === 'starting') startCamera();
    else { notice('cameraError'); drawMode('idle'); }
  }));
  function leave() {
    if (mode === 'idle') return;
    log('App hidden. Released camera.');
    release('Tap Start camera to resume.');
  }
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leave();
  });

  // Only mark the app ready after the controlling worker confirms every file.
  let checking = false;
  let lastFailure = '';
  function cacheStatus(state, label, detail) {
    $('offline').dataset.state = state;
    $('cacheText').textContent = label;
    $('readiness').textContent = detail;
  }

  function deadline(promise, ms, message) {
    let timeout;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), ms);
      })
    ]).finally(() => clearTimeout(timeout));
  }

  const workerURL = new URL('./sw.js', location.href).href;
  async function control() {
    const sw = navigator.serviceWorker;
    if (sw.controller?.scriptURL === workerURL) return sw.controller;
    const registration = await sw.register('./sw.js', {scope:'./', updateViaCache:'none'});
    const ready = () => sw.controller?.scriptURL === workerURL;
    if (ready()) return sw.controller;
    return new Promise((resolve, reject) => {
      const candidate = registration.installing || registration.waiting || registration.active;
      const timeout = setTimeout(() => finish(new Error('Offline startup timed out.')), 180000);
      function finish(error) {
        clearTimeout(timeout);
        sw.removeEventListener('controllerchange', check);
        candidate?.removeEventListener('statechange', check);
        if (error) reject(error);
        else resolve(sw.controller);
      }
      function check() {
        if (ready()) finish();
        else if (candidate?.state === 'redundant') finish(new Error('Offline installation failed.'));
      }
      sw.addEventListener('controllerchange', check);
      candidate?.addEventListener('statechange', check);
      check();
    });
  }

  async function verifyFiles() {
    if (checking) return;
    checking = true;
    lastFailure = '';
    $('retry').disabled = true;
    notice('cacheError');
    cacheStatus('busy', 'Checking offline', 'Checking the offline files on this device…');
    try {
      if (!web || !window.isSecureContext || !navigator.serviceWorker) {
        throw new Error('Open the GitHub Pages HTTPS site in a browser with service workers enabled.');
      }
      const worker = await deadline(control(), 185000, 'Service worker registration timed out.');
      const channel = new MessageChannel();
      let result;
      try {
        result = await deadline(new Promise(resolve => {
          channel.port1.onmessage = event => resolve(event.data);
          worker.postMessage({type:'verify'}, [channel.port2]);
        }), 180000, 'Offline verification timed out.');
      } finally { channel.port1.close(); }
      if (!result?.ok) throw new Error(result?.text || 'Missing offline files.');
      if (result.version !== VERSION) throw new Error('New version available. Reopen the app to finish updating.');
      const detail = 'Offline ready · ' + result.count + ' app files verified on this device.';
      cacheStatus('ready', 'Offline ready', detail);
      log(detail + (result.restored ? ' Restored ' + result.restored + '.' : ''));
    } catch (error) {
      const detail = lastFailure || error.message;
      cacheStatus('error', 'Offline unavailable', detail);
      notice('cacheError', 'Offline unavailable. ' + detail + ' Reconnect, check the uploaded files and use Diagnostics → Check offline files.');
    } finally {
      checking = false;
      $('retry').disabled = false;
    }
  }

  $('retry').addEventListener('click', verifyFiles);
  if (web && navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.source?.scriptURL !== workerURL || event.data?.type !== 'cache-error') return;
      lastFailure = event.data.text;
      log('Cache error · ' + lastFailure, true);
      if (!checking) notice('cacheError', 'Offline setup failed. ' + lastFailure + ' Check the files on GitHub Pages.');
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!checking) verifyFiles();
    });
  }
  window.addEventListener('online', () => {
    log('Network connected.');
    if ($('offline').dataset.state !== 'ready') verifyFiles();
  });
  window.addEventListener('offline', () => {
    log('Network disconnected.');
    verifyFiles();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) verifyFiles(); });

  updateValues();
  drawMode('idle');
  log('Knightline ' + VERSION + ' · ' + (installed ? 'standalone' : 'browser') + ' · ' +
    (web && window.isSecureContext ? 'secure' : 'requires HTTPS') + ' · ' +
    (navigator.onLine ? 'network reported online' : 'offline'));
  $('start').disabled = false;
  $('boot').hidden = true;
  if (!web || !navigator.mediaDevices?.getUserMedia) {
    notice('cameraError', 'Camera API unavailable. Open the published HTTPS address in Safari or Chrome.');
  }
  verifyFiles();
})();
