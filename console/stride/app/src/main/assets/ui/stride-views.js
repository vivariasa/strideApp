/* ===========================================================================
   STRIDE — in-run data views, shared by every interface.
   ---------------------------------------------------------------------------
   A deck of extra screens you can bring up WHILE walking or running, without
   leaving the workout. The theme you chose in Settings is still screen one;
   this adds the data a theme has no room for — splits, live graphs, heart-rate
   zones, a single huge number, and an everything-grid — and lets you swipe
   between them.

   Like settings and history (see stride-settings.js / stride-history.js) this
   is ONE document injected into whichever UI is up, sealed in a shadow root so
   it neither inherits a theme's styles nor leaks into them. Everything is
   prefixed `sv-`. The five themes share no palette, and a data screen that
   looked different under each skin would be five screens to maintain and read;
   this looks the same under all of them, the call an OS makes.

   HOW IT GETS ITS DATA — the important part. Kotlin calls window.render(state)
   at ~5 Hz with the raw snapshot (see Session.toJson): speed, incline,
   distance, elapsed, calories, pulse, avg/max of each, hrMax, zoneSecs, who,
   plan, segment… everything these screens need is already in that frame. So
   this module wraps window.render after the theme has defined it (on
   DOMContentLoaded), lets the theme draw as always, and then feeds the same
   frame here. Splits and graphs are computed on the page from the stream of
   frames — the console keeps only an end-of-run summary (History.Walk), and a
   live split table is a page concern, not a reason to grow the Kotlin side.

   Belt control from here mirrors the theme buttons exactly (Stride.speed /
   incline / pause / resume), so a pace change on this screen is the same change
   the theme would have made. There is deliberately no STOP here: ending a walk
   is the theme's job, with its own confirm and the summary that follows, and
   LIVE is always one tap away in the header.
   =========================================================================== */
