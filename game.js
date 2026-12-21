'use strict';
(function () {
  var $ = function (id) { return document.getElementById(id); };

  var camEl = $('cam');
  var cv = $('game');
  var ctx = cv.getContext('2d');

  var FOV = 78 * Math.PI / 180;
  var W = 1, H = 1, DPR = 1, focal = 600;
  var EYE = 1.5;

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
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', function () { setTimeout(resize, 250); });

  // ---------------- state ----------------
  var mode = 'menu';           // menu | play | result
  var cameraOn = false;
  var hasOrient = false;
  var lastOrientAt = 0;
  var yaw = 0, pitch = 0, yawTarget = 0, pitchTarget = 0;
  var orientReady = false;

  var score = 0, kills = 0, shots = 0, hitShots = 0;
  var health = 100, timeLeft = 90, elapsed = 0;
  var drones = [], bolts = [], parts = [], tracers = [];
  var spawnTimer = 0, lastShot = 0, recoil = 0, muzzleT = 0, hitFlash = 0, dmgFlash = 0;
  var lock = null;
  var bestScore = 0;
  try { bestScore = parseInt(localStorage.getItem('lw_best') || '0', 10) || 0; } catch (e) { bestScore = 0; }

  var toastTimer = 0;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function norm(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('on');
    toastTimer = (ms || 4200) / 1000;
  }

  // ---------------- audio ----------------
  var actx = null;
  function initAudio() {
    try {
      if (!actx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) actx = new AC();
      }
      if (actx && actx.state === 'suspended') actx.resume();
    } catch (e) { actx = null; }
  }
  function sndLaser(hit) {
    if (!actx) return;
    try {
      var t = actx.currentTime;
      var o = actx.createOscillator(), g = actx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(hit ? 1500 : 1200, t);
      o.frequency.exponentialRampToValueAtTime(hit ? 240 : 320, t + 0.12);
      g.gain.setValueAtTime(0.055, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.14);
      o.connect(g); g.connect(actx.destination);
      o.start(t); o.stop(t + 0.16);
    } catch (e) {}
  }
  function sndPop() {
    if (!actx) return;
    try {
      var t = actx.currentTime;
      var o = actx.createOscillator(), g = actx.createGain();
      o.type = 'square';
      o.frequency.setValueAtTime(420, t);
      o.frequency.exponentialRampToValueAtTime(70, t + 0.22);
      g.gain.setValueAtTime(0.09, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.24);
      o.connect(g); g.connect(actx.destination);
      o.start(t); o.stop(t + 0.26);
    } catch (e) {}
  }
  function sndHurt() {
    if (!actx) return;
    try {
      var t = actx.currentTime;
      var o = actx.createOscillator(), g = actx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(180, t);
      o.frequency.exponentialRampToValueAtTime(60, t + 0.3);
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.32);
      o.connect(g); g.connect(actx.destination);
      o.start(t); o.stop(t + 0.34);
    } catch (e) {}
  }
  function buzz(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {} }

  // ---------------- camera ----------------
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
        if (p && p.then) p.then(function () { cameraOn = true; finish(true); }, function () { cameraOn = true; finish(true); });
        else { cameraOn = true; finish(true); }
        camEl.classList.add('on');
      }).catch(function () { cameraOn = false; camEl.classList.remove('on'); finish(false); });
    });
  }

  // ---------------- orientation ----------------
  var lastAlpha = null;
  function onOrientation(e) {
    var alpha = e.alpha;
    if (typeof e.webkitCompassHeading === 'number') alpha = 360 - e.webkitCompassHeading;
    if (alpha === null || alpha === undefined || e.beta === null || e.beta === undefined) return;
    var now = performance.now();
    if (now - lastOrientAt < 8) return;   // cap at ~120Hz
    lastOrientAt = now;
    hasOrient = true;

    var y = -alpha * Math.PI / 180;
    if (!orientReady) { yawTarget = y; yaw = y; orientReady = true; }
    else { yawTarget += norm(y - yawTarget); }

    pitchTarget = clamp((e.beta - 90) * Math.PI / 180, -1.0, 1.0);
  }

  function attachOrientation() {
    try {
      if ('ondeviceorientationabsolute' in window) {
        window.addEventListener('deviceorientationabsolute', onOrientation, true);
      }
      window.addEventListener('deviceorientation', onOrientation, true);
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

  // ---------------- input ----------------
  var drag = null;
  cv.addEventListener('pointerdown', function (ev) {
    if (mode !== 'play') return;
    drag = { x: ev.clientX, y: ev.clientY, moved: false, t: performance.now() };
    try { cv.setPointerCapture(ev.pointerId); } catch (e) {}
  });
  cv.addEventListener('pointermove', function (ev) {
    if (!drag || mode !== 'play') return;
    var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 10) drag.moved = true;
    if (drag.moved && !hasOrient) {
      yawTarget += dx * 0.005;
      pitchTarget = clamp(pitchTarget + dy * 0.004, -1.0, 1.0);
      drag.x = ev.clientX; drag.y = ev.clientY;
    }
  });
  cv.addEventListener('pointerup', function (ev) {
    if (mode !== 'play') { drag = null; return; }
    if (drag && !drag.moved && performance.now() - drag.t < 600) fire();
    drag = null;
  });
  cv.addEventListener('pointercancel', function () { drag = null; });

  // ---------------- projection ----------------
  var cam = { f: [0, 0, 1], r: [1, 0, 0], u: [0, 1, 0] };
  function basis() {
    var cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
    cam.f[0] = sy * cp; cam.f[1] = sp; cam.f[2] = cy * cp;
    cam.r[0] = cy; cam.r[1] = 0; cam.r[2] = -sy;
    // u = f x r
    cam.u[0] = -sy * sp; cam.u[1] = cp; cam.u[2] = -cy * sp;
    return cam;
  }
  function project(x, y, z) {
    var dx = x, dy = y - EYE, dz = z;
    var cz = dx * cam.f[0] + dy * cam.f[1] + dz * cam.f[2];
    if (cz < 0.25) return null;
    var cx = dx * cam.r[0] + dy * cam.r[1] + dz * cam.r[2];
    var cy = dx * cam.u[0] + dy * cam.u[1] + dz * cam.u[2];
    return { x: W / 2 + focal * cx / cz, y: H / 2 - focal * cy / cz, z: cz, s: focal / cz };
  }
  function line3(ax, ay, az, bx, by, bz, color, w) {
    var p = project(ax, ay, az), q = project(bx, by, bz);
    if (!p || !q) return;
    ctx.strokeStyle = color; ctx.lineWidth = w || 1;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
  }

  // ---------------- room (fallback background) ----------------
  var ROOM = { hx: 3.4, h: 2.7, zf: 9.5, zb: -4.5 };
  function drawRoom() {
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0a1622');
    g.addColorStop(0.55, '#071019');
    g.addColorStop(1, '#04080d');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    var floor = 'rgba(63,230,255,0.20)';
    var wall = 'rgba(63,230,255,0.11)';
    var ceil = 'rgba(63,230,255,0.07)';

    var z, x;
    for (z = ROOM.zb; z <= ROOM.zf; z += 1) line3(-ROOM.hx, 0, z, ROOM.hx, 0, z, floor, 1);
    for (x = -ROOM.hx; x <= ROOM.hx + 0.01; x += 1.7) line3(x, 0, ROOM.zb, x, 0, ROOM.zf, floor, 1);
    // back wall
    line3(-ROOM.hx, 0, ROOM.zb, ROOM.hx, 0, ROOM.zb, wall, 1.5);
    line3(-ROOM.hx, ROOM.h, ROOM.zb, ROOM.hx, ROOM.h, ROOM.zb, wall, 1.5);
    line3(-ROOM.hx, 0, ROOM.zb, -ROOM.hx, ROOM.h, ROOM.zb, wall, 1.5);
    line3(ROOM.hx, 0, ROOM.zb, ROOM.hx, ROOM.h, ROOM.zb, wall, 1.5);
    // window on back wall
    var wx = 1.5, wy0 = 1.05, wy1 = 2.15;
    line3(-wx, wy0, ROOM.zb, wx, wy0, ROOM.zb, 'rgba(150,255,220,0.45)', 2);
    line3(-wx, wy1, ROOM.zb, wx, wy1, ROOM.zb, 'rgba(150,255,220,0.45)', 2);
    line3(-wx, wy0, ROOM.zb, -wx, wy1, ROOM.zb, 'rgba(150,255,220,0.45)', 2);
    line3(wx, wy0, ROOM.zb, wx, wy1, ROOM.zb, 'rgba(150,255,220,0.45)', 2);
    line3(0, wy0, ROOM.zb, 0, wy1, ROOM.zb, 'rgba(150,255,220,0.30)', 1.5);
    // side walls
    for (z = ROOM.zb; z <= ROOM.zf; z += 2.4) {
      line3(-ROOM.hx, 0, z, -ROOM.hx, ROOM.h, z, wall, 1);
      line3(ROOM.hx, 0, z, ROOM.hx, ROOM.h, z, wall, 1);
      line3(-ROOM.hx, ROOM.h, z, ROOM.hx, ROOM.h, z, ceil, 1);
    }
    // door on right wall
    line3(ROOM.hx, 0, 5.4, ROOM.hx, 2.05, 5.4, 'rgba(255,210,120,0.32)', 2);
    line3(ROOM.hx, 0, 7.2, ROOM.hx, 2.05, 7.2, 'rgba(255,210,120,0.32)', 2);
    line3(ROOM.hx, 2.05, 5.4, ROOM.hx, 2.05, 7.2, 'rgba(255,210,120,0.32)', 2);

    // a table (wireframe box)
    box(1.0, 0, 4.2, 2.4, 0.78, 5.6, 'rgba(120,200,255,0.30)');
    // a low couch
    box(-3.2, 0, 5.0, -1.4, 0.75, 6.8, 'rgba(120,200,255,0.22)');
    // a shelf
    box(-3.2, 1.2, -1.2, -2.4, 2.3, 0.6, 'rgba(120,200,255,0.18)');

    // horizon glow
    var gg = ctx.createRadialGradient(W / 2, H * 0.52, 10, W / 2, H * 0.52, H * 0.75);
    gg.addColorStop(0, 'rgba(63,230,255,0.10)');
    gg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gg;
    ctx.fillRect(0, 0, W, H);
  }
  function box(x0, y0, z0, x1, y1, z1, c) {
    line3(x0, y0, z0, x1, y0, z0, c, 1); line3(x1, y0, z0, x1, y0, z1, c, 1);
    line3(x1, y0, z1, x0, y0, z1, c, 1); line3(x0, y0, z1, x0, y0, z0, c, 1);
    line3(x0, y1, z0, x1, y1, z0, c, 1); line3(x1, y1, z0, x1, y1, z1, c, 1);
    line3(x1, y1, z1, x0, y1, z1, c, 1); line3(x0, y1, z1, x0, y1, z0, c, 1);
    line3(x0, y0, z0, x0, y1, z0, c, 1); line3(x1, y0, z0, x1, y1, z0, c, 1);
    line3(x1, y0, z1, x1, y1, z1, c, 1); line3(x0, y0, z1, x0, y1, z1, c, 1);
  }

  // ---------------- drones ----------------
  function spawnDrone() {
    var big = Math.random() < 0.22;
    var bearing = yaw + rand(-0.85, 0.85);
    var dist = rand(5.5, big ? 8.5 : 11);
    var d = {
      x: Math.sin(bearing) * dist,
      z: Math.cos(bearing) * dist,
      y: rand(1.1, 2.5),
      baseY: rand(1.1, 2.5),
      r: dist,
      vx: rand(-0.6, 0.6), vz: rand(-0.6, 0.6),
      drift: rand(-0.55, 0.55) || 0.3,
      ph: rand(0, 6.28),
      spin: rand(0, 6.28),
      hp: big ? 3 : 2,
      maxhp: big ? 3 : 2,
      big: big,
      cool: rand(2.2, 4.5),
      charge: 0,
      hitT: 0,
      dead: false
    };
    drones.push(d);
  }

  function updateDrones(dt) {
    for (var i = drones.length - 1; i >= 0; i--) {
      var d = drones[i];
      d.ph += dt;
      d.spin += dt * (d.big ? 9 : 15);
      if (d.hitT > 0) d.hitT -= dt;

      var dist = Math.sqrt(d.x * d.x + d.z * d.z) || 0.001;
      var pull = (d.r - dist) * 1.1;
      d.x += (d.x / dist) * pull * dt;
      d.z += (d.z / dist) * pull * dt;
      // tangential drift
      var tx = -d.z / dist, tz = d.x / dist;
      d.x += tx * d.drift * dt;
      d.z += tz * d.drift * dt;
      d.x += d.vx * dt;
      d.z += d.vz * dt;
      d.vx *= 0.985; d.vz *= 0.985;
      if (Math.random() < dt * 0.6) { d.vx += rand(-2, 2); d.vz += rand(-2, 2); }
      d.y = d.baseY + Math.sin(d.ph * 1.5) * 0.16;

      if (d.charge > 0) {
        d.charge -= dt;
        if (d.charge <= 0) {
          // fire bolt at the player
          var ex = 0 - d.x, ey = EYE - d.y, ez = 0 - d.z;
          var len = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
          var sp = 8.5;
          bolts.push({ x: d.x, y: d.y, z: d.z, vx: ex / len * sp, vy: ey / len * sp, vz: ez / len * sp, t: 0 });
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
        if (dd < 0.9) {
          health -= 9;
          dmgFlash = 0.45;
          sndHurt();
          buzz(40);
          if (health <= 0) { health = 0; endRound(); }
        }
        bolts.splice(i, 1);
      }
    }
  }

  function addSparks(d, n) {
    for (var i = 0; i < (n || 10); i++) {
      parts.push({
        x: d.x, y: d.y, z: d.z,
        vx: rand(-2.2, 2.2), vy: rand(-1.4, 2.6), vz: rand(-2.2, 2.2),
        life: rand(0.25, 0.6), t: 0,
        c: Math.random() < 0.5 ? '#ffe27a' : '#ff8a5c'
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

  // ---------------- firing ----------------
  function fire() {
    if (mode !== 'play') return;
    var now = performance.now();
    if (now - lastShot < 105) return;
    lastShot = now;
    shots++;

    var m = muzzlePos();
    var target = null, bestZ = 1e9;
    for (var i = 0; i < drones.length; i++) {
      var d = drones[i];
      var p = project(d.x, d.y, d.z);
      if (!p) continue;
      var rad = Math.max(18, p.s * (d.big ? 0.62 : 0.5));
      var dist = Math.hypot(p.x - W / 2, p.y - H / 2);
      if (dist < rad && p.z < bestZ) { bestZ = p.z; target = { d: d, p: p }; }
    }

    if (target) {
      hitShots++;
      var d2 = target.d;
      d2.hp--;
      d2.hitT = 0.16;
      addSparks(d2, d2.hp <= 0 ? 22 : 8);
      tracers.push({ x1: m.x, y1: m.y, x2: target.p.x, y2: target.p.y, t: 0.12, hit: true });
      hitFlash = 0.12;
      if (d2.hp <= 0) {
        d2.dead = true;
        kills++;
        score += d2.big ? 250 : 100;
        sndPop();
        buzz(18);
        var idx = drones.indexOf(d2);
        if (idx >= 0) drones.splice(idx, 1);
      } else {
        score += 25;
        sndLaser(true);
        buzz(10);
      }
    } else {
      tracers.push({ x1: m.x, y1: m.y, x2: W / 2, y2: H / 2, t: 0.1, hit: false });
      sndLaser(false);
    }
    recoil = 1;
    muzzleT = 0.07;
  }

  function muzzlePos() {
    var a = Math.atan2(H / 2 - H * 0.72, W / 2 - W * 0.72);
    var dist = Math.hypot(W * 0.5 - W * 0.72, H * 0.5 - H * 0.72);
    return { x: W * 0.72 + Math.cos(a) * dist * 0.02, y: H * 0.72 + Math.sin(a) * dist * 0.02, a: a };
  }

  // ---------------- rendering ----------------
  function drawDrones() {
    var list = [];
    for (var i = 0; i < drones.length; i++) {
      var p = project(drones[i].x, drones[i].y, drones[i].z);
      if (p) list.push({ d: drones[i], p: p });
    }
    list.sort(function (a, b) { return b.p.z - a.p.z; });
    for (var k = 0; k < list.length; k++) drawDrone(list[k].d, list[k].p);
  }

  function drawDrone(d, p) {
    var R = clamp(p.s * 0.42, 7, 190);
    var charging = d.charge > 0;
    var main = charging ? '#ff5a72' : (d.big ? '#ffc45c' : '#63f0ff');

    ctx.save();
    ctx.translate(p.x, p.y);

    // rotors
    ctx.lineWidth = Math.max(1, R * 0.07);
    ctx.strokeStyle = main;
    ctx.globalAlpha = 0.5;
    for (var i = 0; i < 4; i++) {
      var a = d.spin + i * Math.PI / 2 + Math.PI / 4;
      var ax = Math.cos(a) * R * 0.92;
      var ay = Math.sin(a) * R * 0.40;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(ax, ay); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(ax, ay, R * 0.42, R * 0.13, a, 0, 6.283); ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // body
    ctx.beginPath();
    ctx.ellipse(0, 0, R * 0.62, R * 0.46, 0, 0, 6.283);
    ctx.fillStyle = d.hitT > 0 ? '#ffffff' : 'rgba(14,22,32,0.92)';
    ctx.fill();
    ctx.lineWidth = Math.max(1.2, R * 0.09);
    ctx.strokeStyle = main;
    ctx.stroke();

    // eye
    var eyeR = Math.max(2.5, R * 0.2);
    var gg = ctx.createRadialGradient(0, 0, 0, 0, 0, eyeR * 2.4);
    gg.addColorStop(0, charging ? 'rgba(255,90,114,0.95)' : 'rgba(255,70,90,0.9)');
    gg.addColorStop(1, 'rgba(255,70,90,0)');
    ctx.fillStyle = gg;
    ctx.beginPath(); ctx.arc(0, 0, eyeR * 2.4, 0, 6.283); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(0, 0, eyeR * 0.55, 0, 6.283); ctx.fill();

    // hp pips
    if (d.maxhp > 2 && R > 14) {
      for (var h = 0; h < d.hp; h++) {
        ctx.fillStyle = 'rgba(255,226,122,0.9)';
        ctx.fillRect(-R * 0.2 + h * R * 0.2, R * 0.62, R * 0.12, R * 0.08);
      }
    }
    ctx.restore();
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
    var m = muzzlePos();
    var a = m.a;
    var k = Math.min(W, H) / 400;
    var back = recoil * 16 * k;

    ctx.save();
    ctx.translate(m.x + Math.cos(a) * back, m.y + Math.sin(a) * back);
    ctx.rotate(a + Math.PI);
    ctx.scale(k, k);

    // grip
    ctx.beginPath();
    ctx.moveTo(28, 8); ctx.lineTo(74, 8); ctx.lineTo(86, 96); ctx.lineTo(46, 96);
    ctx.closePath();
    ctx.fillStyle = '#151c27';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,190,220,0.35)'; ctx.lineWidth = 2; ctx.stroke();

    // body / slide
    ctx.beginPath();
    ctx.moveTo(-8, -20); ctx.lineTo(96, -22); ctx.lineTo(104, 12); ctx.lineTo(-8, 14);
    ctx.closePath();
    var g = ctx.createLinearGradient(0, -22, 0, 14);
    g.addColorStop(0, '#2b3949');
    g.addColorStop(0.5, '#1a232f');
    g.addColorStop(1, '#0d131b');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,220,245,0.4)'; ctx.lineWidth = 2; ctx.stroke();

    // neon strip
    ctx.fillStyle = 'rgba(63,230,255,0.85)';
    ctx.fillRect(10, -6, 84, 3);
    ctx.fillStyle = 'rgba(63,230,255,0.25)';
    ctx.fillRect(10, -12, 84, 2);

    // trigger guard
    ctx.beginPath();
    ctx.arc(46, 16, 15, 0, Math.PI * 0.95);
    ctx.strokeStyle = 'rgba(150,200,225,0.45)'; ctx.lineWidth = 3; ctx.stroke();

    // muzzle
    ctx.beginPath();
    ctx.ellipse(-8, -3, 7, 12, 0, 0, 6.283);
    ctx.fillStyle = '#05090e';
    ctx.fill();
    ctx.strokeStyle = 'rgba(63,230,255,0.7)'; ctx.lineWidth = 2; ctx.stroke();

    ctx.restore();

    // muzzle flash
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
    // aiming beam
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
    var cx = W / 2, cy = H / 2;
    var locked = !!lock;
    var col = locked ? 'rgba(255,70,90,0.95)' : 'rgba(63,230,255,0.75)';
    var r = locked ? 15 : 20;
    ctx.save();
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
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
    var halfH = Math.atan((W / 2) / focal);
    for (var i = 0; i < drones.length; i++) {
      var d = drones[i];
      var p = project(d.x, d.y, d.z);
      var off = !p || p.x < 8 || p.x > W - 8 || p.y < 8 || p.y > H - 8;
      if (!off) continue;
      var bearing = Math.atan2(d.x, d.z);
      var dy = norm(bearing - yaw);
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

  // ---------------- HUD ----------------
  var hudCache = { score: -1, time: '', hp: -1 };
  function syncHud() {
    if (score !== hudCache.score) { $('scoreV').textContent = String(score); hudCache.score = score; }
    var t = Math.max(0, Math.ceil(timeLeft));
    var ts = Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2);
    if (ts !== hudCache.time) { $('timeV').textContent = ts; hudCache.time = ts; }
    var hp = Math.round(health);
    if (hp !== hudCache.hp) {
      $('hfill').style.width = clamp(hp, 0, 100) + '%';
      $('hfill').className = hp <= 35 ? 'low' : '';
      hudCache.hp = hp;
    }
  }

  // ---------------- loop ----------------
  var last = 0;
  function frame(ts) {
    requestAnimationFrame(frame);
    if (!last) last = ts;
    var dt = (ts - last) / 1000;
    last = ts;
    if (dt > 0.06) dt = 0.06;
    if (dt <= 0) dt = 0.016;

    // aim smoothing
    var k = hasOrient ? 0.45 : 0.55;
    yaw += norm(yawTarget - yaw) * k;
    pitch += (pitchTarget - pitch) * k;

    if (mode === 'play') {
      elapsed += dt;
      timeLeft -= dt;
      if (timeLeft <= 0) { timeLeft = 0; endRound(); }

      spawnTimer -= dt;
      var maxDrones = Math.min(6, 2 + Math.floor(elapsed / 12));
      if (spawnTimer <= 0 && drones.length < maxDrones) {
        spawnDrone();
        spawnTimer = Math.max(0.8, 2.4 - elapsed * 0.02);
      }
      updateDrones(dt);
      updateBolts(dt);
      if (health <= 0) endRound();
    }
    updateParts(dt);
    updateTracers(dt);
    if (recoil > 0) recoil = Math.max(0, recoil - dt * 6);
    if (muzzleT > 0) muzzleT -= dt;
    if (hitFlash > 0) hitFlash -= dt;
    if (dmgFlash > 0) dmgFlash -= dt;
    if (toastTimer > 0) { toastTimer -= dt; if (toastTimer <= 0) $('toast').classList.remove('on'); }

    // render
    basis();
    ctx.clearRect(0, 0, W, H);
    if (!cameraOn) drawRoom();

    // lock-on check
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
      drawOffscreenHints();
      drawDrones();
      drawBolts();
      drawParts();
      drawBeamAndTracers();
      drawGun();
      drawCrosshair();
      drawOverlays();
      syncHud();
    } else if (mode === 'result' || mode === 'menu') {
      // keep a light backdrop of drones drifting? no: menu has its own screen
    }
  }

  // ---------------- round control ----------------
  function resetRound() {
    score = 0; kills = 0; shots = 0; hitShots = 0;
    health = 100; timeLeft = 90; elapsed = 0;
    drones = []; bolts = []; parts = []; tracers = [];
    spawnTimer = 0.4; lastShot = 0; recoil = 0; muzzleT = 0; hitFlash = 0; dmgFlash = 0;
    hudCache.score = -1; hudCache.time = ''; hudCache.hp = -1;
    syncHud();
  }

  function endRound() {
    if (mode !== 'play') return;
    mode = 'result';
    if (score > bestScore) {
      bestScore = score;
      try { localStorage.setItem('lw_best', String(bestScore)); } catch (e) {}
    }
    $('hud').classList.add('hide');
    $('rScore').textContent = String(score);
    $('rKills').textContent = String(kills);
    $('rAcc').textContent = (shots ? Math.round(hitShots / shots * 100) : 0) + '%';
    $('rHp').textContent = String(Math.round(health));
    $('bestline').textContent = 'أفضل نتيجة ليك: ' + bestScore;
    $('resTitle').textContent = health <= 0 ? 'خلصت الصحة' : 'خلصت الجولة';
    $('resSub').textContent = kills === 0
      ? 'مفيش درونات وقعت المرة دي. جرّب تاني.'
      : (score >= 800 ? 'شغل نضيف، جامد!' : 'مش وحش، جرّب تاني وتجيب أعلى.');
    $('result').classList.remove('hide');
  }

  function startGame() {
    initAudio();
    $('start').classList.add('hide');
    $('result').classList.add('hide');
    $('hud').classList.remove('hide');

    // fullscreen inside the gesture
    try {
      var el = document.documentElement;
      if (el.requestFullscreen) {
        var p = el.requestFullscreen({ navigationUI: 'hide' });
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) {}

    resetRound();
    mode = 'play';
    resize();

    requestOrientationPermission().then(function (ok) {
      attachOrientation();
      setTimeout(function () {
        if (!hasOrient) toast('مفيش حساس حركة هنا، حرّك بإصبعك على الشاشة عشان تصوّب.', 6000);
      }, 1800);
    });

    startCamera().then(function (ok) {
      if (!ok) {
        camEl.classList.remove('on');
        toast('مفيش كاميرا (أو مرفوضة). هنلعب في أوضة مرسومة.', 5200);
      }
    });
  }

  $('btnStart').addEventListener('click', startGame);
  $('btnAgain').addEventListener('click', startGame);

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && actx && actx.state === 'running') { try { actx.suspend(); } catch (e) {} }
    else if (!document.hidden && actx && actx.state === 'suspended') { try { actx.resume(); } catch (e) {} }
  });

  resize();
  $('bestline').textContent = 'أفضل نتيجة ليك: ' + bestScore;
  requestAnimationFrame(frame);
})();
