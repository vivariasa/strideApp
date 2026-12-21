/* ===========================================================================
   STRIDE — history, shared by every interface.
   ---------------------------------------------------------------------------
   One document, injected into whichever UI is up, the same way settings is —
   see stride-settings.js for the reasoning. The five interfaces share no
   palette and no variable names, so this brings its own look, prefixed `hx-`
   and sealed in a shadow root so it can neither inherit a host's styles nor
   leak into them. History looking the same under every skin is the call an OS
   makes, and it is the same call settings already made next door.

   The data is per walker and already kept on the console (see History.kt). This
   screen only reads it: it asks the bridge for one person's whole record and
   does the totalling — this week, month, year, and all time — on the page,
   because the arithmetic is trivial and keeping it here means the Kotlin side
   stays a plain list of walks rather than a reporting layer.

   A walk carries (History.Walk): who, startedAt (ms, 0 when undateable),
   elapsed (s), distance (m), calories, climbM, avgSpeed/maxSpeed (km/h),
   maxIncline (%), avgPulse/maxPulse (bpm), plan. Distances and speeds are
   stored metric and converted here against the units setting, the same split
   the rest of the console uses.
   =========================================================================== */
(function (global) {
  'use strict';

  var host = null;     // the shadow host element on the page
  var shadow = null;    // its shadow root
  var root = null;      // .hx-root inside the shadow
  var open = false;
  var who = '';         // the walker whose history is showing

  function bridge() { return global.Stride; }

  /* ---- data --------------------------------------------------------------- */

  function settings() {
    try { return JSON.parse(bridge().settingsJson()); } catch (e) { return {}; }
  }

  function peopleNames() {
    var p = settings().people;
    if (!p || !p.length) return [];
    return p.map(function (x) { return x.name; });
  }

  function defaultWho() {
    var s = settings();
    if (s.default_walker) return s.default_walker;
    var names = peopleNames();
    return names.length ? names[0] : '';
  }

  function metric() {
    return settings().units !== 'mi';
  }

  function walksFor(name) {
    if (!name) return [];
    try { return JSON.parse(bridge().history(name) || '[]'); }
    catch (e) { return []; }
  }

  /* ---- formatting --------------------------------------------------------- */

  var MI = 1609.344, FT = 3.28084, KMH_MPH = 0.621371;

  function round1(n) { return Math.round(n * 10) / 10; }

  /** Metres to the display unit, as a number (no label). */
  function distVal(m) { return metric() ? m / 1000 : m / MI; }
  function distUnit() { return metric() ? 'km' : 'mi'; }

  function fmtDist(m, dp) {
    var v = distVal(m);
    if (dp === undefined) dp = v >= 100 ? 0 : 1;
    return v.toFixed(dp);
  }

  function fmtClimb(m) {
    return metric() ? Math.round(m) + ' m' : Math.round(m * FT) + ' ft';
  }

  function fmtSpeed(kmh) {
    var v = metric() ? kmh : kmh * KMH_MPH;
    return round1(v) + (metric() ? ' km/h' : ' mph');
  }

  /** Seconds to a compact clock: "8m", "1h 12m", "0m" never shows for a real
   *  walk because History drops anything under three minutes. */
  function fmtDur(secs) {
    var s = Math.round(secs);
    var h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    if (h > 0) return h + 'h ' + (m < 10 ? '0' : '') + m + 'm';
    return m + 'm';
  }

  function fmtDate(ms) {
    if (!ms) return '—';
    var d = new Date(ms);
    var mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()];
    return d.getDate() + ' ' + mon;
  }

  function fmtDateYear(ms) {
    if (!ms) return '';
    return String(new Date(ms).getFullYear());
  }

  /* ---- period boundaries (local time) ------------------------------------- */

  function startOfToday() {
    var d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime();
  }
  function startOfWeek() {
    /* Week starts Monday: the ISO week, and the one a "workouts this week" line
       on the summary already counts against — see History.walksSince uses a
       rolling seven days, but a calendar week is what a person reads "this
       week" as, so the two differ on purpose and this is the calendar one. */
    var d = new Date(); d.setHours(0, 0, 0, 0);
    var day = (d.getDay() + 6) % 7;   // Mon=0 … Sun=6
    d.setDate(d.getDate() - day);
    return d.getTime();
  }
  function startOfMonth() {
    var d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(1); return d.getTime();
  }
  function startOfYear() {
    var d = new Date(); d.setHours(0, 0, 0, 0); d.setMonth(0, 1); return d.getTime();
  }

  function sumDist(walks, since) {
    var t = 0;
    for (var i = 0; i < walks.length; i++) {
      var w = walks[i];
      if (since === undefined || (w.startedAt && w.startedAt >= since)) t += (w.distance || 0);
    }
    return t;
  }

  /** Consecutive calendar days ending today, counting a walk today. Mirrors
   *  History.dayStreak; undated walks carry no day and cannot extend it. */
  function streak(walks) {
    var days = {};
    for (var i = 0; i < walks.length; i++) {
      var ms = walks[i].startedAt;
      if (!ms) continue;
      var d = new Date(ms); d.setHours(0, 0, 0, 0);
      days[Math.floor(d.getTime() / 86400000)] = true;
    }
    var today = Math.floor(startOfToday() / 86400000);
    /* No credit for a streak that does not include today or yesterday — a run
       that ended last week is history, not a streak in progress. */
    if (!days[today] && !days[today - 1]) return 0;
    var day = days[today] ? today : today - 1, n = 0;
    while (days[day]) { n++; day--; }
    return n;
  }

  /* ---- styles ------------------------------------------------------------- */

  var CSS = [
    ':host{all:initial}',
    '*{margin:0;padding:0;box-sizing:border-box}',
    'button{font-family:inherit;outline:none;border:none;background:none;',
    '  -webkit-tap-highlight-color:rgba(0,0,0,0)}',

    '.hx-root{position:absolute;top:0;right:0;bottom:0;left:0;display:flex;',
    '  flex-direction:column;background:#050b1f;color:#eaf0ff;',
    '  font-family:"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;',
    '  user-select:none;-webkit-tap-highlight-color:rgba(0,0,0,0);',
    '  touch-action:manipulation}',
    '.hx-root::before{content:"";position:absolute;top:0;right:0;bottom:0;left:0;',
    '  pointer-events:none;background:radial-gradient(ellipse 900px 520px at 50% 40%,',
    '  rgba(28,58,140,.5) 0%,rgba(10,21,51,.22) 45%,transparent 72%)}',

    /* header: title, person tabs, close */
    '.hx-head{position:relative;z-index:2;flex:none;display:flex;flex-direction:column;',
    '  padding:28px 40px 16px;gap:18px}',
    '.hx-topbar{display:flex;align-items:center;justify-content:space-between;gap:24px}',
    '.hx-title{font-size:38px;font-weight:200;letter-spacing:.02em}',
    '.hx-tabs{display:flex;flex-wrap:wrap;gap:10px}',
    '.hx-tab{height:52px;padding:0 24px;border-radius:26px;background:rgba(30,48,104,.5);',
    '  border:2px solid #1e3068;color:#7f92c4;font-size:19px;font-weight:300}',
    '.hx-tab.hx-on{background:rgba(57,224,255,.16);border-color:#39e0ff;color:#eaf0ff}',
    '.hx-tab.hx-down{transform:scale(.97)}',
    '.hx-close{flex:none;width:150px;height:60px;border-radius:18px;',
    '  background:rgba(57,224,255,.14);border:2px solid #39e0ff;color:#eaf0ff;',
    '  font-size:18px;letter-spacing:.14em}',
    '.hx-close.hx-down{transform:scale(.98)}',

    /* scroll body */
    '.hx-body{position:relative;z-index:2;flex:1;overflow-y:auto;padding:4px 40px 46px;',
    '  -webkit-overflow-scrolling:touch}',
    '.hx-body::-webkit-scrollbar{width:8px}',
    '.hx-body::-webkit-scrollbar-thumb{background:#1e3068;border-radius:4px}',

    /* headline tiles — the four distances the eye comes here for */
    '.hx-tiles{display:flex;gap:16px}',
    '.hx-tile{flex:1;background:rgba(16,28,66,.6);border:1px solid #1e3068;',
    '  border-radius:16px;padding:22px 24px}',
    '.hx-tile .hx-k{font-size:14px;letter-spacing:.18em;text-transform:uppercase;color:#6b7db5}',
    '.hx-tile .hx-v{margin-top:12px;font-size:46px;font-weight:200;line-height:1}',
    '.hx-tile .hx-u{font-size:20px;color:#7f92c4;margin-left:8px;font-weight:300}',
    '.hx-tile.hx-lead .hx-v{color:#39e0ff}',

    /* secondary stat strip */
    '.hx-strip{display:flex;gap:16px;margin-top:16px}',
    '.hx-stat{flex:1;background:rgba(16,28,66,.35);border:1px solid rgba(30,48,104,.7);',
    '  border-radius:14px;padding:16px 20px}',
    '.hx-stat .hx-k{font-size:13px;letter-spacing:.16em;text-transform:uppercase;color:#6b7db5}',
    '.hx-stat .hx-v{margin-top:8px;font-size:27px;font-weight:200}',
    '.hx-stat .hx-u{font-size:15px;color:#7f92c4;margin-left:5px;font-weight:300}',

    /* trend */
    '.hx-sect{margin-top:30px;font-size:13px;letter-spacing:.2em;text-transform:uppercase;',
    '  color:#44548a}',
    '.hx-trend{margin-top:14px;height:120px;display:flex;align-items:flex-end;gap:6px;',
    '  background:rgba(16,28,66,.3);border:1px solid rgba(30,48,104,.6);border-radius:14px;',
    '  padding:14px 16px}',
    '.hx-bar{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:flex-end;',
    '  height:100%}',
    '.hx-bar i{display:block;width:100%;background:#2b63c9;border-radius:4px 4px 0 0;min-height:3px}',
    '.hx-bar.hx-last i{background:#39e0ff}',
    '.hx-bar b{display:block;text-align:center;font-size:11px;font-weight:300;color:#6b7db5;',
    '  margin-top:6px;white-space:nowrap;overflow:hidden}',

    /* list */
    '.hx-list{margin-top:14px}',
    '.hx-item{display:flex;align-items:center;gap:18px;padding:16px 4px;',
    '  border-bottom:1px solid rgba(30,48,104,.55)}',
    '.hx-item:last-child{border-bottom:none}',
    '.hx-when{flex:none;width:118px}',
    '.hx-when .hx-d{font-size:21px;font-weight:300}',
    '.hx-when .hx-y{font-size:13px;color:#6b7db5;margin-top:2px}',
    '.hx-plan{flex:1;min-width:0;font-size:17px;color:#9fb0dd;font-weight:300;',
    '  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.hx-figs{flex:none;display:flex;gap:28px;text-align:right}',
    '.hx-fig .hx-fv{font-size:21px;font-weight:300}',
    '.hx-fig .hx-fk{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#56669c;',
    '  margin-top:3px}',

    /* empty */
    '.hx-empty{margin-top:70px;text-align:center;color:#7f92c4}',
    '.hx-empty .hx-big{font-size:28px;font-weight:200;color:#9fb0dd}',
    '.hx-empty p{margin-top:14px;font-size:18px;font-weight:300;line-height:1.5;',
    '  max-width:620px;margin-left:auto;margin-right:auto}',
  ].join('');

  /* ---- build -------------------------------------------------------------- */

  function tap(el, fn) {
    if (!el) return;
    var fired = false;
    el.addEventListener('touchstart', function () {
      el.classList.add('hx-down');
    }, { passive: true });
    function up() { el.classList.remove('hx-down'); }
    el.addEventListener('touchend', function (e) {
      up(); fired = true; e.preventDefault(); fn();
      setTimeout(function () { fired = false; }, 400);
    });
    el.addEventListener('touchcancel', up);
    el.addEventListener('click', function () { if (!fired) fn(); });
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function tile(k, meters, lead) {
    var t = el('div', 'hx-tile' + (lead ? ' hx-lead' : ''));
    t.appendChild(el('div', 'hx-k', k));
    var v = el('div', 'hx-v');
    v.appendChild(document.createTextNode(fmtDist(meters)));
    v.appendChild(el('span', 'hx-u', distUnit()));
    t.appendChild(v);
    return t;
  }

  function stat(k, valueText, unit) {
    var s = el('div', 'hx-stat');
    s.appendChild(el('div', 'hx-k', k));
    var v = el('div', 'hx-v');
    v.appendChild(document.createTextNode(valueText));
    if (unit) v.appendChild(el('span', 'hx-u', unit));
    s.appendChild(v);
    return s;
  }

  function trend(walks) {
    /* Newest-first from the bridge; take the most recent 14 and show them
       oldest-to-newest so the line reads left to right like a calendar. */
    var recent = walks.slice(0, 14).reverse();
    var wrap = el('div', 'hx-trend');
    var max = 1;
    recent.forEach(function (w) { max = Math.max(max, w.distance || 0); });
    recent.forEach(function (w, i) {
      var bar = el('div', 'hx-bar' + (i === recent.length - 1 ? ' hx-last' : ''));
      var fill = el('i');
      fill.style.height = Math.round(((w.distance || 0) / max) * 100) + '%';
      bar.appendChild(fill);
      bar.appendChild(el('b', null, fmtDist(w.distance, 0)));
      wrap.appendChild(bar);
    });
    return wrap;
  }

  function item(w) {
    var row = el('div', 'hx-item');
    var when = el('div', 'hx-when');
    when.appendChild(el('div', 'hx-d', fmtDate(w.startedAt)));
    when.appendChild(el('div', 'hx-y', fmtDateYear(w.startedAt)));
    row.appendChild(when);
    row.appendChild(el('div', 'hx-plan', w.plan && w.plan.length ? w.plan : 'Walk'));

    var figs = el('div', 'hx-figs');
    function fig(valueText, k) {
      var f = el('div', 'hx-fig');
      f.appendChild(el('div', 'hx-fv', valueText));
      f.appendChild(el('div', 'hx-fk', k));
      figs.appendChild(f);
    }
    fig(fmtDist(w.distance) + ' ' + distUnit(), 'dist');
    fig(fmtDur(w.elapsed), 'time');
    fig(fmtClimb(w.climbM || 0), 'climb');
    if (w.avgPulse) fig(w.avgPulse + '', 'avg hr');
    row.appendChild(figs);
    return row;
  }

  function render() {
    root.innerHTML = '';

    /* header: title and CLOSE on top, the people on their own row under them so
       a household of five is a row of tabs rather than a crush against CLOSE. */
    var head = el('div', 'hx-head');
    var topbar = el('div', 'hx-topbar');
    topbar.appendChild(el('div', 'hx-title', 'History'));
    var close = el('button', 'hx-close', 'CLOSE');
    tap(close, api.close);
    topbar.appendChild(close);
    head.appendChild(topbar);

    var names = peopleNames();
    if (names.length) {
      var tabs = el('div', 'hx-tabs');
      names.forEach(function (name) {
        var t = el('button', 'hx-tab' + (name === who ? ' hx-on' : ''), name);
        tap(t, function () { who = name; render(); });
        tabs.appendChild(t);
      });
      head.appendChild(tabs);
    }
    root.appendChild(head);

    /* body */
    var body = el('div', 'hx-body');
    var walks = walksFor(who);

    if (!walks.length) {
      var empty = el('div', 'hx-empty');
      empty.appendChild(el('div', 'hx-big',
        who ? 'No walks recorded yet for ' + who : 'No history yet'));
      var p = el('p', null,
        who
          ? 'Finished walks of at least a few minutes are kept here, per person. '
            + 'Walk with ' + who + ' selected on the welcome screen and it will show up.'
          : 'Add someone on the welcome screen, then their finished walks are kept '
            + 'here. Guest walks are not recorded.');
      empty.appendChild(p);
      body.appendChild(empty);
      root.appendChild(body);
      return;
    }

    /* the four distances */
    var tiles = el('div', 'hx-tiles');
    tiles.appendChild(tile('This week', sumDist(walks, startOfWeek())));
    tiles.appendChild(tile('This month', sumDist(walks, startOfMonth())));
    tiles.appendChild(tile('This year', sumDist(walks, startOfYear())));
    tiles.appendChild(tile('All time', sumDist(walks), true));
    body.appendChild(tiles);

    /* the supporting totals */
    var strip = el('div', 'hx-strip');
    var totalSecs = walks.reduce(function (a, w) { return a + (w.elapsed || 0); }, 0);
    var totalClimb = walks.reduce(function (a, w) { return a + (w.climbM || 0); }, 0);
    strip.appendChild(stat('Walks', String(walks.length)));
    strip.appendChild(stat('Total time', fmtDur(totalSecs)));
    strip.appendChild(stat('Total climb', fmtClimb(totalClimb)));
    var st = streak(walks);
    strip.appendChild(stat('Streak', st ? String(st) : '0', st === 1 ? 'day' : 'days'));
    body.appendChild(strip);

    /* trend */
    body.appendChild(el('div', 'hx-sect', 'Recent distance'));
    body.appendChild(trend(walks));

    /* list */
    body.appendChild(el('div', 'hx-sect', 'Every walk'));
    var list = el('div', 'hx-list');
    walks.forEach(function (w) { list.appendChild(item(w)); });
    body.appendChild(list);

    root.appendChild(body);
  }

  /* ---- mount / api -------------------------------------------------------- */

  function mount() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'stride-history-host';
    /* position:fixed with longhand offsets, matching the settings overlay. Not
       `inset:0`: the console's WebView (Chromium 83-era) does not support the
       shorthand, so the host would get no box and collapse to its header — and
       not `position:absolute`, which would anchor to whatever positioned parent
       the host landed in rather than the viewport. z-index above settings' 9000
       so neither can ever be trapped under the other. */
    host.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;' +
                         'z-index:9001;display:none';
    document.body.appendChild(host);
    shadow = host.attachShadow ? host.attachShadow({ mode: 'open' })
                               : host;   // ancient fallback: no isolation, still works
    var style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);
    root = document.createElement('div');
    root.className = 'hx-root';
    shadow.appendChild(root);
  }

  var api = {
    open: function (name) {
      mount();
      who = name || defaultWho();
      render();
      host.style.display = 'block';
      open = true;
    },
    close: function () {
      if (host) host.style.display = 'none';
      open = false;
      try {
        document.dispatchEvent(new CustomEvent('stride-history-closed'));
      } catch (e) {}
    },
    isOpen: function () { return open; },
  };

  global.STRIDE_HISTORY = api;
})(this);