(function (global) {
  'use strict';

  var host = null, shadow = null, root = null;
  var open = false;
  var handle = null;            // the "DATA" pill shown on the live screen

  var VIEWS = ['focus', 'splits', 'trend', 'zones', 'grid', 'board'];
  var TITLES = {
    focus:  'Focus',
    splits: 'Splits',
    trend:  'Trends',
    zones:  'Heart-rate zones',
    grid:   'Everything',
    board:  'Family'
  };
  var view = 'splits';          // where the deck opens; splits is what was asked for
  var FOCUS_METRICS = ['pace', 'distance', 'time', 'hr', 'incline', 'calories'];
  var focusMetric = 'pace';

  /* live data ---------------------------------------------------------------- */
  var cur = null;               // last raw snapshot
  var samples = [];             // { t, dist, spd, hr, incl } — t is elapsed s
  var runKey = '';              // identity of the current run; a change resets
  var prevMode = '';
  var lastSampleT = -999;
  var lastDist = 0;
  var SAMPLE_EVERY = 2;         // seconds between stored samples
  var MAX_SAMPLES = 2400;       // ~80 min at 2 s; graphs downsample anyway

  /* one-lap greeting + live overtakes, both cast to the TV (castGreeting / castPass).
     Captured once at the start of each run from the console's own family history. */
  var RUN_KPH = 7.0;            // avg pace at/above here reads as a run, below a walk — matches LiftTracker
  var greetSent = false;        // the hello card fires once per run
  var myName = '';              // current walker; '' for a guest / unknown profile (both features off)
  var myBaseWeek = 0;           // my distance this week BEFORE this run (metres)
  var othersWeek = null;        // { name: metres this week }, everyone else, fixed at run start
  var passGap = null;           // { name: metres I still need to cover to overtake them }

  var paintAt = 0;
  var boardShown = false;       // the Family board renders once per entry, not per frame

  function B() { return global.Stride; }                 // Kotlin bridge
  function S() { return global.STRIDE || {}; }           // core helpers

  /* ---- units / formatting (reuse core, with browser fallbacks) ------------ */

  var MI_M = 1609.344;

  function isMi()   { try { return !!S().mi(); } catch (e) { return false; } }
  function dUnit()  { return isMi() ? 'mi' : 'km'; }
  function sUnit()  { try { return S().spdUnit(); } catch (e) { return isMi() ? 'mph' : 'km/h'; } }
  function splitLen() { return isMi() ? MI_M : 1000; }

  function spdText(kph, dp) {
    try { return S().spd(kph, dp); } catch (e) { return (kph || 0).toFixed(dp == null ? 1 : dp); }
  }
  function mmss(s) {
    try { return S().mmss(s); } catch (e) {
      s = Math.max(0, Math.round(s || 0));
      var m = Math.floor(s / 60), x = s % 60; return m + ':' + (x < 10 ? '0' : '') + x;
    }
  }
  function distVal(m) { return isMi() ? (m || 0) / MI_M : (m || 0) / 1000; }
  function distText(m, dp) {
    var v = distVal(m); if (dp == null) dp = v >= 100 ? 1 : 2; return v.toFixed(dp);
  }
  /** Pace as mm:ss per unit from a speed in km/h; '—' when stopped. */
  function paceText(kph) {
    if (!kph || kph < 0.3) return '—';
    var secPerUnit = (isMi() ? MI_M : 1000) / (kph * 1000 / 3600);
    return mmss(secPerUnit);
  }
  function inclText(pct) { return (pct || 0).toFixed(1); }

  /* ---- heart-rate zones ---------------------------------------------------- */

  var ZONES = (S().ZONES && S().ZONES.length) ? S().ZONES : [
    { key: 'z0', name: 'Resting',    from: 0.00, colour: '#3a4348' },
    { key: 'z1', name: 'Very light', from: 0.50, colour: '#5aa9c8' },
    { key: 'z2', name: 'Light',      from: 0.60, colour: '#5fc08a' },
    { key: 'z3', name: 'Moderate',   from: 0.70, colour: '#e0c264' },
    { key: 'z4', name: 'Hard',       from: 0.80, colour: '#e08a4a' },
    { key: 'z5', name: 'Maximum',    from: 0.90, colour: '#d75d5d' }
  ];

  function zoneFor(pulse, hrMax) {
    if (!pulse || !hrMax) return 0;
    var frac = pulse / hrMax, z = 0;
    for (var i = 1; i < ZONES.length; i++) if (frac >= ZONES[i].from) z = i;
    return z;
  }

  /* ---- lifecycle / ingest -------------------------------------------------- */

  function activeMode(m) {
    return m === 'running' || m === 'warmup' || m === 'cooldown' || m === 'paused';
  }

  function resetRun(s) {
    samples = [];
    lastSampleT = -999;
    lastDist = 0;
    captureStandings(s);       // freeze the family's weekly standings for this run's cards
  }

  /** Called with every raw frame, after the theme has drawn it. */
  function ingest(s) {
    if (!s) return;
    cur = s;
    var mode = (s.mode || 'welcome').toLowerCase();
    var dist = +s.distance || 0;
    var t = +s.elapsed || 0;

    /* A fresh run: coming into warm-up/running from a resting screen, the walker
       changed, or the odometer fell back to zero (a new session on the board). */
    var key = (s.whoId || s.who || '') + '|' + (s.plan || '');
    var startedFresh = (!activeMode(prevMode) && (mode === 'warmup' || mode === 'running'));
    if (startedFresh || key !== runKey || dist < lastDist - 5) {
      runKey = key;
      resetRun(s);
    }
    lastDist = dist;
    prevMode = mode;

    /* Store a sample on a fixed cadence while the belt is doing something. We
       store even when paused-at-the-same-spot is false by gating on time moving;
       a paused walk has a frozen `elapsed`, so it simply stops adding points. */
    if (activeMode(mode) && t >= lastSampleT + SAMPLE_EVERY) {
      lastSampleT = t;
      samples.push({
        t: t, dist: dist,
        spd: +s.speed || 0,
        hr: +s.pulse || 0,
        incl: +s.incline || 0
      });
      if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES);
    }

    /* Fire the quarter-lap greeting and any overtake cards to the TV. Runs every
       frame while a run is live, whether or not the data deck is open — these
       cards show over Netflix, not on the console. */
    if (activeMode(mode)) checkCards(dist);

    /* Show the handle only on a live screen; never over Settings or History. */
    var overlayUp = overlaysOpen();
    showHandle(activeMode(mode) && !overlayUp);

    if (open) {
      if (!activeMode(mode)) { api.close(); return; }   // run ended — step aside
      var now = Date.now();
      if (view === 'focus' || now - paintAt > 320) { paintAt = now; paint(); }
    }
  }

  function overlaysOpen() {
    try { if (global.STRIDE_SETTINGS && STRIDE_SETTINGS.isOpen()) return true; } catch (e) {}
    try { if (global.STRIDE_HISTORY && STRIDE_HISTORY.isOpen()) return true; } catch (e) {}
    return false;
  }

  /* ---- splits (computed from the sample stream) ---------------------------- */

  function computeSplits() {
    var len = splitLen();
    var out = [];
    if (samples.length < 2) return { done: out, cur: null };

    var winStartT = samples[0].t;
    var hrSum = 0, hrN = 0, inSum = 0, inN = 0;
    var prev = samples[0];

    for (var i = 1; i < samples.length; i++) {
      var s = samples[i];
      if (s.hr > 0) { hrSum += s.hr; hrN++; }
      inSum += s.incl; inN++;

      /* Close every boundary crossed between prev and s (sparse sampling could in
         principle cross two; the loop handles it, interpolating each). */
      while (s.dist >= (out.length + 1) * len) {
        var bDist = (out.length + 1) * len;
        var span = s.dist - prev.dist;
        var f = span > 1e-6 ? (bDist - prev.dist) / span : 1;
        var bT = prev.t + f * (s.t - prev.t);
        out.push({
          n: out.length + 1,
          secs: bT - winStartT,
          hr: hrN ? Math.round(hrSum / hrN) : 0,
          incl: inN ? inSum / inN : 0
        });
        winStartT = bT; hrSum = 0; hrN = 0; inSum = 0; inN = 0;
      }
      prev = s;
    }

    /* The partial split in progress: distance past the last boundary, and how
       long it has taken so far. */
    var last = samples[samples.length - 1];
    var doneDist = out.length * len;
    var partialDist = last.dist - doneDist;
    var partial = null;
    if (partialDist > 1) {
      partial = {
        n: out.length + 1,
        dist: partialDist,
        frac: partialDist / len,
        secs: last.t - winStartT,
        hr: hrN ? Math.round(hrSum / hrN) : (last.hr || 0),
        incl: inN ? inSum / inN : last.incl
      };
    }
    return { done: out, cur: partial };
  }

  /* ---- small DOM helpers --------------------------------------------------- */

  function esc(x) {
    return String(x == null ? '' : x)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* ---- styles -------------------------------------------------------------- */

  var CSS = [
    ':host{all:initial}',
    '*{margin:0;padding:0;box-sizing:border-box}',
    'button{font-family:inherit;outline:none;border:none;background:none;',
    '  -webkit-tap-highlight-color:rgba(0,0,0,0)}',

    '.sv-root{position:absolute;top:0;right:0;bottom:0;left:0;display:flex;',
    '  flex-direction:column;background:#060a16;color:#eaf0ff;',
    '  font-family:"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;',
    '  user-select:none;-webkit-tap-highlight-color:rgba(0,0,0,0);touch-action:manipulation}',
    '.sv-root::before{content:"";position:absolute;top:0;right:0;bottom:0;left:0;',
    '  pointer-events:none;background:radial-gradient(ellipse 900px 520px at 50% 36%,',
    '  rgba(30,70,150,.42) 0%,rgba(10,20,46,.2) 46%,transparent 72%)}',

    /* header */
    '.sv-head{position:relative;z-index:2;flex:none;display:flex;align-items:center;',
    '  justify-content:space-between;gap:20px;padding:22px 34px 14px}',
    '.sv-live{flex:none;height:58px;padding:0 26px;border-radius:16px;',
    '  background:rgba(57,224,255,.14);border:2px solid #39e0ff;color:#eaf0ff;',
    '  font-size:18px;letter-spacing:.12em;display:flex;align-items:center;gap:10px}',
    '.sv-live.sv-down{transform:scale(.97)}',
    '.sv-ttl{flex:1;text-align:center;font-size:26px;font-weight:200;letter-spacing:.04em;',
    '  color:#dbe6ff}',
    '.sv-dots{flex:none;display:flex;gap:11px;align-items:center}',
    '.sv-dot{width:12px;height:12px;border-radius:50%;background:rgba(120,140,190,.4);',
    '  border:none;padding:0}',
    '.sv-dot.sv-on{background:#39e0ff;box-shadow:0 0 10px rgba(57,224,255,.6)}',

    /* deck */
    '.sv-deck{position:relative;z-index:2;flex:1;overflow:hidden;padding:2px 34px 8px}',
    '.sv-panel{position:absolute;top:2px;right:34px;bottom:8px;left:34px;overflow:hidden}',
    '.sv-scroll{position:absolute;top:0;right:0;bottom:0;left:0;overflow-y:auto;',
    '  -webkit-overflow-scrolling:touch}',
    '.sv-scroll::-webkit-scrollbar{width:8px}',
    '.sv-scroll::-webkit-scrollbar-thumb{background:#223058;border-radius:4px}',

    /* focus */
    '.sv-focus{position:absolute;top:0;right:0;bottom:0;left:0;display:flex;',
    '  flex-direction:column;align-items:center;justify-content:center;text-align:center}',
    '.sv-focus .sv-k{font-size:20px;letter-spacing:.22em;text-transform:uppercase;color:#6f82bd}',
    '.sv-focus .sv-v{font-size:180px;font-weight:100;line-height:.92;margin:6px 0;',
    '  color:#eaf2ff;font-variant-numeric:tabular-nums}',
    '.sv-focus .sv-u{font-size:40px;font-weight:200;color:#8fa0d4}',
    '.sv-focus .sv-sub{margin-top:26px;font-size:22px;font-weight:300;color:#7f92c4}',
    '.sv-focus .sv-hint{position:absolute;bottom:4px;left:0;right:0;font-size:14px;',
    '  letter-spacing:.14em;text-transform:uppercase;color:#44548a}',

    /* grid */
    '.sv-grid{display:flex;flex-wrap:wrap;gap:16px}',
    '.sv-cell{flex:1 1 30%;min-width:210px;background:rgba(16,28,66,.55);',
    '  border:1px solid #1e3068;border-radius:16px;padding:20px 22px}',
    '.sv-cell .sv-k{font-size:14px;letter-spacing:.16em;text-transform:uppercase;color:#6b7db5}',
    '.sv-cell .sv-v{margin-top:10px;font-size:52px;font-weight:200;line-height:1;',
    '  font-variant-numeric:tabular-nums}',
    '.sv-cell .sv-u{font-size:19px;color:#8fa0d4;margin-left:7px;font-weight:300}',

    /* splits */
    '.sv-splits{width:100%;border-collapse:collapse}',
    '.sv-splits th{font-size:13px;letter-spacing:.14em;text-transform:uppercase;',
    '  color:#56669c;font-weight:400;text-align:right;padding:0 10px 12px}',
    '.sv-splits th:first-child{text-align:left}',
    '.sv-splits td{font-size:26px;font-weight:200;color:#dbe6ff;text-align:right;',
    '  padding:14px 10px;border-top:1px solid rgba(30,48,104,.55);',
    '  font-variant-numeric:tabular-nums}',
    '.sv-splits td:first-child{text-align:left;color:#8fa0d4;font-size:20px}',
    '.sv-splits tr.sv-best td{color:#6ff0c0}',
    '.sv-splits tr.sv-now td{color:#39e0ff}',
    '.sv-bar{position:relative;height:6px;border-radius:3px;background:rgba(30,48,104,.7);',
    '  margin-top:10px;overflow:hidden}',
    '.sv-bar i{position:absolute;top:0;left:0;bottom:0;background:#39e0ff;border-radius:3px}',
    '.sv-note{margin-top:16px;font-size:16px;font-weight:300;color:#7f92c4;text-align:center}',

    /* trend charts */
    '.sv-chart{background:rgba(16,28,66,.4);border:1px solid rgba(30,48,104,.7);',
    '  border-radius:16px;padding:16px 18px;margin-bottom:16px}',
    '.sv-chart .sv-ch-h{display:flex;justify-content:space-between;align-items:baseline;',
    '  margin-bottom:8px}',
    '.sv-chart .sv-ch-k{font-size:14px;letter-spacing:.16em;text-transform:uppercase;color:#6b7db5}',
    '.sv-chart .sv-ch-v{font-size:22px;font-weight:200;color:#dbe6ff}',
    '.sv-chart svg{display:block;width:100%;height:120px}',

    /* zones */
    '.sv-znow{display:flex;align-items:center;gap:24px;background:rgba(16,28,66,.5);',
    '  border:1px solid #1e3068;border-radius:16px;padding:22px 26px;margin-bottom:20px}',
    '.sv-znow .sv-zbadge{flex:none;width:92px;height:92px;border-radius:50%;',
    '  display:flex;align-items:center;justify-content:center;font-size:34px;font-weight:300;',
    '  color:#060a16}',
    '.sv-znow .sv-zmeta{flex:1}',
    '.sv-znow .sv-zname{font-size:30px;font-weight:200}',
    '.sv-znow .sv-zsub{margin-top:6px;font-size:18px;color:#8fa0d4;font-weight:300}',
    '.sv-znow .sv-zbpm{flex:none;text-align:right}',
    '.sv-znow .sv-zbpm b{font-size:58px;font-weight:100;font-variant-numeric:tabular-nums}',
    '.sv-znow .sv-zbpm span{display:block;font-size:14px;letter-spacing:.14em;',
    '  text-transform:uppercase;color:#6b7db5;margin-top:2px}',
    '.sv-zrow{display:flex;align-items:center;gap:16px;margin-top:14px}',
    '.sv-zrow .sv-zl{flex:none;width:120px;font-size:17px;color:#9fb0dd;font-weight:300}',
    '.sv-zrow .sv-ztrack{flex:1;height:22px;border-radius:11px;background:rgba(30,48,104,.55);',
    '  overflow:hidden}',
    '.sv-zrow .sv-ztrack i{display:block;height:100%;border-radius:11px}',
    '.sv-zrow .sv-zt{flex:none;width:78px;text-align:right;font-size:18px;font-weight:300;',
    '  color:#dbe6ff;font-variant-numeric:tabular-nums}',

    /* controls */
    '.sv-ctl{position:relative;z-index:2;flex:none;display:flex;flex-direction:column;',
    '  gap:10px;padding:10px 34px 24px}',
    '.sv-read{text-align:center;font-size:17px;letter-spacing:.06em;color:#8fa0d4;',
    '  font-weight:300}',
    '.sv-read b{color:#eaf2ff;font-weight:400}',
    '.sv-btns{display:flex;gap:14px;align-items:stretch}',
    '.sv-cbtn{flex:1;height:68px;border-radius:18px;background:rgba(20,34,78,.7);',
    '  border:2px solid #243a74;color:#eaf0ff;font-size:22px;font-weight:300;',
    '  display:flex;align-items:center;justify-content:center;gap:8px}',
    '.sv-cbtn small{font-size:14px;color:#8fa0d4;letter-spacing:.1em}',
    '.sv-cbtn.sv-down{transform:scale(.97)}',
    '.sv-cbtn.sv-wide{flex:1.5}',
    '.sv-cbtn.sv-go{background:rgba(57,224,255,.16);border-color:#39e0ff}',
    '.sv-cbtn.sv-muted{opacity:.4}',

    /* family leaderboard */
    '.sv-lb{display:flex;flex-direction:column;gap:12px}',
    '.sv-lbrow{display:flex;align-items:center;gap:18px;background:rgba(16,28,66,.5);',
    '  border:1px solid #1e3068;border-radius:16px;padding:18px 22px}',
    '.sv-lbrow.sv-lbyou{border-color:#39e0ff;background:rgba(57,224,255,.1)}',
    '.sv-lbrank{flex:none;width:44px;text-align:center;font-size:30px;font-weight:200;',
    '  color:#6f82bd;font-variant-numeric:tabular-nums}',
    '.sv-lbrow.sv-lbyou .sv-lbrank{color:#39e0ff}',
    '.sv-lbname{flex:1;font-size:28px;font-weight:300;color:#eaf2ff}',
    '.sv-lbname small{font-size:15px;letter-spacing:.14em;text-transform:uppercase;',
    '  color:#39e0ff;margin-left:8px}',
    '.sv-lbdist{flex:none;font-size:30px;font-weight:200;color:#dbe6ff;',
    '  font-variant-numeric:tabular-nums}',
    '.sv-lbdist small{font-size:17px;color:#8fa0d4;font-weight:300;margin-left:4px}',
    '.sv-tv{margin-top:20px;width:100%;height:74px;font-size:24px;letter-spacing:.06em}',
    '.sv-tv.sv-sent{color:#6ff0c0;border-color:#6ff0c0;background:rgba(111,240,192,.14)}',

    /* handle pill on the live screen */
  ].join('');

  /* ---- views --------------------------------------------------------------- */

  function viewFocus() {
    var s = cur || {};
    var m = focusMetric, big = '—', unit = '', sub = '', label = m;
    if (m === 'pace')      { label = 'Pace';     big = paceText(s.speed); unit = '/' + dUnit(); sub = 'speed ' + spdText(s.speed) + ' ' + sUnit(); }
    else if (m === 'distance') { label = 'Distance'; big = distText(s.distance); unit = dUnit(); sub = mmss(s.elapsed) + ' elapsed'; }
    else if (m === 'time') { label = 'Time';     big = mmss(s.elapsed); unit = ''; sub = distText(s.distance) + ' ' + dUnit(); }
    else if (m === 'hr')   { label = 'Heart rate'; big = s.pulse ? String(s.pulse) : '—'; unit = 'bpm'; sub = s.avgPulse ? ('avg ' + s.avgPulse + ' · max ' + (s.maxPulse || s.pulse)) : 'no strap'; }
    else if (m === 'incline') { label = 'Incline'; big = inclText(s.incline); unit = '%'; sub = 'max ' + inclText(s.maxIncline); }
    else if (m === 'calories') { label = 'Calories'; big = String(Math.round(s.calories || 0)); unit = 'kcal'; sub = mmss(s.elapsed) + ' elapsed'; }
    return '<div class="sv-focus">' +
      '<div class="sv-k">' + label + '</div>' +
      '<div class="sv-v">' + esc(big) + '</div>' +
      (unit ? '<div class="sv-u">' + esc(unit) + '</div>' : '') +
      '<div class="sv-sub">' + esc(sub) + '</div>' +
      '<div class="sv-hint">tap to change metric</div>' +
    '</div>';
  }

  function viewGrid() {
    var s = cur || {};
    function cell(k, v, u) {
      return '<div class="sv-cell"><div class="sv-k">' + k + '</div>' +
        '<div class="sv-v">' + esc(v) + (u ? '<span class="sv-u">' + esc(u) + '</span>' : '') +
        '</div></div>';
    }
    var sp = computeSplits();
    return '<div class="sv-grid">' +
      cell('Distance', distText(s.distance), dUnit()) +
      cell('Time', mmss(s.elapsed)) +
      cell('Pace', paceText(s.speed), '/' + dUnit()) +
      cell('Speed', spdText(s.speed), sUnit()) +
      cell('Heart rate', s.pulse ? s.pulse : '—', s.pulse ? 'bpm' : '') +
      cell('Avg HR', s.avgPulse ? s.avgPulse : '—', s.avgPulse ? 'bpm' : '') +
      cell('Incline', inclText(s.incline), '%') +
      cell('Calories', Math.round(s.calories || 0), 'kcal') +
      cell('Splits', String(sp.done.length)) +
    '</div>';
  }

  function viewSplits() {
    var sp = computeSplits();
    if (!sp.done.length && !sp.cur) {
      return '<div class="sv-note">Splits appear here as you pass each ' + dUnit() +
        '. Keep going — the first one lands at ' + (isMi() ? '1 mile' : '1 km') + '.</div>';
    }
    var fastest = Infinity;
    sp.done.forEach(function (r) { if (r.secs < fastest) fastest = r.secs; });

    var rows = '';
    sp.done.forEach(function (r) {
      var cls = (r.secs === fastest && sp.done.length > 1) ? ' class="sv-best"' : '';
      rows += '<tr' + cls + '><td>' + (isMi() ? r.n + ' mi' : r.n + ' km') + '</td>' +
        '<td>' + mmss(r.secs) + '</td>' +
        '<td>' + (r.hr ? r.hr : '—') + '</td>' +
        '<td>' + inclText(r.incl) + '%</td></tr>';
    });
    if (sp.cur) {
      var proj = sp.cur.frac > 0.02 ? (sp.cur.secs / sp.cur.frac) : 0;
      rows += '<tr class="sv-now"><td>' + (isMi() ? sp.cur.n + ' mi' : sp.cur.n + ' km') +
        '<div class="sv-bar"><i style="width:' + Math.round(Math.min(1, sp.cur.frac) * 100) + '%"></i></div></td>' +
        '<td>' + mmss(sp.cur.secs) + (proj ? '<br><small style="font-size:13px;color:#56669c">~' + mmss(proj) + '</small>' : '') + '</td>' +
        '<td>' + (sp.cur.hr ? sp.cur.hr : '—') + '</td>' +
        '<td>' + inclText(sp.cur.incl) + '%</td></tr>';
    }
    return '<div class="sv-scroll"><table class="sv-splits">' +
      '<thead><tr><th>Split</th><th>Time</th><th>HR</th><th>Incl</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  function sparkline(series, opts) {
    /* series: array of numbers already downsampled; draws a filled polyline. */
    opts = opts || {};
    var W = 600, H = 120, pad = 6;
    if (!series.length) return '<svg viewBox="0 0 ' + W + ' ' + H + '"></svg>';
    var min = opts.min != null ? opts.min : Math.min.apply(null, series);
    var max = opts.max != null ? opts.max : Math.max.apply(null, series);
    if (max - min < 1e-6) { max = min + 1; }
    var n = series.length;
    var pts = [];
    for (var i = 0; i < n; i++) {
      var x = pad + (n === 1 ? 0 : (i / (n - 1)) * (W - 2 * pad));
      var y = pad + (1 - (series[i] - min) / (max - min)) * (H - 2 * pad);
      pts.push(x.toFixed(1) + ',' + y.toFixed(1));
    }
    var colour = opts.colour || '#39e0ff';
    var area = 'M' + pad + ',' + (H - pad) + ' L' + pts.join(' L') + ' L' + (W - pad) + ',' + (H - pad) + ' Z';
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
      '<path d="' + area + '" fill="' + colour + '" opacity="0.14"></path>' +
      '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + colour +
      '" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"></polyline>' +
    '</svg>';
  }

  function downsample(arr, target) {
    if (arr.length <= target) return arr.slice();
    var out = [], step = arr.length / target;
    for (var i = 0; i < target; i++) out.push(arr[Math.floor(i * step)]);
    return out;
  }

  function viewTrend() {
    if (samples.length < 2) {
      return '<div class="sv-note">Live graphs build as you go — a few moments in, ' +
        'your pace, heart rate and incline over the whole run will chart here.</div>';
    }
    var s = cur || {};
    var pts = downsample(samples, 120);
    var spd = pts.map(function (p) { return p.spd; });
    var hr  = pts.map(function (p) { return p.hr; });
    var inc = pts.map(function (p) { return p.incl; });
    var hasHr = hr.some(function (v) { return v > 0; });

    var html = '';
    html += '<div class="sv-chart"><div class="sv-ch-h"><span class="sv-ch-k">Pace</span>' +
      '<span class="sv-ch-v">' + paceText(s.speed) + ' /' + dUnit() + '</span></div>' +
      sparkline(spd, { colour: '#39e0ff', min: 0 }) + '</div>';
    if (hasHr) {
      html += '<div class="sv-chart"><div class="sv-ch-h"><span class="sv-ch-k">Heart rate</span>' +
        '<span class="sv-ch-v">' + (s.pulse || '—') + ' bpm</span></div>' +
        sparkline(hr.map(function (v) { return v || null; }).filter(function (v) { return v != null; }),
                  { colour: '#d75d5d' }) + '</div>';
    }
    html += '<div class="sv-chart"><div class="sv-ch-h"><span class="sv-ch-k">Incline</span>' +
      '<span class="sv-ch-v">' + inclText(s.incline) + ' %</span></div>' +
      sparkline(inc, { colour: '#e0c264', min: 0 }) + '</div>';
    return '<div class="sv-scroll">' + html + '</div>';
  }

  function viewZones() {
    var s = cur || {};
    var hrMax = +s.hrMax || 0;
    var secs = s.zoneSecs || [];
    if (!hrMax) {
      return '<div class="sv-note">Heart-rate zones need your age, so the console knows ' +
        'your maximum. Add it in Settings → People, wear the strap, and this fills in live.</div>';
    }
    if (!s.pulse && !(secs && secs.length)) {
      return '<div class="sv-note">No heart-rate strap reading yet. Once it connects, your ' +
        'current zone and time in each zone show here.</div>';
    }
    var z = zoneFor(s.pulse, hrMax);
    var zc = ZONES[z] || ZONES[0];
    var pct = s.pulse ? Math.round(s.pulse / hrMax * 100) : 0;
    var html = '<div class="sv-znow">' +
      '<div class="sv-zbadge" style="background:' + zc.colour + '">Z' + z + '</div>' +
      '<div class="sv-zmeta"><div class="sv-zname">' + zc.name + '</div>' +
      '<div class="sv-zsub">' + (s.pulse ? pct + '% of max ' + hrMax : 'warming up') + '</div></div>' +
      '<div class="sv-zbpm"><b>' + (s.pulse || '—') + '</b><span>bpm</span></div></div>';

    /* time in each zone, z1..z5, from the Kotlin-kept seconds */
    var total = 0, i;
    for (i = 1; i < secs.length && i < ZONES.length; i++) total += (secs[i] || 0);
    if (total > 0) {
      for (i = 1; i < ZONES.length; i++) {
        var sec = secs[i] || 0;
        var zrc = ZONES[i];
        html += '<div class="sv-zrow"><div class="sv-zl">' + zrc.name + '</div>' +
          '<div class="sv-ztrack"><i style="width:' + Math.round(sec / total * 100) +
          '%;background:' + zrc.colour + '"></i></div>' +
          '<div class="sv-zt">' + mmss(sec) + '</div></div>';
      }
    } else {
      html += '<div class="sv-note">Time in each zone accrues as you run.</div>';
    }
    return html;
  }

  /* ---- family board (this week, from the console's own history) ------------ */

  /* Monday 00:00 of the current week — the calendar week a person reads "this
     week" as, matching stride-history.js's startOfWeek (not a rolling seven
     days). Everyone in the household walks on this one treadmill, so the
     per-person History the console already keeps is the whole family's record;
     no network, no NAS. */
  function startOfWeek() {
    var d = new Date(); d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));   // Mon = 0
    return d.getTime();
  }

  function peopleNames() {
    try {
      var s = JSON.parse(B().settingsJson() || '{}');
      return (s.people || []).map(function (p) { return p.name; })
        .filter(function (n) { return !!n; });
    } catch (e) { return []; }
  }

  /** One person's recorded distance (metres) since `since`. */
  function weeklyMetersFor(name, since) {
    var walks;
    try { walks = JSON.parse(B().history(name) || '[]'); } catch (e) { return 0; }
    var m = 0;
    for (var i = 0; i < walks.length; i++) {
      var w = walks[i];
      if (w && w.startedAt && w.startedAt >= since) m += (+w.distance || 0);
    }
    return m;
  }

  /** Each named person's total distance (metres) since Monday, ranked. Guests
     are never recorded, so they never appear — which is the right answer. */
  function weeklyBoard() {
    var since = startOfWeek();
    var me = (cur && (cur.who || '')) || '';
    var rows = peopleNames().map(function (name) {
      return { name: name, meters: weeklyMetersFor(name, since), you: name === me };
    });
    rows.sort(function (a, b) { return b.meters - a.meters; });
    return rows;
  }

  function viewBoard() {
    var rows = weeklyBoard();
    if (!rows.length) {
      return '<div class="sv-note">Add people in Settings and they rank here by ' +
        'distance this week — everyone who walks on this treadmill, on one board.</div>';
    }
    var html = '<div class="sv-lb">';
    rows.forEach(function (r, i) {
      html += '<div class="sv-lbrow' + (r.you ? ' sv-lbyou' : '') + '">' +
        '<span class="sv-lbrank">' + (i + 1) + '</span>' +
        '<span class="sv-lbname">' + esc(r.name) +
          (r.you ? ' <small>you</small>' : '') + '</span>' +
        '<span class="sv-lbdist">' + distText(r.meters, 1) +
          ' <small>' + dUnit() + '</small></span>' +
        '</div>';
    });
    html += '</div>';
    html += '<button class="sv-cbtn sv-go sv-tv">\uD83D\uDCFA\uFE0E  SHOW ON TV</button>';
    return '<div class="sv-scroll">' + html + '</div>';
  }

  /** Hand the same ranking to the Fire TV overlay. Distances go pre-formatted
     in the display unit, so the TV card never has to know mi-vs-km. */
  function castBoard() {
    var rows = weeklyBoard();
    var payload = {
      kind: 'leaderboard',
      title: 'FAMILY \u00b7 THIS WEEK',
      unit: dUnit(),
      accent: '#39e0ff',
      rows: rows.slice(0, 8).map(function (r, i) {
        return { rank: i + 1, name: r.name, dist: +distText(r.meters, 1), you: !!r.you };
      }),
      generatedAt: Date.now()
    };
    try { B().cast(JSON.stringify(payload)); } catch (e) {}
  }

  function wireBoard(panel) {
    var btn = panel.querySelector('.sv-tv');
    if (!btn) return;
    press(btn, function () {
      castBoard();
      btn.innerHTML = 'SENT TO TV \u2713';
      btn.classList.add('sv-sent');
      setTimeout(function () {
        if (!btn) return;
        btn.innerHTML = '\uD83D\uDCFA\uFE0E  SHOW ON TV';
        btn.classList.remove('sv-sent');
      }, 2200);
    });
  }

  /* ---- run-start capture + the two live cast cards ------------------------- */

  /* At the start of a run, freeze everyone's distance-this-week from history,
     note who is on the belt, and work out the gap to each person ahead. The
     greeting and overtake cards read only from this snapshot, so a run makes
     one burst of history reads, not one per frame. Off entirely for a guest or
     any walker who isn't a saved profile. */
  function captureStandings(s) {
    greetSent = false;
    myName = (s && s.who) || '';
    othersWeek = null; passGap = null; myBaseWeek = 0;
    var names = peopleNames();
    if (!myName || names.indexOf(myName) < 0) { myName = ''; return; }   // guest / unknown → off
    var since = startOfWeek();
    othersWeek = {}; passGap = {};
    names.forEach(function (name) {
      var m = weeklyMetersFor(name, since);
      if (name === myName) myBaseWeek = m; else othersWeek[name] = m;
    });
    Object.keys(othersWeek).forEach(function (name) {
      var gap = othersWeek[name] - myBaseWeek;
      if (gap > 0) passGap[name] = gap;        // only people who were ahead of me at the start
    });
  }

  /** My rank this week now = 1 + everyone whose fixed weekly total still tops
     my running total (others aren't moving, so their totals stay put). */
  function myRankNow(myTotal) {
    var ahead = 0;
    if (othersWeek) Object.keys(othersWeek).forEach(function (n) {
      if (othersWeek[n] > myTotal) ahead++;
    });
    return ahead + 1;
  }

  /** The pace being held right now — mean speed over the last ~30 s of samples,
     not the whole-run average. At a quarter lap the run is only a couple of
     minutes old and a cumulative average is still dragged down by the warm-up;
     the recent window reflects the pace they've actually settled into, which is
     what "run or walk?" is really asking. Falls back to the live speed. */
  function recentKph() {
    var n = samples.length;
    if (!n) return (cur && +cur.speed) || 0;
    var sum = 0, c = 0;
    for (var i = n - 1; i >= 0 && c < 15; i--, c++) sum += (samples[i].spd || 0);
    return c ? sum / c : ((cur && +cur.speed) || 0);
  }

  /** "Hello <name> — enjoy your run/walk!", a quarter lap in. Run vs walk by the
     settled pace against the same 7.0 km/h line LiftTracker labels these walks
     by, so the TV and the dashboard agree. */
  function castGreeting(kph) {
    var running = (kph || 0) >= RUN_KPH;
    try {
      B().cast(JSON.stringify({
        kind: 'greeting',
        title: 'Hello ' + myName,
        sub: running ? 'Enjoy your run!' : 'Enjoy your walk!',
        accent: running ? '#ff9d3c' : '#39e0ff',
        generatedAt: Date.now()
      }));
    } catch (e) {}
  }

  /** "You passed <name>" the instant my running weekly total crosses theirs. */
  function castPass(name, myTotal) {
    try {
      B().cast(JSON.stringify({
        kind: 'pass',
        title: 'You passed ' + name,
        sub: 'Now #' + myRankNow(myTotal) + ' this week',
        accent: '#5dff9b',
        generatedAt: Date.now()
      }));
    } catch (e) {}
  }

  /** Per-frame while a run is live: the greeting once at one lap, then an
     overtake card each time this run's distance closes the gap to someone who
     was ahead of me when I started. */
  function checkCards(dist) {
    if (!myName) return;
    /* A quarter of a split — a quarter mile, which is what the treadmill calls
       "one lap": early, a couple of minutes in, once they've settled and picked
       something to watch. */
    if (!greetSent && dist >= splitLen() * 0.25) { greetSent = true; castGreeting(recentKph()); }
    if (passGap) {
      var myTotal = myBaseWeek + dist;
      Object.keys(passGap).forEach(function (name) {
        if (dist >= passGap[name]) { delete passGap[name]; castPass(name, myTotal); }
      });
    }
  }

  var VIEW_FN = {
    focus: viewFocus, splits: viewSplits, trend: viewTrend, zones: viewZones,
    grid: viewGrid, board: viewBoard
  };

  /* ---- paint --------------------------------------------------------------- */

  function paint() {
    if (!root) return;
    /* title + dots */
    root.querySelector('.sv-ttl').textContent = TITLES[view] || '';
    var dots = root.querySelectorAll('.sv-dot');
    for (var i = 0; i < dots.length; i++) {
      dots[i].className = 'sv-dot' + (VIEWS[i] === view ? ' sv-on' : '');
    }
    /* body. The Family board is static family history, not the live frame, so
       it renders once when you land on it rather than on every ~3 Hz repaint —
       which would also tear down the SHOW ON TV button mid-tap and re-query
       every person's history each time. */
    var panel = root.querySelector('.sv-panel');
    if (view === 'board') {
      if (!boardShown) { panel.innerHTML = viewBoard(); wireBoard(panel); boardShown = true; }
    } else {
      boardShown = false;
      panel.innerHTML = (VIEW_FN[view] || viewFocus)();
    }
    /* controls readout + pause label */
    var s = cur || {};
    root.querySelector('.sv-read').innerHTML =
      '<b>' + spdText(s.speed) + '</b> ' + sUnit() + '  ·  incline <b>' + inclText(s.incline) + '%</b>';
    var mode = (s.mode || '').toLowerCase();
    var pb = root.querySelector('.sv-pause');
    if (pb) {
      pb.innerHTML = mode === 'paused' ? 'RESUME' : 'PAUSE';
      pb.className = 'sv-cbtn sv-wide sv-pause' + (mode === 'paused' ? ' sv-go' : '');
    }
    var moving = mode === 'running' || mode === 'warmup' || mode === 'cooldown';
    ['.sv-spdn', '.sv-spup'].forEach(function (sel) {
      var b = root.querySelector(sel); if (b) b.className = b.className.replace(' sv-muted', '') + (moving ? '' : ' sv-muted');
    });
  }

  /* ---- input: taps and swipes --------------------------------------------- */

  function press(el, fn) {
    if (!el) return;
    var fired = false;
    el.addEventListener('touchstart', function () { el.classList.add('sv-down'); }, { passive: true });
    function up() { el.classList.remove('sv-down'); }
    el.addEventListener('touchend', function (e) { up(); fired = true; e.preventDefault(); fn(); setTimeout(function () { fired = false; }, 350); });
    el.addEventListener('touchcancel', up);
    el.addEventListener('click', function () { if (!fired) fn(); });
  }

  function go(delta) {
    var i = VIEWS.indexOf(view);
    i = (i + delta + VIEWS.length) % VIEWS.length;
    view = VIEWS[i];
    boardShown = false;            // recompute the board fresh each time it's reached
    paint();
  }
  function goTo(name) {
    if (VIEWS.indexOf(name) >= 0) { view = name; boardShown = false; paint(); }
  }

  function wireDeckGestures(deck) {
    var x0 = 0, y0 = 0, t0 = 0, horiz = null, active = false;
    deck.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { active = false; return; }
      active = true; horiz = null;
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
    }, { passive: true });
    deck.addEventListener('touchmove', function (e) {
      if (!active) return;
      var dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
      if (horiz === null && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
        horiz = Math.abs(dx) > Math.abs(dy);
      }
      if (horiz) e.preventDefault();   // claim the gesture; let vertical scroll through
    }, { passive: false });
    deck.addEventListener('touchend', function (e) {
      if (!active) return; active = false;
      var t = (e.changedTouches && e.changedTouches[0]) || null;
      if (!t) return;
      var dx = t.clientX - x0, dy = t.clientY - y0, dt = Date.now() - t0;
      if (horiz && Math.abs(dx) > 60) { go(dx < 0 ? 1 : -1); return; }
      /* a tap (small move, quick): on focus, cycle the metric */
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12 && dt < 400 && view === 'focus') {
        var i = FOCUS_METRICS.indexOf(focusMetric);
        focusMetric = FOCUS_METRICS[(i + 1) % FOCUS_METRICS.length];
        paint();
      }
    });
  }

  /* ---- the handle on the live screen -------------------------------------- */

  function showHandle(on) {
    if (on && !handle) buildHandle();
    if (handle) handle.style.display = on ? 'flex' : 'none';
  }
  function buildHandle() {
    handle = document.createElement('div');
    handle.id = 'stride-views-handle';
    handle.style.cssText =
      'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:7000;' +
      'height:46px;padding:0 22px;border-radius:23px;display:none;align-items:center;gap:10px;' +
      'background:rgba(8,14,30,.78);border:1.5px solid rgba(57,224,255,.55);color:#dbe6ff;' +
      'font-family:"Helvetica Neue",Arial,sans-serif;font-size:15px;letter-spacing:.14em;' +
      'box-shadow:0 6px 24px rgba(0,0,0,.4);-webkit-tap-highlight-color:rgba(0,0,0,0)';
    handle.innerHTML = '<span>MORE DATA</span><span style="opacity:.6;font-size:18px;line-height:1">›</span>';
    var fired = false;
    handle.addEventListener('touchend', function (e) {
      e.preventDefault(); fired = true; api.open(); setTimeout(function () { fired = false; }, 350);
    });
    handle.addEventListener('click', function () { if (!fired) api.open(); });
    document.body.appendChild(handle);
  }

  /* ---- mount / api --------------------------------------------------------- */

  function mount() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'stride-views-host';
    /* position:fixed with longhand offsets — same reasoning as stride-history:
       Chromium 83 has no `inset`, and absolute would anchor to a positioned
       parent rather than the viewport. z-index below settings/history (9000+)
       so those always open on top of the data deck. */
    host.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:7001;display:none';
    document.body.appendChild(host);
    shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);
    root = document.createElement('div');
    root.className = 'sv-root';
    root.innerHTML =
      '<div class="sv-head">' +
        '<button class="sv-live">‹ LIVE</button>' +
        '<div class="sv-ttl"></div>' +
        '<div class="sv-dots"></div>' +
      '</div>' +
      '<div class="sv-deck"><div class="sv-panel"></div></div>' +
      '<div class="sv-ctl">' +
        '<div class="sv-read"></div>' +
        '<div class="sv-btns">' +
          '<button class="sv-cbtn sv-spdn">− <small>SPD</small></button>' +
          '<button class="sv-cbtn sv-incn">− <small>INCL</small></button>' +
          '<button class="sv-cbtn sv-wide sv-pause">PAUSE</button>' +
          '<button class="sv-cbtn sv-incp">+ <small>INCL</small></button>' +
          '<button class="sv-cbtn sv-spup">+ <small>SPD</small></button>' +
        '</div>' +
      '</div>';
    shadow.appendChild(root);

    /* dots */
    var dotWrap = root.querySelector('.sv-dots');
    VIEWS.forEach(function (name) {
      var d = document.createElement('button');
      d.className = 'sv-dot';
      press(d, function () { goTo(name); });
      dotWrap.appendChild(d);
    });

    press(root.querySelector('.sv-live'), api.close);
    wireDeckGestures(root.querySelector('.sv-deck'));

    /* belt controls — mirror the theme buttons exactly */
    var step = function (d) { try { return S().speedStep(d); } catch (e) { return d; } };
    press(root.querySelector('.sv-spdn'), function () { try { B().speed(-step(0.1)); } catch (e) {} });
    press(root.querySelector('.sv-spup'), function () { try { B().speed(step(0.1)); } catch (e) {} });
    press(root.querySelector('.sv-incn'), function () { try { B().incline(-0.5); } catch (e) {} });
    press(root.querySelector('.sv-incp'), function () { try { B().incline(0.5); } catch (e) {} });
    press(root.querySelector('.sv-pause'), function () {
      var mode = (cur && (cur.mode || '').toLowerCase()) || '';
      try { if (mode === 'paused') B().resume(); else B().pause(); } catch (e) {}
    });
  }

  var api = {
    open: function () {
      if (!cur || !activeMode((cur.mode || '').toLowerCase())) return;
      mount();
      showHandle(false);
      paint();
      host.style.display = 'block';
      open = true;
    },
    close: function () {
      if (host) host.style.display = 'none';
      open = false;
    },
    isOpen: function () { return open; }
  };

  global.STRIDE_VIEWS = api;

  /* ---- hook the live frame ------------------------------------------------- */

  /* Wrap window.render AFTER the theme has defined it. The theme's inline script
     at the bottom of the document sets window.render during parsing, so by
     DOMContentLoaded it is in place; we keep the original, call it, then ingest
     the same frame. A few very early welcome frames may bypass this — harmless,
     there is nothing to record on the welcome screen. */
  function hookRender() {
    var orig = global.render;
    if (typeof orig === 'function' && orig.__strideViews) return;
    global.render = function (s) {
      var r;
      if (typeof orig === 'function') r = orig.apply(this, arguments);
      try { ingest(s); } catch (e) { /* never let the data deck break the HUD */ }
      return r;
    };
    global.render.__strideViews = true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', hookRender);
  } else {
    hookRender();
  }
  /* A second, late hook in case a theme (re)assigns window.render after
     DOMContentLoaded — re-wrap whatever is current, once. */
  setTimeout(hookRender, 1500);

})(this);
