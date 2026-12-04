// ІнфоКлас — екран телевізора в класі (Android TV-додаток або браузер смарт-ТВ: адреса сервера + /tv).
// Показує те саме, що вчитель показує учням: 📽 презентацію (сторінки PDF приходять готовими картинками
// з браузера вчителя, тож PDF.js на телевізорі не потрібен), зображення, відео (зі звуком) і 📺 «Мій екран».
// Між показами — годинник, клас і тема уроку.
// Навмисно простий JavaScript без модулів — працює і на старих вбудованих браузерах телевізорів.
(function () {
  'use strict';
  var RTC_CFG = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
  var app = document.getElementById('app');
  var off = document.getElementById('off');
  var st = null;          // стан з сервера: { tv, session, frame }
  var frame = null;       // остання картинка сторінки презентації
  var socket = null, pc = null, view = '', pairTimer = null, clockTimer = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function req(method, url, body) {
    return fetch(url, { method: method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function tell(k, v) { try { if (window.InfoKlasTV && window.InfoKlasTV[k]) window.InfoKlasTV[k](v || ''); } catch (e) {} }

  // ---------------- Підключення телевізора за кодом ----------------
  function pairing() {
    stopRtc(); if (socket) { socket.close(); socket = null; }
    view = 'pair'; clearInterval(pairTimer);
    req('POST', '/api/tv/pair').then(function (p) {
      if (!p.code) { app.innerHTML = '<div class="center"><div class="attn">📡</div><p class="steps">' + esc(p.error || 'Сервер недоступний') + '</p></div>'; setTimeout(pairing, 15000); return; }
      var code = p.code.slice(0, 3) + ' ' + p.code.slice(3);
      app.innerHTML = '<div class="center"><div class="brand">💻 Інфо<b>Клас</b> · телевізор класу</div>' +
        '<p class="steps">Код підключення:</p><div class="code">' + code + '</div>' +
        '<div class="steps">Вчитель: <b>🔒 Комп\'ютери → 📺 Телевізори → ➕ Підключити телевізор</b> і введіть цей код.<br>' +
        '<span class="muted small">Код діє 15 хвилин. Адреса цього екрана: ' + esc(location.host) + '/tv</span></div></div>';
      tell('status', 'pair');
      pairTimer = setInterval(function () {
        req('GET', '/api/tv/pair/' + p.token).then(function (r) {
          if (r.ok) { clearInterval(pairTimer); tell('paired', r.key); start(); }
          else if (r._status === 410) { clearInterval(pairTimer); pairing(); }
        }).catch(function () {});
      }, 2000);
    }).catch(function () { setTimeout(pairing, 10000); });
  }

  // ---------------- Стан і показ ----------------
  function load() {
    return req('GET', '/api/tv/state').then(function (r) {
      if (r._status === 401) { pairing(); return false; }
      if (!r.tv) throw new Error('state');
      st = r; if (r.frame) frame = r.frame;
      draw(); return true;
    });
  }
  function start() {
    load().then(function (ok) { if (ok) connect(); }).catch(function () { off.style.display = 'block'; setTimeout(start, 10000); });
  }

  function mode() { var s = st && st.session; return s ? (s.mode || 'work') : 'none'; }
  function draw() {
    var m = mode();
    if (m === 'demo') return drawDemo(st.session.demo || {});
    if (m === 'screen') return drawScreen();
    if (m === 'along') return drawAlong(st.session.demo || {});
    stopRtc(); drawIdle();
  }

  function drawIdle() {
    var s = st && st.session;
    var key = 'idle:' + (s ? s.id + ':' + s.mode : '');
    if (view !== key) {
      view = key;
      app.innerHTML = '<div class="center"><div class="brand">💻 Інфо<b>Клас</b></div><div class="clock" id="clk"></div><div class="date" id="dt"></div>' +
        (s ? (s.mode === 'lock' ? '<div class="lesson">👀 Увага на вчителя!</div>' : '') +
          '<div class="lesson">' + esc(s.lesson_title || 'Урок') + '</div><div class="cls">' + esc(s.class_name || '') + '</div>'
          : '<p class="muted small" style="margin-top:6vh">📺 ' + esc(st.tv.name) + ' · тут з\'явиться презентація, коли вчитель почне показ</p>') + '</div>';
    }
    tick();
  }
  function tick() {
    var c = document.getElementById('clk'); if (!c) return;
    var d = new Date();
    c.textContent = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    var dt = document.getElementById('dt');
    if (dt) { try { dt.textContent = d.toLocaleDateString('uk-UA', { weekday: 'long', day: 'numeric', month: 'long' }); } catch (e) { dt.textContent = d.toDateString(); } }
  }

  function isPdf(m) { return m && (m.kind === 'presentation' || /pdf/.test(m.mime || '') || /\.pdf$/i.test(m.url || '')); }
  function drawDemo(demo) {
    var m = demo.material;
    if (!m) { view = 'demo:none'; app.innerHTML = '<div class="center"><div class="attn">📽</div><p class="steps">Презентація вчителя</p></div>'; return; }
    if (isPdf(m)) {
      var f = frame && frame.material_id === m.id ? frame : null;
      if (!f) { if (view !== 'demo:wait:' + m.id) { view = 'demo:wait:' + m.id; app.innerHTML = '<div class="center"><div class="attn">📽</div><p class="steps">' + esc(m.title) + '</p><p class="muted small">Завантаження сторінки…</p></div>'; } return; }
      var img = document.getElementById('slide');
      if (view !== 'demo:pdf') { view = 'demo:pdf'; app.innerHTML = '<div class="stage"><img id="slide" alt=""></div>'; img = document.getElementById('slide'); }
      if (img.getAttribute('src') !== f.img) img.setAttribute('src', f.img);
      return;
    }
    if (m.kind === 'image' || /^image/.test(m.mime || '')) {
      if (view !== 'demo:img:' + m.url) { view = 'demo:img:' + m.url; app.innerHTML = '<div class="stage"><img src="' + esc(m.url) + '" alt=""></div>'; }
      return;
    }
    if (m.kind === 'video' || /^video/.test(m.mime || '')) {
      if (view !== 'demo:vid:' + m.url) { view = 'demo:vid:' + m.url; app.innerHTML = '<div class="stage"><video id="vid" src="' + esc(m.url) + '" playsinline preload="auto"></video></div>'; }
      var v = document.getElementById('vid');
      if (demo.time != null && Math.abs(v.currentTime - demo.time) > 1.5) { try { v.currentTime = demo.time; } catch (e) {} }
      if (demo.playing) { var p = v.play(); if (p && p.catch) p.catch(function () { v.muted = true; v.play(); }); } else v.pause();
      return;
    }
    view = 'demo:other'; app.innerHTML = '<div class="center"><div class="attn">📎</div><p class="steps">' + esc(m.title) + '</p></div>';
  }

  // ---------------- 👣 Виконуємо разом ----------------
  function alongInfo(d) {
    return '<b>👣 Крок ' + (d.n || '?') + (d.total ? ' з ' + d.total : '') + '</b>' +
      (d.of ? '<span class="al-done">✅ ' + (d.done || 0) + ' з ' + d.of + '</span>' : '');
  }
  function drawAlong(d) {
    if (d.screen) {
      // екран вчителя + рядок з кроком унизу
      if (view !== 'along:screen') {
        view = 'along:screen'; stopRtc();
        app.innerHTML = '<div class="stage"><video id="scr" autoplay playsinline muted></video></div><div class="al-bar" id="alb"></div>';
        if (socket && socket.connected) socket.emit('rtc:want');
      }
      document.getElementById('alb').innerHTML = alongInfo(d) + '<span class="al-t">' + esc(d.text || '') + '</span>';
      return;
    }
    if (view !== 'along:text') { view = 'along:text'; stopRtc(); app.innerHTML = '<div class="al-page"><div class="al-head" id="alh"></div><div class="al-big" id="alt"></div><div class="al-pr"><div id="alp"></div></div></div>'; }
    document.getElementById('alh').innerHTML = esc((st.session.lesson_title || '') + ' · ' + (st.session.class_name || '')) + '<div class="al-k">' + alongInfo(d) + '</div>';
    document.getElementById('alt').textContent = d.text || '';
    document.getElementById('alp').style.width = (d.of ? Math.round((d.done || 0) / d.of * 100) : 0) + '%';
  }

  // ---------------- «Мій екран» (WebRTC від вчителя) ----------------
  function drawScreen() {
    if (view !== 'screen') {
      view = 'screen';
      app.innerHTML = '<div class="stage"><video id="scr" autoplay playsinline muted></video></div><div class="badge">📺 Екран вчителя</div>';
      stopRtc();
      if (socket && socket.connected) socket.emit('rtc:want');
    }
  }
  function stopRtc() { if (pc) { try { pc.close(); } catch (e) {} pc = null; } }
  function onSignal(msg) {
    var from = msg.from, data = msg.data || {};
    if (data.sdp && data.sdp.type === 'offer') {
      stopRtc();
      pc = new RTCPeerConnection(RTC_CFG);
      pc.onicecandidate = function (e) { if (e.candidate) socket.emit('rtc:signal', { to: from, data: { ice: e.candidate } }); };
      pc.ontrack = function (e) { var v = document.getElementById('scr'); if (v) { v.srcObject = e.streams[0]; var p = v.play(); if (p && p.catch) p.catch(function () {}); } };
      pc.setRemoteDescription(data.sdp)
        .then(function () { return pc.createAnswer(); })
        .then(function (a) { return pc.setLocalDescription(a); })
        .then(function () { socket.emit('rtc:signal', { to: from, data: { sdp: pc.localDescription } }); })
        .catch(function () {});
    } else if (data.ice && pc) { pc.addIceCandidate(data.ice).catch(function () {}); }
  }

  // ---------------- Зв'язок у реальному часі ----------------
  function connect() {
    if (socket) return;
    socket = window.io({ auth: { tv: 1 }, transports: ['websocket', 'polling'] });
    socket.on('connect', function () { off.style.display = 'none'; tell('status', 'ok'); load().then(function () { if (view === 'screen' || view === 'along:screen') socket.emit('rtc:want'); }); });
    socket.on('disconnect', function () { off.style.display = 'block'; });
    socket.on('connect_error', function (e) {
      off.style.display = 'block';
      if (e && e.message === 'tv') { socket.close(); socket = null; pairing(); }
    });
    socket.on('tv:refresh', function () { load(); });
    socket.on('tv:unpaired', function () { socket.close(); socket = null; tell('unpaired'); pairing(); });
    socket.on('demo:state', function (d) {
      if (!st || !st.session) return;
      var old = st.session.demo || {};
      if (d && old.material && d.material_id === old.material.id) d.material = old.material;
      st.session.demo = d || {};
      if (mode() === 'demo') { if (!st.session.demo.material && st.session.demo.material_id) load(); else draw(); }
      else if (mode() === 'along') draw();
    });
    socket.on('tv:frame', function (f) { frame = f; if (mode() === 'demo') draw(); });
    socket.on('rtc:signal', onSignal);
  }

  clockTimer = setInterval(tick, 5000);
  setInterval(function () { if (view !== 'pair' && socket && socket.connected) load(); }, 120000); // страховка
  start();
})();
