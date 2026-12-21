'use strict';
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var camEl = $('cam'), cv = $('game'), ctx = cv.getContext('2d');

  var FOV = 76 * Math.PI / 180, camInfo = 'none';
  var W = 1, H = 1, DPR = 1, focal = 600, EYE = 1.5;

  function resize() {
    W = Math.max(1, window.innerWidth);
    H = Math.max(1, window.innerHeight);
    DPR = Math.min(window.devicePixelRatio || 1, 1.75);
    cv.width = Math.round(W * DPR);
    cv.height = Math.round(H * DPR);
    cv.style.width = W + 'px';
    cv.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    focal = (H / 2) / Math.tan(FOV / 2);
    if (cameraOn) updateCameraFov();
  }
  function updateCameraFov() {
    var vw = camEl.videoWidth || 0, vh = camEl.videoHeight || 0;
    var f = 76 * Math.PI / 180;
    if (vw > 0 && vh > 0) {
      var videoAspect = vw / vh, screenAspect = W / H;
      var diag = 65 * Math.PI / 180;
      var vDiag = Math.sqrt(vw * vw + vh * vh);
      var nativeV = 2 * Math.atan(Math.tan(diag / 2) * (vh / vDiag));
      f = (videoAspect > screenAspect) ? nativeV
        : 2 * Math.atan(Math.tan(nativeV / 2) * (screenAspect / videoAspect));
      f = clamp(f, 52 * Math.PI / 180, 85 * Math.PI / 180);
    }
    var q = 0;
    try { var m = /[?&]fov=([0-9.]+)/.exec(location.search); if (m) q = parseFloat(m[1]); } catch (e) {}
    if (q >= 20 && q <= 120) f = q * Math.PI / 180;
    FOV = f;
    focal = (H / 2) / Math.tan(FOV / 2);
    camInfo = (vw ? vw + 'x' + vh : 'nocam') + ' fov ' + (FOV * 180 / Math.PI).toFixed(0);
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', function () { setTimeout(resize, 250); });

  // ---------- state ----------
  var mode = 'menu';            // menu | lobby | play | result
  var cameraOn = false;
  var hasOrient = false, lastOrientAt = 0, orientReady = false;
  var yaw = 0, pitch = 0, yawTarget = 0, pitchTarget = 0;
  var score = 0, kills = 0, shots = 0, hitShots = 0, health = 100, timeLeft = 90, elapsed = 0;
  var drones = [], bolts = [], parts = [], tracers = [];
  var spawnTimer = 0, lastShot = 0, recoil = 0, muzzleT = 0, hitFlash = 0, dmgFlash = 0, lock = null;
  var bestScore = 0;
  try { bestScore = parseInt(localStorage.getItem('lw_best') || '0', 10) || 0; } catch (e) { bestScore = 0; }
  var toastTimer = 0, droneSeq = 1;
  var roundStartAt = 0, oriEventsAtStart = 0, warnShown = false, oriAttached = false;
  var wave = 1, waveState = 'fight', breakTimer = 0, waveTotal = 0, waveSpawned = 0, waveTime = 0, survived = 0;

  var net = {
    role: 'solo', code: '', peer: null, conns: [], conn: null,
    players: [], myId: 0, started: false, lastState: 0, joinTimer: 0, pending: false
  };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function norm(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
  function r1(v) { return Math.round(v * 100) / 100; }

  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('on');
    toastTimer = (ms || 4200) / 1000;
  }

  // ---------- audio ----------
  var actx = null;
  function initAudio() {
    try {
      if (!actx) { var AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC(); }
      if (actx && actx.state === 'suspended') actx.resume();
      if (actx) loadSfx();
    } catch (e) { actx = null; }
  }
  function tone(type, f0, f1, dur, vol) {
    if (!actx) return;
    try {
      var t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + dur + 0.02);
      o.connect(g); g.connect(actx.destination);
      o.start(t); o.stop(t + dur + 0.04);
    } catch (e) {}
  }
  var sfxBuf = {}, sfxReady = false, sfxCount = 0;
  function b64ToBuf(b64) {
    var bin = atob(b64), len = bin.length, u8 = new Uint8Array(len);
    for (var i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }
  function loadSfx() {
    var S = window.LW_SFX;
    if (!S || !actx || sfxCount) return;
    var keys = Object.keys(S), pending = keys.length;
    if (!pending) return;
    sfxCount = pending;
    keys.forEach(function (k) {
      try {
        var b64 = String(S[k]).split(',')[1] || '';
        actx.decodeAudioData(b64ToBuf(b64), function (buf) {
          sfxBuf[k] = buf;
          if (--pending <= 0) sfxReady = true;
        }, function () { if (--pending <= 0) sfxReady = true; });
      } catch (e) { if (--pending <= 0) sfxReady = true; }
    });
  }
  function play(k, gain) {
    if (!actx || !sfxBuf[k]) return false;
    try {
      var src = actx.createBufferSource(), g = actx.createGain();
      src.buffer = sfxBuf[k];
      g.gain.value = gain === undefined ? 0.4 : gain;
      src.connect(g); g.connect(actx.destination);
      src.start(0);
      return true;
    } catch (e) { return false; }
  }
  function sndZap() { if (!play('zap', 0.34)) tone('sawtooth', 1200, 300, 0.12, 0.045); }
  function sndTick() { if (!play('tick', 0.5)) tone('square', 1500, 900, 0.05, 0.05); }
  function sndPop() { if (!play('boom', 0.45)) tone('square', 420, 70, 0.22, 0.08); }
  function sndHurt() { if (!play('hurt', 0.5)) tone('triangle', 180, 60, 0.3, 0.1); }
  function sndJoin() { tone('sine', 700, 1100, 0.16, 0.06); }
  function buzz(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {} }

  // ---------- camera ----------
  function startCamera() {
    return new Promise(function (resolve) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { resolve(false); return; }
      var done = false;
      var finish = function (ok) { if (!done) { done = true; resolve(ok); } };
      setTimeout(function () { finish(false); }, 9000);
      navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
      }).then(function (stream) {
        camEl.srcObject = stream;
        camEl.setAttribute('playsinline', '');
        camEl.muted = true;
        var p = camEl.play();
        cameraOn = true;
        camEl.classList.add('on');
        camEl.onloadedmetadata = updateCameraFov;
        setTimeout(updateCameraFov, 300);
        setTimeout(updateCameraFov, 1200);
        if (p && p.then) p.then(function () { finish(true); }, function () { finish(true); });
        else finish(true);
      }).catch(function () { cameraOn = false; camEl.classList.remove('on'); finish(false); });
    });
  }

  // ---------- orientation ----------
  var oriSrc = 'none', oriEvents = 0, absEvents = 0, motEvents = 0;
  var lastAlphaSeen = null, lastBetaSeen = null, lastGammaSeen = null, lastRate = null;
  var lastGyroAt = 0, headingDeg = 0, debugOn = false, pressTimer = 0;
  var compassRad = 0, compassReady = false, compassLastAt = 0, compassPrev = null, compassZero = null;
  var aimYaw = 0, lastRateAt = 0, alphaPrev = null, lastAlphaAt = 0, aimSource = 'none';
  var compassDead = false, compassJumps = 0, compassMove = 0, aimMove = 0;
  var lvAt = 0, lvCompass = 0, lvAim = 0, chipDeg = -1;
  var sens = 0.40, frozen = false;
  try {
    var ms0 = /[?&]sens=([0-9.]+)/.exec(location.search);
    if (ms0) { var sv1 = parseFloat(ms0[1]); if (sv1 >= 0.15 && sv1 <= 1.2) sens = sv1; }
    else { var st0 = parseFloat(localStorage.getItem('lw_sens')); if (!isNaN(st0) && st0 >= 0.15 && st0 <= 1.2) sens = st0; }
  } catch (e) {}

  function motionLive() { var n = performance.now(); return (n - lastRateAt < 500) || (n - lastAlphaAt < 500); }

  function onOrientation(e) {
    var now = performance.now();
    if (now - lastOrientAt < 8) return;
    lastOrientAt = now;
    oriEvents++;
    if (e.beta !== null && e.beta !== undefined) {
      lastBetaSeen = e.beta;
      pitchTarget = clamp((e.beta - 90) * Math.PI / 180, -1.0, 1.0);
    }
    if (e.gamma !== null && e.gamma !== undefined) lastGammaSeen = e.gamma;
    var abs = (e.absolute === true) || (typeof e.webkitCompassHeading === 'number');
    var a = (typeof e.webkitCompassHeading === 'number') ? (360 - e.webkitCompassHeading) : e.alpha;
    if (a === null || a === undefined) return;
    lastAlphaSeen = a;
    if (abs) absEvents++;

    var d = 0;
    if (alphaPrev !== null) d = (((a - alphaPrev) % 360) + 540) % 360 - 180;
    var jump = (alphaPrev !== null) && (now - compassLastAt < 400) && Math.abs(d) > 69;
    alphaPrev = a;
    if (jump) {
      compassJumps++;
      if (compassJumps >= 3) compassDead = true;
      return;                                  // ignore a wild sample entirely
    }
    compassLastAt = now;
    var rad = -a * Math.PI / 180;
    if (!compassReady) { compassRad = rad; compassReady = true; if (compassZero === null) compassZero = compassRad; }
    else compassRad += norm(rad - compassRad);

    // dead reckoning from alpha when there is no rotationRate
    if (now - lastRateAt > 400) {
      aimYaw -= d * Math.PI / 180;
      lastAlphaAt = now;
      if (aimSource !== 'gyro') aimSource = 'alpha';
    }
  }
  function onMotion(e) {
    var rr = e.rotationRate;
    if (!rr || rr.alpha === null || rr.alpha === undefined) return;
    motEvents++;
    lastRate = rr.alpha;
    var now = performance.now();
    var dt = lastGyroAt ? (now - lastGyroAt) / 1000 : 0;
    lastGyroAt = now;
    lastRateAt = now;
    if (dt <= 0 || dt > 0.25) return;
    aimYaw -= rr.alpha * Math.PI / 180 * dt;
    aimSource = 'gyro';
  }
  function liveness() {
    var now = performance.now();
    if (!lvAt) { lvAt = now; lvCompass = compassRad; lvAim = aimYaw; return; }
    if (now - lvAt < 1000) return;
    compassMove = Math.abs(norm(compassRad - lvCompass));
    aimMove = Math.abs(norm(aimYaw - lvAim));
    lvCompass = compassRad; lvAim = aimYaw; lvAt = now;
    if (compassDead || compassZero === null || compassMove < 0.14) return;   // frozen: ignore
    if (aimMove > 0.14 && Math.abs(compassMove - aimMove) > compassMove * 0.5) return;  // disagree: ignore
    aimYaw += norm((compassRad - compassZero) - aimYaw) * 0.1;               // slow drift correction
  }
  function attachOrientation() {
    if (oriAttached) return;
    oriAttached = true;
    try {
      if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', onOrientation, true);
      window.addEventListener('deviceorientation', onOrientation, true);
      window.addEventListener('devicemotion', onMotion, true);
    } catch (e) {}
  }
  function requestOrientationPermission() {
    return new Promise(function (resolve) {
      try {
        if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
          DeviceOrientationEvent.requestPermission().then(function (r) { resolve(r === 'granted'); }, function () { resolve(false); });
        } else resolve(true);
      } catch (e) { resolve(true); }
    });
  }

  // ---------- input ----------
  var drag = null;
  cv.addEventListener('pointerdown', function (ev) {
    if (mode !== 'play') return;
    drag = { x: ev.clientX, y: ev.clientY, moved: false, t: performance.now() };
    try { cv.setPointerCapture(ev.pointerId); } catch (e) {}
    clearTimeout(pressTimer);
    pressTimer = setTimeout(function () {
      debugOn = !debugOn;
      if (drag) drag.moved = true;
    }, 650);
  });
  cv.addEventListener('pointermove', function (ev) {
    if (!drag || mode !== 'play') return;
    var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 10) drag.moved = true;
    if (drag.moved && !motionLive()) {
      aimSource = 'drag';
      aimYaw += dx * 0.005;
      pitchTarget = clamp(pitchTarget + dy * 0.004, -1.0, 1.0);
      drag.x = ev.clientX; drag.y = ev.clientY;
    }
  });
  cv.addEventListener('pointerup', function () {
    clearTimeout(pressTimer);
    if (mode !== 'play') { drag = null; return; }
    if (drag && !drag.moved && performance.now() - drag.t < 600) fire();
    drag = null;
  });
  cv.addEventListener('pointercancel', function () { drag = null; });

  // ---------- projection ----------
  function basisOf(y, p) {
    var cp = Math.cos(p), sp = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y);
    return {
      f: [sy * cp, sp, cy * cp],
      r: [cy, 0, -sy],
      u: [-sy * sp, cp, -cy * sp]
    };
  }
  var cam = basisOf(0, 0);
  function project(x, y, z, b) {
    b = b || cam;
    var dx = x, dy = y - EYE, dz = z;
    var cz = dx * b.f[0] + dy * b.f[1] + dz * b.f[2];
    if (cz < 0.25) return null;
    var cx = dx * b.r[0] + dy * b.r[1] + dz * b.r[2];
    var cy = dx * b.u[0] + dy * b.u[1] + dz * b.u[2];
    return { x: W / 2 + focal * cx / cz, y: H / 2 - focal * cy / cz, z: cz, s: focal / cz };
  }
  function line3(ax, ay, az, bx, by, bz, color, w) {
    var p = project(ax, ay, az), q = project(bx, by, bz);
    if (!p || !q) return;
    ctx.strokeStyle = color; ctx.lineWidth = w || 1;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
  }

  // ---------- drawn room (no camera) ----------
  var ROOM = { hx: 3.4, h: 2.7, zf: 9.5, zb: -4.5 };
  function box(x0, y0, z0, x1, y1, z1, c) {
    line3(x0, y0, z0, x1, y0, z0, c, 1); line3(x1, y0, z0, x1, y0, z1, c, 1);
    line3(x1, y0, z1, x0, y0, z1, c, 1); line3(x0, y0, z1, x0, y0, z0, c, 1);
    line3(x0, y1, z0, x1, y1, z0, c, 1); line3(x1, y1, z0, x1, y1, z1, c, 1);
    line3(x1, y1, z1, x0, y1, z1, c, 1); line3(x0, y1, z1, x0, y1, z0, c, 1);
    line3(x0, y0, z0, x0, y1, z0, c, 1); line3(x1, y0, z0, x1, y1, z0, c, 1);
    line3(x1, y0, z1, x1, y1, z1, c, 1); line3(x0, y0, z1, x0, y1, z1, c, 1);
  }
  function drawRoom() {
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0a1622'); g.addColorStop(0.55, '#071019'); g.addColorStop(1, '#04080d');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    var floor = 'rgba(63,230,255,0.20)', wall = 'rgba(63,230,255,0.11)', ceil = 'rgba(63,230,255,0.07)';
    var z, x;
    for (z = ROOM.zb; z <= ROOM.zf; z += 1) line3(-ROOM.hx, 0, z, ROOM.hx, 0, z, floor, 1);
    for (x = -ROOM.hx; x <= ROOM.hx + 0.01; x += 1.7) line3(x, 0, ROOM.zb, x, 0, ROOM.zf, floor, 1);
    line3(-ROOM.hx, 0, ROOM.zb, ROOM.hx, 0, ROOM.zb, wall, 1.5);
    line3(-ROOM.hx, ROOM.h, ROOM.zb, ROOM.hx, ROOM.h, ROOM.zb, wall, 1.5);
    line3(-ROOM.hx, 0, ROOM.zb, -ROOM.hx, ROOM.h, ROOM.zb, wall, 1.5);
    line3(ROOM.hx, 0, ROOM.zb, ROOM.hx, ROOM.h, ROOM.zb, wall, 1.5);
    var wx = 1.5, wy0 = 1.05, wy1 = 2.15;
    line3(-wx, wy0, ROOM.zb, wx, wy0, ROOM.zb, 'rgba(150,255,220,0.45)', 2);
    line3(-wx, wy1, ROOM.zb, wx, wy1, ROOM.zb, 'rgba(150,255,220,0.45)', 2);
    line3(-wx, wy0, ROOM.zb, -wx, wy1, ROOM.zb, 'rgba(150,255,220,0.45)', 2);
    line3(wx, wy0, ROOM.zb, wx, wy1, ROOM.zb, 'rgba(150,255,220,0.45)', 2);
    line3(0, wy0, ROOM.zb, 0, wy1, ROOM.zb, 'rgba(150,255,220,0.30)', 1.5);
    for (z = ROOM.zb; z <= ROOM.zf; z += 2.4) {
      line3(-ROOM.hx, 0, z, -ROOM.hx, ROOM.h, z, wall, 1);
      line3(ROOM.hx, 0, z, ROOM.hx, ROOM.h, z, wall, 1);
      line3(-ROOM.hx, ROOM.h, z, ROOM.hx, ROOM.h, z, ceil, 1);
    }
    line3(ROOM.hx, 0, 5.4, ROOM.hx, 2.05, 5.4, 'rgba(255,210,120,0.32)', 2);
    line3(ROOM.hx, 0, 7.2, ROOM.hx, 2.05, 7.2, 'rgba(255,210,120,0.32)', 2);
    line3(ROOM.hx, 2.05, 5.4, ROOM.hx, 2.05, 7.2, 'rgba(255,210,120,0.32)', 2);
    box(1.0, 0, 4.2, 2.4, 0.78, 5.6, 'rgba(120,200,255,0.30)');
    box(-3.2, 0, 5.0, -1.4, 0.75, 6.8, 'rgba(120,200,255,0.22)');
    box(-3.2, 1.2, -1.2, -2.4, 2.3, 0.6, 'rgba(120,200,255,0.18)');
    var gg = ctx.createRadialGradient(W / 2, H * 0.52, 10, W / 2, H * 0.52, H * 0.75);
    gg.addColorStop(0, 'rgba(63,230,255,0.10)'); gg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gg; ctx.fillRect(0, 0, W, H);
  }

  // ---------- drones ----------
  function spawnDrone(bearing, dist) {
    var wp = wavePlan(wave);
    var big = Math.random() < wp.bigChance;
    var halfH = Math.atan((W / 2) / focal);
    var spread = Math.min(0.6, halfH * 0.85);
    var b = (bearing === undefined) ? yaw + rand(-spread, spread) : bearing;
    var dd = dist || rand(4.5, big ? 9 : 13);
    var d = {
      id: droneSeq++,
      x: Math.sin(b) * dd, z: Math.cos(b) * dd,
      y: rand(0.6, 3.0), baseY: rand(0.6, 3.0), r: dd,
      vx: rand(-0.6, 0.6) * wp.speed, vz: rand(-0.6, 0.6) * wp.speed, drift: (rand(-0.55, 0.55) || 0.3) * wp.speed,
      ph: rand(0, 6.28), spin: rand(0, 6.28),
      hp: big ? 3 : 2, maxhp: big ? 3 : 2, big: big,
      cool: rand(wp.cooldown * 0.8, wp.cooldown * 1.4), charge: 0, hitT: 0, dead: false,
      tx: 0, ty: 0, tz: 0
    };
    drones.push(d);
    return d;
  }
  function droneById(id) {
    for (var i = 0; i < drones.length; i++) if (drones[i].id === id) return drones[i];
    return null;
  }
  function updateDrones(dt) {
    if (frozen) return;
    for (var i = drones.length - 1; i >= 0; i--) {
      var d = drones[i];
      d.ph += dt;
      d.spin += dt * (d.big ? 9 : 15);
      if (d.hitT > 0) d.hitT -= dt;
      var dist = Math.sqrt(d.x * d.x + d.z * d.z) || 0.001;
      var pull = (d.r - dist) * 1.1;
      d.x += (d.x / dist) * pull * dt;
      d.z += (d.z / dist) * pull * dt;
      var tx = -d.z / dist, tz = d.x / dist;
      d.x += tx * d.drift * dt;
      d.z += tz * d.drift * dt;
      d.x += d.vx * dt; d.z += d.vz * dt;
      d.vx *= 0.985; d.vz *= 0.985;
      if (Math.random() < dt * 0.25) { d.vx += rand(-0.9, 0.9); d.vz += rand(-0.9, 0.9); }
      d.y = d.baseY + Math.sin(d.ph * 1.1) * 0.28;

      if (d.charge > 0) {
        d.charge -= dt;
        if (d.charge <= 0) {
          var ex = -d.x, ey = EYE - d.y, ez = -d.z;
          var len = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1, sp = 8.5;
          var target = 0;
          if (net.players.length > 1) target = Math.floor(Math.random() * net.players.length);
          bolts.push({ x: d.x, y: d.y, z: d.z, vx: ex / len * sp, vy: ey / len * sp, vz: ez / len * sp, t: 0, target: target });
          d.cool = rand(3.0, 5.0);
        }
      } else {
        d.cool -= dt;
        if (d.cool <= 0) d.charge = 0.85;
      }
    }
  }
  function updateBolts(dt) {
    for (var i = bolts.length - 1; i >= 0; i--) {
      var b = bolts[i];
      b.t += dt;
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      var dx = b.x, dy = b.y - EYE, dz = b.z;
      var dd = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dd < 0.75 || b.t > 4) {
        if (dd < 0.9) damagePlayer(b.target || 0, 10);
        bolts.splice(i, 1);
      }
    }
  }
  function damagePlayer(idx, amount) {
    if (idx === 0) {
      health = Math.max(0, health - amount);
      if (net.players[0]) net.players[0].hp = health;
      dmgFlash = 0.45; sndHurt(); buzz(40);
      if (health <= 0 && net.role !== 'guest') checkDown();
    } else if (net.players[idx]) {
      net.players[idx].hp = Math.max(0, net.players[idx].hp - amount);
      checkDown();
    }
  }
  function addSparks(d, n) {
    for (var i = 0; i < (n || 10); i++) {
      parts.push({
        x: d.x, y: d.y, z: d.z,
        vx: rand(-2.2, 2.2), vy: rand(-1.4, 2.6), vz: rand(-2.2, 2.2),
        life: rand(0.25, 0.6), t: 0, c: Math.random() < 0.5 ? '#ffe27a' : '#ff8a5c'
      });
    }
  }
  function updateParts(dt) {
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.t += dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.vy -= 3.2 * dt;
      if (p.t >= p.life) parts.splice(i, 1);
    }
  }
  function updateTracers(dt) {
    for (var i = tracers.length - 1; i >= 0; i--) {
      tracers[i].t -= dt;
      if (tracers[i].t <= 0) tracers.splice(i, 1);
    }
  }

  // ---------- aiming / hitting ----------
  function aimTest(y, p, wide) {
    var b = basisOf(y, p), best = null, bestZ = 1e9;
    for (var i = 0; i < drones.length; i++) {
      var d = drones[i];
      var dx = d.x, dy = d.y - EYE, dz = d.z;
      var len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      var dot = (dx / len) * b.f[0] + (dy / len) * b.f[1] + (dz / len) * b.f[2];
      if (dot <= 0.2) continue;
      var ang = Math.acos(clamp(dot, -1, 1));
      var rad = Math.atan((d.big ? 0.62 : 0.5) / len) * (wide ? 1.25 : 1.0);
      if (ang >= rad) continue;
      var vis = project(d.x, d.y, d.z);
      if (!vis || vis.x < 0 || vis.x > W || vis.y < 0 || vis.y > H) continue;
      if (len < bestZ) { bestZ = len; best = d; }
    }
    if (!best) return null;
    var pr = project(best.x, best.y, best.z);
    return { d: best, px: pr ? pr.x : W / 2, py: pr ? pr.y : H / 2 };
  }
  function applyHit(d, pl) {
    d.hp--;
    d.hitT = 0.16;
    addSparks(d, d.hp <= 0 ? 22 : 8);
    var killed = d.hp <= 0;
    var pts = killed ? (d.big ? 250 : 100) : 25;
    if (!pl || pl.local) {
      score += pts;
      if (killed) kills++;
      if (killed) { sndPop(); buzz(18); } else { sndTick(); buzz(10); }
    } else {
      pl.score = (pl.score || 0) + pts;
    }
    if (killed) {
      d.dead = true;
      var idx = drones.indexOf(d);
      if (idx >= 0) drones.splice(idx, 1);
    }
    if (net.role === 'host') broadcastHit(d, killed);
    return killed;
  }

  function muzzlePos() {
    var gx = W * 0.72, gy = H * 0.895;
    return { x: gx, y: gy, a: Math.atan2(H / 2 - gy, W / 2 - gx) };
  }
  function fire() {
    if (mode !== 'play') return;
    var now = performance.now();
    if (now - lastShot < 105) return;
    lastShot = now;
    shots++;
    var m = muzzlePos();
    recoil = 1; muzzleT = 0.07;
    if (net.role === 'guest') {
      tracers.push({ x1: m.x, y1: m.y, x2: W / 2, y2: H / 2, t: 0.1, hit: false });
      sndZap();
      sendNet({ t: 'f' });
      return;
    }
    sndZap();
    var hit = aimTest(yaw, pitch);
    if (hit) {
      hitShots++;
      applyHit(hit.d, { local: true });
      tracers.push({ x1: m.x, y1: m.y, x2: hit.px, y2: hit.py, t: 0.12, hit: true });
      hitFlash = 0.12;
    } else {
      tracers.push({ x1: m.x, y1: m.y, x2: W / 2, y2: H / 2, t: 0.1, hit: false });
    }
  }

  // ---------- rendering ----------
  function drawDrone(d, p) {
    var R = clamp(p.s * 0.42, 7, 190);
    var A = (d.alpha === undefined) ? 1 : d.alpha;
    var charging = d.charge > 0;
    var main = charging ? '#ff5a72' : (d.big ? '#ffc45c' : '#63f0ff');
    ctx.save();
    ctx.globalAlpha = A;
    ctx.translate(p.x, p.y);
    ctx.lineWidth = Math.max(1, R * 0.07);
    ctx.strokeStyle = main;
    ctx.globalAlpha = 0.5;
    for (var i = 0; i < 4; i++) {
      var a = d.spin + i * Math.PI / 2 + Math.PI / 4;
      var ax = Math.cos(a) * R * 0.92, ay = Math.sin(a) * R * 0.40;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(ax, ay); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(ax, ay, R * 0.42, R * 0.13, a, 0, 6.283); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.ellipse(0, 0, R * 0.62, R * 0.46, 0, 0, 6.283);
    ctx.fillStyle = d.hitT > 0 ? '#ffffff' : 'rgba(14,22,32,0.92)';
    ctx.fill();
    ctx.lineWidth = Math.max(1.2, R * 0.09);
    ctx.strokeStyle = main;
    ctx.stroke();
    var eyeR = Math.max(2.5, R * 0.2);
    var gg = ctx.createRadialGradient(0, 0, 0, 0, 0, eyeR * 2.4);
    gg.addColorStop(0, charging ? 'rgba(255,90,114,0.95)' : 'rgba(255,70,90,0.9)');
    gg.addColorStop(1, 'rgba(255,70,90,0)');
    ctx.fillStyle = gg;
    ctx.beginPath(); ctx.arc(0, 0, eyeR * 2.4, 0, 6.283); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(0, 0, eyeR * 0.55, 0, 6.283); ctx.fill();
    if (d.maxhp > 2 && R > 14) {
      for (var h = 0; h < d.hp; h++) {
        ctx.fillStyle = 'rgba(255,226,122,0.9)';
        ctx.fillRect(-R * 0.2 + h * R * 0.2, R * 0.62, R * 0.12, R * 0.08);
      }
    }
    ctx.restore();
  }
  function edgeAlpha(d) {
    var hh = Math.atan((W / 2) / focal), hv = Math.atan((H / 2) / focal);
    var angH = Math.abs(norm(Math.atan2(d.x, d.z) - yaw));
    var angV = Math.abs(Math.atan2(d.y - EYE, Math.sqrt(d.x * d.x + d.z * d.z)) - pitch);
    var fh = 1 - clamp((angH - hh * 0.85) / (hh * 0.55), 0, 1);
    var fv = 1 - clamp((angV - hv * 0.85) / (hv * 0.55), 0, 1);
    return Math.min(fh, fv);
  }
  function drawDrones() {
    var list = [], i, d, p;
    for (i = 0; i < drones.length; i++) {
      d = drones[i];
      p = project(d.x, d.y, d.z);
      if (!p) { d.sx = undefined; continue; }
      if (d.sx === undefined) { d.sx = p.x; d.sy = p.y; d.ss = p.s; }
      else {
        d.sx += (p.x - d.sx) * 0.35;
        d.sy += (p.y - d.sy) * 0.35;
        d.ss += (p.s - d.ss) * 0.35;
      }
      // ground shadow: strong depth cue
      var alpha = edgeAlpha(d);
      if (alpha <= 0.02) { d.sx = undefined; continue; }
      d.alpha = alpha;
      var g = project(d.x, 0.03, d.z);
      if (g) {
        var sr = clamp(g.s * 0.35, 4, 90);
        ctx.save();
        ctx.globalAlpha = clamp(0.32 - g.z * 0.012, 0.05, 0.32) * alpha;
        ctx.fillStyle = '#03121a';
        ctx.beginPath();
        ctx.ellipse(g.x, g.y, sr, sr * 0.32, 0, 0, 6.283);
        ctx.fill();
        ctx.restore();
      }
      list.push({ d: d, p: { x: d.sx, y: d.sy, z: p.z, s: d.ss } });
    }
    list.sort(function (a, b) { return b.p.z - a.p.z; });
    for (var k = 0; k < list.length; k++) drawDrone(list[k].d, list[k].p);
  }
  function drawBolts() {
    for (var i = 0; i < bolts.length; i++) {
      var b = bolts[i];
      var p = project(b.x, b.y, b.z);
      if (!p) continue;
      var R = clamp(p.s * 0.12, 3, 26);
      var g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, R * 3);
      g.addColorStop(0, 'rgba(255,120,140,1)');
      g.addColorStop(0.35, 'rgba(255,60,90,0.7)');
      g.addColorStop(1, 'rgba(255,60,90,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, R * 3, 0, 6.283); ctx.fill();
    }
  }
  function drawParts() {
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var q = project(p.x, p.y, p.z);
      if (!q) continue;
      var k = 1 - p.t / p.life;
      ctx.globalAlpha = Math.max(0, k);
      ctx.fillStyle = p.c;
      var s = clamp(q.s * 0.05, 1.5, 9);
      ctx.fillRect(q.x - s / 2, q.y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
  }
  function drawGun() {
    var m = muzzlePos(), a = m.a, k = Math.min(W, H) / 545, back = recoil * 14 * k;
    ctx.save();
    ctx.translate(m.x + Math.cos(a) * back, m.y + Math.sin(a) * back);
    ctx.rotate(a + Math.PI);
    ctx.scale(k, k);
    ctx.beginPath();
    ctx.moveTo(28, 8); ctx.lineTo(74, 8); ctx.lineTo(86, 96); ctx.lineTo(46, 96);
    ctx.closePath();
    ctx.fillStyle = '#151c27';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,190,220,0.35)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-8, -20); ctx.lineTo(96, -22); ctx.lineTo(104, 12); ctx.lineTo(-8, 14);
    ctx.closePath();
    var g = ctx.createLinearGradient(0, -22, 0, 14);
    g.addColorStop(0, '#2b3949'); g.addColorStop(0.5, '#1a232f'); g.addColorStop(1, '#0d131b');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,220,245,0.4)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = 'rgba(63,230,255,0.85)';
    ctx.fillRect(10, -6, 84, 3);
    ctx.fillStyle = 'rgba(63,230,255,0.25)';
    ctx.fillRect(10, -12, 84, 2);
    ctx.beginPath();
    ctx.arc(46, 16, 15, 0, Math.PI * 0.95);
    ctx.strokeStyle = 'rgba(150,200,225,0.45)'; ctx.lineWidth = 3; ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(-8, -3, 7, 12, 0, 0, 6.283);
    ctx.fillStyle = '#05090e';
    ctx.fill();
    ctx.strokeStyle = 'rgba(63,230,255,0.7)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.restore();
    if (muzzleT > 0) {
      var f = muzzleT / 0.07;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      var mg = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, 70 * k * f);
      mg.addColorStop(0, 'rgba(255,255,255,0.95)');
      mg.addColorStop(0.3, 'rgba(120,240,255,0.75)');
      mg.addColorStop(1, 'rgba(63,230,255,0)');
      ctx.fillStyle = mg;
      ctx.beginPath(); ctx.arc(m.x, m.y, 70 * k * f, 0, 6.283); ctx.fill();
      ctx.restore();
    }
  }
  function drawBeamAndTracers() {
    var m = muzzlePos();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = 'rgba(255,60,80,0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.lineTo(W / 2, H / 2); ctx.stroke();
    for (var i = 0; i < tracers.length; i++) {
      var t = tracers[i];
      var a = clamp(t.t / 0.12, 0, 1);
      ctx.strokeStyle = t.hit ? 'rgba(255,255,255,' + (0.9 * a) + ')' : 'rgba(120,240,255,' + (0.55 * a) + ')';
      ctx.lineWidth = t.hit ? 4 : 2;
      ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke();
    }
    ctx.restore();
  }
  function drawCrosshair() {
    var cx = W / 2, cy = H / 2, locked = !!lock;
    var col = locked ? 'rgba(255,70,90,0.95)' : 'rgba(63,230,255,0.75)';
    var r = locked ? 15 : 20;
    ctx.save();
    ctx.strokeStyle = col; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.283); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - r - 9, cy); ctx.lineTo(cx - r + 2, cy);
    ctx.moveTo(cx + r - 2, cy); ctx.lineTo(cx + r + 9, cy);
    ctx.moveTo(cx, cy - r - 9); ctx.lineTo(cx, cy - r + 2);
    ctx.moveTo(cx, cy + r - 2); ctx.lineTo(cx, cy + r + 9);
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(cx, cy, locked ? 3.2 : 2, 0, 6.283); ctx.fill();
    ctx.restore();
  }
  function drawOffscreenHints() {
    for (var i = 0; i < drones.length; i++) {
      var d = drones[i];
      var p = project(d.x, d.y, d.z);
      if (p && p.x > 8 && p.x < W - 8 && p.y > 8 && p.y < H - 8) continue;
      var dy = norm(Math.atan2(d.x, d.z) - yaw);
      var side = dy > 0 ? 1 : -1;
      var ex = side > 0 ? W - 22 : 22;
      var ey = clamp(H / 2 - (d.y - EYE) * 40, H * 0.22, H * 0.78);
      ctx.save();
      ctx.globalAlpha = 0.55 + 0.25 * Math.sin(elapsed * 6);
      ctx.fillStyle = d.big ? '#ffc45c' : '#63f0ff';
      ctx.beginPath();
      if (side > 0) { ctx.moveTo(ex + 10, ey); ctx.lineTo(ex - 6, ey - 9); ctx.lineTo(ex - 6, ey + 9); }
      else { ctx.moveTo(ex - 10, ey); ctx.lineTo(ex + 6, ey - 9); ctx.lineTo(ex + 6, ey + 9); }
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
  }
  function drawOverlays() {
    if (dmgFlash > 0) {
      var a = clamp(dmgFlash / 0.45, 0, 1);
      var g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.max(W, H) * 0.75);
      g.addColorStop(0, 'rgba(255,40,70,0)');
      g.addColorStop(1, 'rgba(255,30,60,' + (0.5 * a) + ')');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    if (hitFlash > 0) {
      ctx.fillStyle = 'rgba(255,255,255,' + (0.12 * clamp(hitFlash / 0.12, 0, 1)) + ')';
      ctx.fillRect(0, 0, W, H);
    }
  }

  // ---------- HUD ----------
  var hudCache = { score: -1, time: '', hp: -1 };
  function syncHud() {
    if (score !== hudCache.score) { $('scoreV').textContent = String(score); hudCache.score = score; }
    var wv = (waveState === 'break') ? ('\u23F3' + Math.max(1, Math.ceil(breakTimer))) : String(wave);
    if (wv !== hudCache.time) { $('waveV').textContent = wv; hudCache.time = wv; }
    var hp = Math.round(health);
    if (hp !== hudCache.hp) {
      $('hfill').style.width = clamp(hp, 0, 100) + '%';
      $('hfill').className = hp <= 35 ? 'low' : '';
      hudCache.hp = hp;
    }
  }
  function resetRoundLocal() {
    score = 0; kills = 0; shots = 0; hitShots = 0;
    health = 100; timeLeft = 0; elapsed = 0; survived = 0;
    wave = 1; waveState = 'fight'; breakTimer = 0; waveTotal = 0; waveSpawned = 0; waveTime = 0;
    compassDead = false; compassJumps = 0; lvAt = 0; chipDeg = -1;
    aimYaw = 0; yaw = 0; yawTarget = 0; alphaPrev = null; lastRateAt = 0; lastAlphaAt = 0;
    aimSource = 'none'; lvAim = 0; lvCompass = compassRad; compassZero = compassRad;
    drones = []; bolts = []; parts = []; tracers = [];
    spawnTimer = 0.4; lastShot = 0; recoil = 0; muzzleT = 0; hitFlash = 0; dmgFlash = 0;
    hudCache.score = -1; hudCache.time = ''; hudCache.hp = -1;
    syncHud();
    startWave();
  }
  function spawnPos(i) {
    if (i === 0) return { x: 0, z: 0 };
    var a = -0.7 + (i - 1) * 0.7;
    var r = 4.2;
    return { x: Math.sin(a) * r, z: Math.cos(a) * r };
  }

  // ---------- networking ----------
  var PEER_PREFIX = 'lw-ar-v1-';
  var CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  var peerAvailable = (typeof Peer !== 'undefined');
  net.lastPose = 0;

  function makeCode() {
    var s = '';
    for (var i = 0; i < 4; i++) s += CODE_ALPHA.charAt(Math.floor(Math.random() * CODE_ALPHA.length));
    return s;
  }
  function broadcast(msg) {
    for (var i = 0; i < net.conns.length; i++) {
      var c = net.conns[i];
      if (c && c.open) { try { c.send(msg); } catch (e) {} }
    }
  }
  function sendNet(msg) {
    if (net.conn && net.conn.open) { try { net.conn.send(msg); } catch (e) {} }
  }
  function broadcastHit(d, killed) {
    broadcast({ t: 'h', id: d.id, x: r1(d.x), y: r1(d.y), z: r1(d.z), killed: killed ? 1 : 0 });
  }
  function broadcastPlayers() {
    broadcast({ t: 'pl', p: net.players.map(function (p) { return [p.score || 0, Math.round(p.hp)]; }) });
  }
  function broadcastState() {
    if (!net.conns.length) return;
    var d = [], i;
    for (i = 0; i < drones.length; i++) {
      var x = drones[i];
      d.push([x.id, r1(x.x), r1(x.y), r1(x.z), x.hp, x.big ? 1 : 0]);
    }
    var p = [];
    for (i = 0; i < net.players.length; i++) p.push([net.players[i].score || 0, Math.round(net.players[i].hp)]);
    broadcast({ t: 's', tl: r1(survived), d: d, p: p, w: wave, ws: waveState, bt: r1(breakTimer) });
  }

  function multiMsg(s) { $('multiMsg').textContent = s || ''; }
  function lobbyMsg(s) { $('lobbyMsg').textContent = s || ''; }

  function netFail(err) {
    var type = err && err.type;
    var msg;
    if (type === 'peer-unavailable') msg = 'مفيش أوضة بالكود ده. اتأكد من الكود وجرّب تاني.';
    else if (type === 'network' || type === 'server-error' || type === 'socket-error') msg = 'سيرفر الأوض مش راضي دلوقتي. جرّب تاني بعد شوية.';
    else if (type === 'unavailable-id') msg = 'الكود ده محجوز. جرّب تعمل أوضة تاني.';
    else if (type === 'browser-incompatible') msg = 'المتصفح ده مش بيدعم الاتصال المباشر.';
    else msg = 'مش قادرين نوصل. اتأكد إن النت شغال وجرّب تاني.';
    multiMsg(msg);
    lobbyMsg(msg);
    if (mode === 'lobby' && net.role === 'host') return;
  }

  function showLobby() {
    $('start').classList.add('hide');
    $('multi').classList.add('hide');
    $('result').classList.add('hide');
    $('lobby').classList.remove('hide');
    mode = 'lobby';
    $('codeBig').textContent = net.code;
    $('btnHostStart').style.display = (net.role === 'host') ? 'inline-block' : 'none';
    lobbyMsg(net.role === 'host' ? 'ابعت الكود لأصحابك واستنى حد يدخل.' : 'مستنيين صاحب الأوضة يبدأ.');
    updateLobby();
  }
  function updateLobby() {
    var box = $('playerList');
    box.innerHTML = '';
    for (var i = 0; i < net.players.length; i++) {
      var p = net.players[i];
      var row = document.createElement('div');
      row.className = 'row' + (i === net.myId ? ' me' : '');
      row.textContent = (p.name || ('لاعب ' + (i + 1))) + (i === net.myId ? ' (أنت)' : '') + (p.gone ? ' - خرج' : '');
      box.appendChild(row);
    }
  }

  function createRoom() {
    if (!peerAvailable) { multiMsg('الملف الناقص محمّل غلط، اعمل ريفريش للصفحة.'); return; }
    net.role = 'host';
    net.code = makeCode();
    net.myId = 0;
    net.players = [{ id: 0, name: 'لاعب 1', score: 0, hp: 100, yaw: 0, pitch: 0 }];
    multiMsg('بنجهّز الأوضة...');
    openPeer(PEER_PREFIX + net.code, 0);
  }

  function openPeer(id, attempt) {
    try { if (net.peer) net.peer.destroy(); } catch (e) {}
    var p;
    try { p = new Peer(id, { debug: 0 }); } catch (e) { netFail({ type: 'browser-incompatible' }); return; }
    net.peer = p;
    p.on('open', function () { showLobby(); });
    p.on('connection', function (c) { hostAccept(c); });
    p.on('disconnected', function () { try { p.reconnect(); } catch (e) {} });
    p.on('error', function (err) {
      var type = err && err.type;
      if (type === 'unavailable-id' && net.role === 'host' && attempt < 3) {
        net.code = makeCode();
        openPeer(PEER_PREFIX + net.code, attempt + 1);
        return;
      }
      netFail(err);
    });
  }

  function joinRoom(raw) {
    if (!peerAvailable) { multiMsg('الملف الناقص محمّل غلط، اعمل ريفريش للصفحة.'); return; }
    var code = String(raw || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    if (code.length !== 4) { multiMsg('الكود لازم يكون 4 حروف.'); return; }
    net.role = 'guest';
    net.code = code;
    net.myId = 0;
    net.players = [{ id: 0, name: 'لاعب 1', score: 0, hp: 100 }];
    multiMsg('بندخل الأوضة...');
    var p;
    try { p = new Peer(null, { debug: 0 }); } catch (e) { netFail({ type: 'browser-incompatible' }); return; }
    net.peer = p;
    p.on('open', function () {
      var c = p.connect(PEER_PREFIX + code, { reliable: true });
      net.conn = c;
      c.on('open', function () {
        clearTimeout(net.joinTimer);
        multiMsg('');
        sendNet({ t: 'hello' });
        showLobby();
        lobbyMsg('داخلين الأوضة، استنى صاحب الأوضة يبدأ.');
      });
      c.on('data', handleGuestData);
      c.on('close', guestLost);
      c.on('error', guestLost);
      net.joinTimer = setTimeout(function () {
        if (!(net.conn && net.conn.open)) {
          multiMsg('مش قادرين نوصّل بالأوضة دي. لو الأوضة موجودة، الشبكة ممكن تكون مقفولة - جرّب واي فاي أو خلي صاحبك يعمل الأوضة.');
        }
      }, 12000);
    });
    p.on('error', function (err) { netFail(err); });
  }

  function hostAccept(c) {
    c.on('open', function () {
      var idx = net.players.length;
      c._pid = idx;
      net.players.push({ id: idx, name: 'لاعب ' + (idx + 1), score: 0, hp: 100, yaw: 0, pitch: 0 });
      net.conns.push(c);
      try { c.send({ t: 'welcome', i: idx, code: net.code }); } catch (e) {}
      if (mode === 'play') { try { c.send({ t: 'go' }); } catch (e) {} }
      sndJoin();
      updateLobby();
      broadcastPlayers();
    });
    c.on('data', function (d) { handleHostData(d, c); });
    c.on('close', function () { dropConn(c); });
    c.on('error', function () { dropConn(c); });
  }
  function dropConn(c) {
    var i = net.conns.indexOf(c);
    if (i >= 0) net.conns.splice(i, 1);
    if (c._pid !== undefined && net.players[c._pid]) net.players[c._pid].gone = true;
    updateLobby();
    if (mode === 'play') toast('لاعب خرج من الأوضة.', 3000);
  }
  function handleHostData(d, c) {
    if (!d || !d.t) return;
    var pl = (c._pid !== undefined) ? net.players[c._pid] : null;
    if (d.t === 'p') { if (pl) { pl.yaw = d.y; pl.pitch = d.p; } return; }
    if (d.t === 'f') { if (pl && mode === 'play') hostShootFor(pl); return; }
  }
  function hostShootFor(pl) {
    var hit = aimTest(pl.yaw, pl.pitch, true);
    if (hit) applyHit(hit.d, pl);
    else broadcast({ t: 'm' });
  }

  function handleGuestData(d) {
    if (!d || !d.t) return;
    if (d.t === 'welcome') { net.myId = d.i || 0; if (d.code) net.code = d.code; updateLobby(); return; }
    if (d.t === 'pl') { applyPlayers(d.p); return; }
    if (d.t === 'go') { guestStart(); return; }
    if (d.t === 's') { applyState(d); return; }
    if (d.t === 'h') { onRemoteHit(d); return; }
    if (d.t === 'e') { guestEnd(d); return; }
  }
  function applyPlayers(arr) {
    if (!arr) return;
    for (var k = 0; k < arr.length; k++) {
      if (!net.players[k]) net.players[k] = { id: k, name: 'لاعب ' + (k + 1), score: 0, hp: 100 };
      net.players[k].score = arr[k][0];
      net.players[k].hp = arr[k][1];
    }
    updateLobby();
  }
  function applyState(m) {
    if (mode !== 'play') return;
    survived = m.tl || 0;
    if (m.w !== undefined) wave = m.w;
    if (m.ws && m.ws !== waveState) {
      waveState = m.ws;
      if (waveState === 'break') toast('خلصت الموجة ' + wave + ' — استعد للموجة ' + (wave + 1), 3200);
    }
    if (m.bt !== undefined) breakTimer = m.bt;
    var seen = {}, i;
    for (i = 0; i < m.d.length; i++) {
      var a = m.d[i], id = a[0];
      seen[id] = 1;
      var d = droneById(id);
      if (!d) {
        d = {
          id: id, x: a[1], y: a[2], z: a[3], tx: a[1], ty: a[2], tz: a[3],
          hp: a[4], maxhp: a[4], big: !!a[5], hitT: 0, spin: Math.random() * 6,
          ph: Math.random() * 6, charge: 0, r: 0, cool: 99, drift: 0, vx: 0, vz: 0, baseY: a[2]
        };
        drones.push(d);
      }
      d.tx = a[1]; d.ty = a[2]; d.tz = a[3]; d.hp = a[4]; d.big = !!a[5];
    }
    for (i = drones.length - 1; i >= 0; i--) if (!seen[drones[i].id]) drones.splice(i, 1);
    if (m.p) {
      for (i = 0; i < m.p.length; i++) {
        if (!net.players[i]) net.players[i] = { id: i, name: 'لاعب ' + (i + 1), score: 0, hp: 100 };
        net.players[i].score = m.p[i][0];
        net.players[i].hp = m.p[i][1];
      }
      var me = net.players[net.myId];
      if (me) { score = me.score || 0; health = (me.hp === undefined ? health : me.hp); }
    }
  }
  function syncGuestDrones(dt) {
    var f = Math.min(1, dt * 9);
    for (var i = 0; i < drones.length; i++) {
      var d = drones[i];
      d.x += (d.tx - d.x) * f;
      d.y += (d.ty - d.y) * f;
      d.z += (d.tz - d.z) * f;
      d.spin += dt * (d.big ? 9 : 15);
      d.charge = 0;
      if (d.hitT > 0) d.hitT -= dt;
    }
  }
  function onRemoteHit(d) {
    var dr = droneById(d.id);
    if (!dr) return;
    addSparks(dr, d.killed ? 20 : 6);
    dr.hitT = 0.16;
    if (d.killed) { var i = drones.indexOf(dr); if (i >= 0) drones.splice(i, 1); }
    if (d.killed) sndPop(); else sndTick();
  }

  // ---------- players on screen ----------
  function drawPlayers() {
    if (net.role === 'solo' || net.players.length < 2) return;
    for (var i = 0; i < net.players.length; i++) {
      if (i === net.myId) continue;
      var pl = net.players[i];
      var sp = spawnPos(i);
      var p = project(sp.x, EYE + 0.15, sp.z);
      if (!p || p.x < 12 || p.x > W - 12 || p.y < 12 || p.y > H - 12) {
        var dy = norm(Math.atan2(sp.x, sp.z) - yaw);
        var side = dy > 0 ? 1 : -1;
        var ex = side > 0 ? W - 16 : 16;
        var ey = clamp(H / 2 - 34, H * 0.3, H * 0.7);
        ctx.save();
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = '#ffe27a';
        ctx.beginPath();
        if (side > 0) { ctx.moveTo(ex + 8, ey); ctx.lineTo(ex - 6, ey - 7); ctx.lineTo(ex - 6, ey + 7); }
        else { ctx.moveTo(ex - 8, ey); ctx.lineTo(ex + 6, ey - 7); ctx.lineTo(ex + 6, ey + 7); }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        continue;
      }
      var R = clamp(p.s * 0.28, 9, 80);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.beginPath();
      ctx.moveTo(0, -R); ctx.lineTo(R, 0); ctx.lineTo(0, R); ctx.lineTo(-R, 0);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,226,122,0.16)';
      ctx.fill();
      ctx.strokeStyle = pl.gone ? 'rgba(150,170,180,0.6)' : 'rgba(255,226,122,0.9)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = pl.gone ? 'rgba(190,205,215,0.8)' : '#ffe27a';
      ctx.font = '700 ' + Math.max(10, Math.round(R * 0.7)) + 'px system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), 0, 0);
      ctx.font = '600 11px system-ui,sans-serif';
      ctx.fillStyle = 'rgba(225,242,250,0.9)';
      ctx.fillText((pl.name || ('لاعب ' + (i + 1))) + ' · ' + (pl.score || 0), 0, R + 13);
      ctx.restore();
    }
  }

  // ---------- scoreboard ----------
  var boardStr = '';
  function updateBoard() {
    var el = $('board');
    if (net.role === 'solo' || net.players.length < 2) { el.classList.add('hide'); return; }
    el.classList.remove('hide');
    var s = '';
    for (var i = 0; i < net.players.length; i++) {
      s += (i === net.myId ? '*' : '') + i + ':' + (net.players[i].score || 0) + ';';
    }
    if (s === boardStr) return;
    boardStr = s;
    el.innerHTML = '';
    for (var j = 0; j < net.players.length; j++) {
      var p = net.players[j];
      var row = document.createElement('div');
      row.className = 'row' + (j === net.myId ? ' me' : '');
      var a = document.createElement('span');
      a.textContent = (p.name || ('لاعب ' + (j + 1))) + (j === net.myId ? ' (أنت)' : '');
      var b = document.createElement('span');
      b.textContent = String(p.score || 0);
      row.appendChild(a); row.appendChild(b);
      el.appendChild(row);
    }
  }

  // ---------- round control ----------
  function startMedia(cb) {
    initAudio();
    roundStartAt = performance.now();
    oriEventsAtStart = oriEvents;
    warnShown = false;
    attachOrientation();
    try {
      var el = document.documentElement;
      if (el.requestFullscreen) {
        var pr = el.requestFullscreen({ navigationUI: 'hide' });
        if (pr && pr.catch) pr.catch(function () {});
      }
    } catch (e) {}
    requestOrientationPermission().then(function () {
      attachOrientation();
      setTimeout(function () { updateMotionUi(); }, 1800);
    });
    startCamera().then(function (ok) {
      if (!ok) {
        camEl.classList.remove('on');
        toast('مفيش كاميرا (أو مرفوضة). هنلعب في أوضة مرسومة.', 5200);
      }
    });
    if (cb) cb();
  }

  function hostStartRound() {
    if (net.role === 'host') {
      for (var i = 0; i < net.players.length; i++) { net.players[i].hp = 100; net.players[i].score = 0; }
      broadcast({ t: 'go' });
    }
    resetRoundLocal();
    health = 100;
    $('start').classList.add('hide');
    $('multi').classList.add('hide');
    $('lobby').classList.add('hide');
    $('result').classList.add('hide');
    $('hud').classList.remove('hide');
    mode = 'play';
    boardStr = '';
    updateBoard();
  }
  function guestStart() {
    resetRoundLocal();
    health = 100;
    score = 0;
    $('start').classList.add('hide');
    $('multi').classList.add('hide');
    $('lobby').classList.add('hide');
    $('result').classList.add('hide');
    $('hud').classList.remove('hide');
    mode = 'play';
    boardStr = '';
    updateBoard();
  }
  function guestLost() {
    if (mode === 'play' || mode === 'lobby') {
      toast('صاحب الأوضة خرج. تقدر تلعب لوحدك.', 6000);
      mode = 'menu';
      $('hud').classList.add('hide');
      $('lobby').classList.add('hide');
      $('result').classList.add('hide');
      $('start').classList.remove('hide');
      net.role = 'solo';
    }
  }

  function showResult() {
    if (score > bestScore) {
      bestScore = score;
      try { localStorage.setItem('lw_best', String(bestScore)); } catch (e) {}
    }
    $('hud').classList.add('hide');
    $('sensCtl').classList.add('hide');
    $('srcChip').classList.add('hide');
    $('motionWarn').classList.add('hide');
    $('rScore').textContent = String(score);
    $('rKills').textContent = String(kills);
    $('rAcc').textContent = (shots ? Math.round(hitShots / shots * 100) : 0) + '%';
    $('rHp').textContent = String(wave);
    $('bestline').textContent = 'أفضل نتيجة ليك: ' + bestScore;
    $('resTitle').textContent = health <= 0 ? 'خلصت الصحة' : 'خلصت الجولة';
    $('resSub').textContent = 'عشت ' + mmss(survived) + ' ووصلت الموجة ' + wave + '. ' +
      (kills === 0 ? 'مفيش درونات وقعت المرة دي.' : (score >= 800 ? 'شغل نضيف، جامد!' : 'جرّب تاني وتجيب أعلى.'));
    var fb = $('finalBoard');
    if (net.role !== 'solo' && net.players.length > 1) {
      var rows = net.players.slice().sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
      fb.style.display = 'flex';
      fb.innerHTML = '';
      for (var i = 0; i < rows.length; i++) {
        var p = rows[i];
        var row = document.createElement('div');
        row.className = 'row' + (p.id === net.myId ? ' me' : '');
        var a = document.createElement('span');
        a.textContent = (i + 1) + '. ' + (p.name || ('لاعب ' + (p.id + 1))) + (p.id === net.myId ? ' (أنت)' : '');
        var b = document.createElement('span');
        b.textContent = String(p.score || 0);
        row.appendChild(a); row.appendChild(b);
        fb.appendChild(row);
      }
    } else {
      fb.style.display = 'none';
    }
    $('result').classList.remove('hide');
  }
  function guestEnd(d) {
    if (d && d.p) applyPlayers(d.p);
    var me = net.players[net.myId];
    if (me) { score = me.score || 0; health = (me.hp === undefined ? health : me.hp); }
    mode = 'result';
    showResult();
  }
  function endRound() {
    if (mode !== 'play') return;
    mode = 'result';
    if (net.role === 'host') {
      var p = [];
      for (var i = 0; i < net.players.length; i++) p.push([net.players[i].score || 0, Math.round(net.players[i].hp)]);
      broadcast({ t: 'e', p: p });
    }
    showResult();
  }
  function checkDown() {
    if (net.role === 'guest') return;
    for (var i = 0; i < net.players.length; i++) {
      if ((net.players[i].hp || 0) <= 0) { endRound(); return; }
    }
  }

  // ---------- motion source UI ----------
  var srcChipTxt = '';
  function srcLabel() {
    var n = performance.now();
    if (n - lastRateAt < 500) return 'جيروسكوب';
    if (n - lastAlphaAt < 500) return 'بوصلة';
    return 'إيد';
  }
  function updateMotionUi() {
    var chip = $('srcChip'), warn = $('motionWarn');
    var label = srcLabel();
    var deg = Math.round(headingDeg) % 360;
    if (label !== srcChipTxt || deg !== chipDeg) {
      srcChipTxt = label;
      chipDeg = deg;
      chip.textContent = 'حركة: ' + label + ' · ' + deg + '\u00B0';
      chip.classList.toggle('hide', false);
      chip.style.color = (label === 'إيد') ? '#ffc27a' : '#bfe8f6';
      chip.style.borderColor = (label === 'إيد') ? 'rgba(255,190,80,.55)' : 'rgba(63,230,255,.28)';
    }
    var noMotion = (oriEvents === oriEventsAtStart) && (performance.now() - roundStartAt > 2000);
    if (noMotion && !warnShown) { warnShown = true; warn.classList.remove('hide'); }
    else if (!noMotion && warnShown && oriEvents > oriEventsAtStart) { warnShown = false; warn.classList.add('hide'); }
  }

  // ---------- compass + debug ----------
  function drawHorizon() {
    var hy = H / 2 + focal * Math.tan(pitch);
    if (hy < -80 || hy > H + 80) return;
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = 'rgba(140,235,255,0.85)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([16, 12]);
    ctx.beginPath();
    ctx.moveTo(0, hy);
    ctx.lineTo(W, hy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.22;
    ctx.beginPath();
    ctx.moveTo(W / 2 - 26, hy); ctx.lineTo(W / 2 - 8, hy);
    ctx.moveTo(W / 2 + 8, hy); ctx.lineTo(W / 2 + 26, hy);
    ctx.stroke();
    ctx.restore();
  }
  function drawCompass() {
    var w = Math.min(W * 0.46, 230), cx = W / 2, y = 34, span = 90;
    ctx.save();
    ctx.globalAlpha = 0.6;
    ctx.strokeStyle = 'rgba(63,230,255,0.85)';
    ctx.fillStyle = 'rgba(63,230,255,0.85)';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(cx - w / 2, y); ctx.lineTo(cx + w / 2, y); ctx.stroke();
    for (var d = -span; d <= span; d += 15) {
      var hd = ((headingDeg + d) % 360 + 360) % 360;
      var x = cx + (d / span) * (w / 2);
      var major = Math.abs(hd % 90) < 7.5 || Math.abs((hd % 90) - 90) < 7.5;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + (major ? 9 : 5)); ctx.stroke();
      if (major) {
        ctx.font = '600 10px system-ui,sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(Math.round(hd / 90) * 90 % 360), x, y - 5);
      }
    }
    ctx.fillStyle = 'rgba(255,226,122,0.95)';
    ctx.beginPath(); ctx.moveTo(cx, y + 11); ctx.lineTo(cx - 5, y + 18); ctx.lineTo(cx + 5, y + 18); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  function drawDebug() {
    if (!debugOn) return;
    var lines = [
      'src ' + oriSrc + '   hdg ' + headingDeg.toFixed(0) + '\u00B0',
      'alpha ' + (lastAlphaSeen === null ? '-' : lastAlphaSeen.toFixed(1)) +
        '  beta ' + (lastBetaSeen === null ? '-' : lastBetaSeen.toFixed(1)) +
        '  gamma ' + (lastGammaSeen === null ? '-' : lastGammaSeen.toFixed(1)),
      'abs ' + absEvents + '  ori ' + oriEvents + '  mot ' + motEvents +
        '  rate ' + (lastRate === null ? '-' : lastRate.toFixed(1)),
      'yaw ' + yaw.toFixed(2) + '  pitch ' + pitch.toFixed(2) +
        '  cam ' + (cameraOn ? 1 : 0) + '  drones ' + drones.length,
      'video ' + camInfo,
      'aim ' + Math.round(aimYaw * 180 / Math.PI) + '\u00B0  sens ' + sens.toFixed(2) + '  src ' + srcLabel() +
        '  cmp ' + (compassDead ? 'DEAD' : 'ok') + ' jumps ' + compassJumps +
        '  moved c' + Math.round(compassMove * 57.3) + '/a' + Math.round(aimMove * 57.3)
    ];
    ctx.save();
    ctx.font = '11px ui-monospace,Menlo,monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    var wBox = 0;
    for (var i = 0; i < lines.length; i++) wBox = Math.max(wBox, ctx.measureText(lines[i]).width);
    ctx.fillStyle = 'rgba(0,0,0,0.62)';
    ctx.fillRect(8, H - 8 - lines.length * 15 - 10, wBox + 16, lines.length * 15 + 12);
    ctx.fillStyle = '#8ef7ff';
    for (var j = 0; j < lines.length; j++) ctx.fillText(lines[j], 16, H - 8 - lines.length * 15 - 4 + j * 15);
    ctx.restore();
  }

  // ---------- waves ----------
  function mmss(s) {
    s = Math.max(0, Math.floor(s));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }
  function wavePlan(n) {
    return {
      count: Math.min(12, 3 + n),
      maxAlive: Math.min(6, 2 + Math.floor(n / 2)),
      speed: 1 + Math.min(0.7, (n - 1) * 0.07),
      cooldown: Math.max(1.5, 3.6 - (n - 1) * 0.18),
      bigChance: Math.min(0.5, 0.15 + n * 0.05)
    };
  }
  function startWave() {
    var wp = wavePlan(wave);
    waveTotal = wp.count; waveSpawned = 0; waveTime = 0; spawnTimer = 0.3; waveState = 'fight';
    toast('الموجة ' + wave + ' — ' + wp.count + ' درونات', 2400);
  }
  function endWave(cleared) {
    waveState = 'break';
    breakTimer = 6;
    if (net.role === 'guest') { toast('خلصت الموجة ' + wave + ' — استعد للموجة ' + (wave + 1), 3600); return; }
    for (var i = 0; i < net.players.length; i++) {
      var p = net.players[i];
      if ((p.hp || 0) > 0) p.hp = Math.min(100, (p.hp || 0) + 8);
    }
    if (net.players[0]) health = net.players[0].hp;
    if (cleared) score += 100;
    toast(cleared ? ('خلصت الموجة ' + wave + ' (+100) — الموجة ' + (wave + 1) + ' بعد 6 ثواني') : ('الوقت خلص في الموجة ' + wave), 4000);
  }
  function updateWave(dt) {
    if (waveState === 'break') {
      breakTimer -= dt;
      if (breakTimer <= 0) { wave++; startWave(); }
      return;
    }
    waveTime += dt;
    var wp = wavePlan(wave);
    spawnTimer -= dt;
    if (waveSpawned < waveTotal && drones.length < wp.maxAlive && spawnTimer <= 0) {
      spawnDrone();
      waveSpawned++;
      spawnTimer = Math.max(0.7, 1.9 - wave * 0.08);
    }
    if (waveSpawned >= waveTotal && drones.length === 0) endWave(true);
    else if (waveTime > 45) { drones.length = 0; endWave(false); }
  }

  // ---------- main loop ----------
  var last = 0;
  function frame(ts) {
    requestAnimationFrame(frame);
    if (!last) last = ts;
    var dt = (ts - last) / 1000;
    last = ts;
    if (dt > 0.06) dt = 0.06;
    if (dt <= 0) dt = 0.016;

    yawTarget = aimYaw * sens;
    headingDeg = ((aimYaw * 180 / Math.PI) % 360 + 360) % 360;
    var tau = 0.010;
    var ka = 1 - Math.exp(-dt / tau);
    if (ka > 1) ka = 1;
    yaw += norm(yawTarget - yaw) * ka;
    pitch += (pitchTarget - pitch) * ka;

    if (mode === 'play') {
      elapsed += dt;
      survived += dt;
      if (net.role === 'guest') {
        syncGuestDrones(dt);
        if (performance.now() - net.lastPose > 90) {
          net.lastPose = performance.now();
          sendNet({ t: 'p', y: r1(yaw), p: r1(pitch) });
        }
      } else {
        updateWave(dt);
        updateDrones(dt);
        updateBolts(dt);
        if (net.role === 'host') {
          if (net.players[0]) { net.players[0].score = score; net.players[0].hp = health; }
          if (performance.now() - net.lastState > 100) {
            net.lastState = performance.now();
            broadcastState();
          }
        }
      }
    }
    updateParts(dt);
    updateTracers(dt);
    if (recoil > 0) recoil = Math.max(0, recoil - dt * 6);
    if (muzzleT > 0) muzzleT -= dt;
    if (hitFlash > 0) hitFlash -= dt;
    if (dmgFlash > 0) dmgFlash -= dt;
    if (toastTimer > 0) { toastTimer -= dt; if (toastTimer <= 0) $('toast').classList.remove('on'); }

    basisSet();
    ctx.clearRect(0, 0, W, H);
    if (!cameraOn) drawRoom();

    lock = null;
    var bestZ = 1e9;
    for (var i = 0; i < drones.length; i++) {
      var d = drones[i];
      var p = project(d.x, d.y, d.z);
      if (!p) continue;
      var rad = Math.max(18, p.s * (d.big ? 0.62 : 0.5));
      if (Math.hypot(p.x - W / 2, p.y - H / 2) < rad && p.z < bestZ) { bestZ = p.z; lock = d; }
    }

    if (mode === 'play') {
      drawCompass();
      drawHorizon();
      drawOffscreenHints();
      drawPlayers();
      drawDrones();
      drawBolts();
      drawParts();
      drawBeamAndTracers();
      drawGun();
      drawCrosshair();
      drawOverlays();
      drawDebug();
      syncHud();
      updateBoard();
      liveness();
      updateMotionUi();
      $('sensCtl').classList.remove('hide');
    }
  }
  function basisSet() { cam = basisOf(yaw, pitch); }

  // ---------- wiring ----------
  $('btnSolo').addEventListener('click', function () {
    net.role = 'solo';
    net.myId = 0;
    net.players = [{ id: 0, name: 'لاعب 1', score: 0, hp: 100 }];
    startMedia(hostStartRound);
  });
  $('btnMulti').addEventListener('click', function () {
    $('start').classList.add('hide');
    $('multi').classList.remove('hide');
    multiMsg('');
    mode = 'menu';
  });
  function setSens(v) {
    sens = clamp(v, 0.15, 1.2);
    $('sensVal').textContent = sens.toFixed(2);
    try { localStorage.setItem('lw_sens', String(sens)); } catch (e) {}
  }
  $('sensUp').addEventListener('click', function (e) { e.stopPropagation(); setSens(sens + 0.05); });
  $('sensDn').addEventListener('click', function (e) { e.stopPropagation(); setSens(sens - 0.05); });
  setSens(sens);

  $('btnGateAnyway').addEventListener('click', function () {
    $('gate').classList.add('hide');
    $('start').classList.remove('hide');
  });
  $('btnBack').addEventListener('click', function () {
    $('multi').classList.add('hide');
    $('start').classList.remove('hide');
  });
  $('btnCreate').addEventListener('click', function () {
    startMedia(function () { createRoom(); });
  });
  $('btnJoin').addEventListener('click', function () {
    var code = $('codeInput').value;
    startMedia(function () { joinRoom(code); });
  });
  $('btnHostStart').addEventListener('click', function () { hostStartRound(); });
  $('btnLeave').addEventListener('click', function () {
    try { if (net.peer) net.peer.destroy(); } catch (e) {}
    net.peer = null; net.conn = null; net.conns = []; net.role = 'solo';
    $('lobby').classList.add('hide');
    $('start').classList.remove('hide');
    mode = 'menu';
  });
  $('btnAgain').addEventListener('click', function () {
    if (net.role === 'guest') {
      $('result').classList.add('hide');
      $('lobby').classList.remove('hide');
      mode = 'lobby';
      lobbyMsg('استنى صاحب الأوضة يبدأ الجولة الجديدة.');
      return;
    }
    hostStartRound();
  });
  $('btnHome').addEventListener('click', function () {
    $('result').classList.add('hide');
    $('start').classList.remove('hide');
    $('hud').classList.add('hide');
    mode = 'menu';
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && actx && actx.state === 'running') { try { actx.suspend(); } catch (e) {} }
    else if (!document.hidden && actx && actx.state === 'suspended') { try { actx.resume(); } catch (e) {} }
  });

  // ---------- in-app browser gate ----------
  function inAppBrowser() {
    var ua = navigator.userAgent || '';
    if (/Telegram|Instagram|FBAN|FBAV|FB_IAB|FB4A|Messenger|WhatsApp|Line\/|Snapchat|MicroMessenger|Twitter/i.test(ua)) return true;
    if (/;\s*wv\)/.test(ua) || /\bwv\b/.test(ua)) return true;
    return false;
  }
  function intentUrl() {
    var host = location.host;
    var path = location.pathname + location.search;
    var scheme = location.protocol.replace(':', '') || 'https';
    return 'intent://' + host + path + '#Intent;scheme=' + scheme + ';package=com.android.chrome;end';
  }
  function showGate() {
    $('start').classList.add('hide');
    $('multi').classList.add('hide');
    $('gate').classList.remove('hide');
    $('gateUrl').textContent = location.href;
    var isAndroid = /Android/i.test(navigator.userAgent);
    $('btnOpenChrome').textContent = isAndroid ? 'افتح في كروم' : 'افتح في سفاري';
    $('btnOpenChrome').onclick = function () {
      if (isAndroid) { try { location.href = intentUrl(); } catch (e) {} }
      else { $('gateUrl').textContent = location.href; }
    };
  }
  function maybeGate() {
    if (!inAppBrowser()) return;
    setTimeout(function () { if (lastAlphaAt === 0 && lastRateAt === 0) showGate(); }, 1200);
  }

  // ---------- debug hook ----------
  window.LW = {
    endRound: endRound,
    spawn: spawnDrone,
    hurt: function (i, amt) { damagePlayer(i || 0, amt || 10); },
    killAll: function () { drones.length = 0; },
    screenOf: function (i) {
      var d = drones[i];
      if (!d) return null;
      var p = project(d.x, d.y, d.z);
      return p ? { x: r1(p.x), y: r1(p.y), z: r1(p.z), r: r1(p.s * 0.42) } : null;
    },
    alphaOf: function (i) { var d = drones[i]; return d ? r1(edgeAlpha(d)) : null; },
    camInfo: function () { return { fovDeg: r1(FOV * 180 / Math.PI), info: camInfo, focal: Math.round(focal), halfHdeg: r1(Math.atan((W / 2) / focal) * 180 / Math.PI) }; },
    place: function (bearingDeg, dist, y) {
      var b = bearingDeg * Math.PI / 180;
      var d = spawnDrone(b, dist);
      if (y !== undefined) { d.y = y; d.baseY = y; }
      return { x: r1(d.x), y: r1(d.y), z: r1(d.z) };
    },
    sens: function () { return sens; },
    freeze: function (v) { frozen = !!v; return frozen; },
    setSens: function (v) { setSens(v); return sens; },
    inApp: function () { return inAppBrowser(); },
    intent: function () { return intentUrl(); },
    gateOpen: function () { return !$('gate').classList.contains('hide'); },
    gun: function () {
      var m = muzzlePos();
      return { x: r1(m.x), y: r1(m.y), screenH: H, screenW: W, angleToCentre: r1(Math.atan2(H / 2 - m.y, W / 2 - m.x) * 180 / Math.PI) };
    },
    sensor: function () {
      return { src: oriSrc, heading: r1(headingDeg), yaw: r1(yaw), pitch: r1(pitch), hasOrient: hasOrient,
        alpha: lastAlphaSeen, beta: lastBetaSeen, absEvents: absEvents, oriEvents: oriEvents, motEvents: motEvents,
        compassDead: compassDead, jumps: compassJumps, aimDeg: r1(aimYaw * 180 / Math.PI),
        compassDeg: r1(compassRad * 180 / Math.PI), movedCompass: r1(compassMove * 57.3), movedAim: r1(aimMove * 57.3) };
    },
    debug: function (v) { debugOn = !!v; return debugOn; },
    waveInfo: function () { return { wave: wave, state: waveState, breakTimer: r1(breakTimer), total: waveTotal, spawned: waveSpawned, waveTime: r1(waveTime), survived: r1(survived) }; },
    audio: function () { return { ready: sfxReady, loaded: Object.keys(sfxBuf).length }; },
    startRound: hostStartRound,
    aim: function (y, p) { yawTarget = y; pitchTarget = p; yaw = y; pitch = p; },
    net: net,
    state: function () {
      return {
        mode: mode, role: net.role, code: net.code, myId: net.myId,
        players: net.players.map(function (p) { return { id: p.id, score: p.score || 0, hp: p.hp }; }),
        score: score, kills: kills, shots: shots, health: health,
        timeLeft: timeLeft, hasOrient: hasOrient, cameraOn: cameraOn,
        drones: drones.map(function (d) { return { id: d.id, x: d.x, y: d.y, z: d.z, hp: d.hp, big: d.big }; })
      };
    }
  };

  try { if (/[?&]debug=1/.test(location.search)) debugOn = true; } catch (e) {}
  attachOrientation();
  maybeGate();
  resize();
  $('bestline').textContent = 'أفضل نتيجة ليك: ' + bestScore;
  requestAnimationFrame(frame);
})();
