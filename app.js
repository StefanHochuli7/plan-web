// Plan für Windows: Oberfläche. Verhalten wie die Mac-App (docs/SPEC.md); Unterschiede stehen in Abschnitt 16.
'use strict';
{
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = { get(k, d) { try { const v = localStorage.getItem('plan.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
             set(k, v) { try { localStorage.setItem('plan.' + k, JSON.stringify(v)); } catch { } } };
const VERSION = '2026-12-11.3';
const reduce = matchMedia('(prefers-reduced-motion: reduce)');

const demo = new URLSearchParams(location.search).has('demo');
const store = demo ? new DemoStore() : new CloudStore(window.PLAN_CONFIG || {});

const ui = {
  area: ls.get('area', null) || defaultArea(),
  pane: 'tasks',
  sel: null,            // {kind:'task'|'appt', name}
  ring: 3,              // Farbwahl am Eingabefeld
  notesOpen: false,
};

// ---------------------------------------------------------------------------------------------------
// Bereich
function setArea(a, animate) {
  ui.area = a; ls.set('area', a);
  document.documentElement.classList.toggle('privat', a === 'privat');
  const n = $('#areaName');
  n.textContent = a === 'arbeit' ? 'Arbeit' : 'Privat';
  if (animate && !reduce.matches) { n.classList.remove('swap'); void n.offsetWidth; n.classList.add('swap'); }
  $('#capsule').setAttribute('aria-label', `Bereich: ${n.textContent}, ${Day.long()}. Klicken, um zu ${a === 'arbeit' ? 'Privat' : 'Arbeit'} zu wechseln`);
  render();
}
$('#capsule').addEventListener('click', () => setArea(ui.area === 'arbeit' ? 'privat' : 'arbeit', true));

// ---------------------------------------------------------------------------------------------------
// Aktionen (wie Plan/Actions.swift)
const Act = {
  add(text, ring) {
    const p = parseEntry(text);
    let title = p.title.slice(0, 200).trim();
    if (!title) return;
    if (!store.canCreate('PlanTask')) { toast('Neue Aufgaben kann die PC-Version erst speichern, wenn die Daten aus iCloud geladen sind.'); return; }
    if (!store.canWriteBytes() && (p.labels.length || p.repeatRule)) {
      // Labels und Wiederholung kann die PC-Version noch nicht schreiben: im Titel lassen, damit nichts verloren geht
      title = text.trim().slice(0, 200); p.labels = []; p.repeatRule = null;
      const q = parseEntry(title.replace(/(^|\s)(@\S+|täglich|werktags|wöchentlich|monatlich|jährlich|\w+tags)(?=\s|$)/gi, ' '));
      Object.assign(p, { prio: q.prio, estimate: q.estimate, due: q.due, dueTime: q.dueTime, latest: q.latest });
      toast('Labels und Wiederholung bleiben im Titel: setze sie auf iPhone oder Mac.');
    }
    const first = Math.min(0, ...store.tasks.map(t => t.order || 0));
    const vals = { title, areaRaw: ui.area, labels: p.labels, prio: p.prio, estimate: p.estimate, due: p.due, dueTime: p.dueTime, latest: p.latest, repeatRule: p.repeatRule, inCircle: true, order: first - 1, created: Date.now() };
    const t = store.create('PlanTask', vals);
    if (ring != null && ring !== 3 && !t.due) store.update(t, ringPos(t, ring));
    return t;
  },
  /** gibt den Namen des nun erledigten Datensatzes zurück */
  toggle(t) {
    let doneName = null;
    if (!t.done && t.timerStart) Act.stopTimer(t);
    if (!t.done && t.repeatRule) {
      const prevDue = t.due || Day.today();
      const copy = store.create('PlanTask', {
        title: t.title, areaRaw: t.areaRaw, body: t.body, labels: t.labels, prio: t.prio, estimate: t.estimate, steps: t.steps,
        inCircle: false, done: true, doneOn: Day.today(), originUID: t.uid, prevDue, prevCycle: t.cycleFrom, spent: Act.minutes(t.uid, t.cycleFrom), _baseFrom: t._name,
      });
      doneName = copy._name;
      const ch = { due: Repeats.next(prevDue, t.repeatRule), cycleFrom: Day.add(Day.today(), 1) };
      if (store.canWriteBytes()) ch.steps = t.steps.map(s => Object.assign({}, s, { done: false }));
      store.update(t, ch);
    } else if (t.done && t.originUID) {
      const o = store.findTask(t.originUID);
      if (o) store.update(o, { due: t.prevDue || o.due, cycleFrom: t.prevCycle });
      store.remove(t);
    } else {
      store.update(t, { done: !t.done, doneOn: !t.done ? Day.today() : null });
      if (t.done) doneName = t._name;
    }
    return doneName;
  },
  minutes(uid, from) { return store.entries.filter(e => e.taskUID === uid && (!from || e.day >= from)).reduce((s, e) => s + (e.minutes || 0), 0); },
  spent(t) { if (t.originUID) return t.spent || 0; return Act.minutes(t.uid, t.repeatRule ? t.cycleFrom : null); },
  startTimer(t) {
    for (const o of store.tasks) if (o.timerStart && o.uid !== t.uid) Act.stopTimer(o);
    if (!t.timerStart) {
      let carry = 0;
      if (ls.get('pausedUID') === t.uid) carry = Math.max(0, ls.get('pausedSeconds', 0) - Act.spent(t) * 60);
      store.update(t, { timerStart: Date.now() - Math.min(carry, 59) * 1000 });
    }
    ls.set('pausedUID', null);
    ls.set('sun.' + t.areaRaw, t.uid);
  },
  pauseTimer(t) {
    const run = t.timerStart ? (Date.now() - t.timerStart) / 1000 : 0;
    ls.set('pausedSeconds', Act.spent(t) * 60 + run); ls.set('pausedUID', t.uid);
    Act.stopTimer(t);
  },
  endTimer(t) { if (ls.get('pausedUID') === t.uid) ls.set('pausedUID', null); if (t.timerStart) Act.stopTimer(t); else render(); },
  stopTimer(t) {
    if (!t.timerStart) return 0;
    const start = t.timerStart;
    store.update(t, { timerStart: null });
    const min = Math.round((Date.now() - start) / 60000);
    if (min < 1) return 0;
    store.create('TimeEntry', { taskUID: t.uid, title: t.title, areaRaw: t.areaRaw, day: Day.key(new Date(start)), minutes: min, how: 'stoppuhr' });
    return min;
  },
  logManual(t, day, minutes) { if (minutes > 0) store.create('TimeEntry', { taskUID: t.uid, title: t.title, areaRaw: t.areaRaw, day, minutes, how: 'hand' }); },
  setRadar(t, on) { store.update(t, on ? { inCircle: true } : { inCircle: false, posX: null, posY: null }); },
  toRing(t, ring) { if (t.due) return false; store.update(t, Object.assign({ inCircle: true }, ringPos(t, ring))); return true; },
  postpone(t, p) {
    if (p === 'tomorrow') store.update(t, { due: Day.add(Day.today(), 1) });
    if (p === 'nextWeek') store.update(t, { due: Day.nextMonday() });
    if (p === 'noDate') store.update(t, { due: null, dueTime: null });
    if (p === 'skip' && t.repeatRule) store.update(t, { due: Repeats.next(t.due || Day.today(), t.repeatRule) });
  },
  makeSun(t) {
    const cur = sunTask();
    if (t.due == null && ringOfTask(t) !== 0) Act.toRing(t, 0);
    ls.set('sun.' + t.areaRaw, t.uid);
    if (cur && cur.uid !== t.uid) {
      if (cur.timerStart) Act.pauseTimer(cur);
      if (cur.due == null && ringOfTask(cur) !== 0) Act.toRing(cur, 0);
    }
  },
};
const ringOfTask = t => ringOf(taskRho(t));

/** Die Sonne: laufende Aufgabe, sonst die gemerkte (solange auf Bahn 0), sonst die pausierte, sonst die erste der Bahn 0 */
function sunTask(items) {
  items = items || radarItems(store.tasks, store.appts, ui.area);
  const ring0 = items.filter(i => i.ring === 0 && i.kind === 'task');
  const byId = id => store.findTask(id);
  const run = store.tasks.find(t => t.timerStart && t.areaRaw === ui.area && !t.done);
  if (run) return run;
  const mem = ls.get('sun.' + ui.area, null);
  if (mem && ring0.some(i => i.id === mem)) return byId(mem);
  const p = ls.get('pausedUID', null);
  if (p && ring0.some(i => i.id === p)) return byId(p);
  return ring0.length ? byId(ring0[0].id) : null;
}

// ---------------------------------------------------------------------------------------------------
// Kreis «Orbit» (wie Plan/OrbitView.swift, Mac-Variante)
const O = {
  rx: [62, 96, 140, 184], sunR: 48, dot: [8, 8, 7, 5.5], cap: [8, 10, 14, 18],
  period: [240, 360, 540, 720], base: [0.5, -0.35, 0.9, 2.2], dir: [-1, 1, -1, 1], squash: 0.78,
  radius(rho) {
    const k = [[0, 0], [0.26, 70], [0.385, 96], [0.635, 140], [0.87, 184], [1.0, 194]];
    for (let i = 1; i < k.length; i++) if (rho <= k[i][0]) { const [a, ra] = k[i - 1], [b, rb] = k[i]; return ra + (rb - ra) * (rho - a) / (b - a); }
    return 194;
  },
};
const cv = $('#orbit'), cx = cv.getContext('2d');
const stars = (() => { let s = 7; const r = () => (s = (s * 16807) % 2147483647) / 2147483647; return Array.from({ length: 70 }, () => ({ x: r(), y: r(), r: 0.5 + r() * 0.9, a: 0.25 + r() * 0.5 })); })();
const frame = { planets: [], c: { x: 0, y: 0 }, s: 1, sun: null, spots: new Map() };
const drag = { down: null, lift: null, hover: null };

function geometry() {
  const W = cv.clientWidth, H = cv.clientHeight;
  const usableH = H - 170;     // Platz für Kopf-Kapsel und Eingabefeld
  const s = Math.max(0.7, Math.min(2.2, W / 430, usableH / (2 * 196 * O.squash)));
  return { W, H, s, c: { x: W / 2, y: 78 + usableH / 2 } };
}

function draw() {
  const dpr = devicePixelRatio || 1;
  const { W, H, s, c } = geometry();
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cx.clearRect(0, 0, W, H);
  for (const st of stars) { cx.globalAlpha = st.a; cx.fillStyle = '#F6F1E7'; cx.beginPath(); cx.arc(st.x * W, st.y * H, st.r, 0, 7); cx.fill(); }
  cx.globalAlpha = 1;

  const items = radarItems(store.tasks, store.appts, ui.area);
  const sun = sunTask(items);
  const t = reduce.matches ? 0 : performance.now() / 1000 + 1e5;
  const lifted = drag.lift && drag.lift.id;
  const target = drag.lift ? targetRing(drag.lift.x, drag.lift.y) : null;
  const overSun = drag.lift && dist(drag.lift, c) < (O.sunR - 8) * s;

  // Bahnen
  cx.setLineDash([2.5, 4]); cx.lineWidth = 1;
  for (let k = 1; k <= 3; k++) {
    cx.strokeStyle = hexA(RING_COLOR[k], target === k && !overSun ? 1 : 0.68);
    cx.lineWidth = target === k && !overSun ? 2 : 1;
    cx.beginPath(); cx.ellipse(c.x, c.y, O.rx[k] * s, O.rx[k] * s * O.squash, 0, 0, 7); cx.stroke();
  }
  const ring0Hot = drag.lift && (target === 0 || overSun);
  cx.setLineDash(ring0Hot ? [] : [2.5, 4]); cx.lineWidth = ring0Hot ? 2 : 1;
  cx.strokeStyle = hexA('#FFC93C', ring0Hot ? 1 : 0.5);
  if (ring0Hot) { cx.shadowColor = '#FFC93C'; cx.shadowBlur = 12; }
  cx.beginPath(); cx.arc(c.x, c.y, O.rx[0] * s, 0, 7); cx.stroke();
  cx.shadowBlur = 0; cx.setLineDash([]);

  // Sonne
  const sr = O.sunR * s;
  const g = cx.createRadialGradient(c.x - sr * .3, c.y - sr * .35, sr * .1, c.x, c.y, sr);
  g.addColorStop(0, '#FFE08A'); g.addColorStop(1, '#FFC93C');
  cx.shadowColor = 'rgba(255,201,60,.45)'; cx.shadowBlur = 30 * s;
  cx.fillStyle = g; cx.globalAlpha = sun && !sun.timerStart && ls.get('pausedUID') === sun.uid ? 0.7 : 1;
  cx.beginPath(); cx.arc(c.x, c.y, sr, 0, 7); cx.fill(); cx.shadowBlur = 0; cx.globalAlpha = 1;
  cx.fillStyle = '#1F2A44'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
  if (sun) {
    cx.font = `600 ${Math.round(12 * Math.min(1.25, s))}px ${getComputedStyle(document.body).fontFamily}`;
    const lines = wrap(String(sun.title || ''), sr * 1.55, 2);
    const lh = 15 * Math.min(1.25, s);
    const sub = sunSub(sun);
    const top = c.y - ((lines.length - 1) * lh + (sub ? lh : 0)) / 2;
    lines.forEach((l, i) => cx.fillText(l, c.x, top + i * lh));
    if (sub) { cx.font = `500 ${Math.round(11 * Math.min(1.25, s))}px ${getComputedStyle(document.body).fontFamily}`; cx.globalAlpha = .75; cx.fillText(sub, c.x, top + lines.length * lh); cx.globalAlpha = 1; }
  } else { cx.font = `600 ${Math.round(13 * Math.min(1.25, s))}px ${getComputedStyle(document.body).fontFamily}`; cx.globalAlpha = .7; cx.fillText('Frei', c.x, c.y); cx.globalAlpha = 1; }

  // Planeten
  const planets = [];
  const more = {};
  for (let k = 0; k <= 3; k++) {
    const all = items.filter(i => i.ring === k && !(sun && i.id === sun.uid));
    const shown = all.slice(0, O.cap[k]).sort((a, b) => a.ang - b.ang);
    if (all.length > shown.length) more[k] = all.length - shown.length;
    const n = Math.max(shown.length, 1);
    const turn = t / O.period[k] * 2 * Math.PI;
    shown.forEach((it, i) => {
      const a = O.base[k] + 2 * Math.PI * i / n - O.dir[k] * turn;
      const r = (it.dated && k > 0 ? O.radius(it.rho) : O.rx[k]) * s;
      planets.push({ it, ring: k, x: c.x + r * Math.cos(a), y: c.y + r * (k === 0 ? 1 : O.squash) * Math.sin(a), d: O.dot[k] * s * (drag.hover === it.id ? 1.7 : 1) });
    });
  }
  // Beschriftungen: jede behält ihren Platz, solange er frei ist
  const font = `500 13px ${getComputedStyle(document.body).fontFamily}`;
  cx.font = font;
  const bounds = { x0: 6, y0: 70, x1: W - 6, y1: H - 86 };
  const taken = planets.map(p => box(p.x - p.d / 2 - 2, p.y - p.d / 2 - 2, p.d + 4, p.d + 4));
  const sunBox = (sr + 4);
  const lh = 19, maxW = 200;
  const rect = (p, side, w) => {
    const gap = 5, half = p.d / 2;
    if (side === 0) return box(p.x + half + gap, p.y - lh / 2, w, lh);
    if (side === 1) return box(p.x - half - gap - w, p.y - lh / 2, w, lh);
    if (side === 2) return box(p.x - w / 2, p.y - half - 2 - lh, w, lh);
    return box(p.x - w / 2, p.y + half + 2, w, lh);
  };
  const free = r => r.x >= bounds.x0 && r.y >= bounds.y0 && r.x + r.w <= bounds.x1 && r.y + r.h <= bounds.y1 && !onDisc(r, c, sunBox) && !taken.some(o => hit(o, r));
  const order = planets.map((p, i) => i).sort((a, b) => planets[a].ring - planets[b].ring || planets[a].it.rho - planets[b].it.rho);
  const spots = new Map();
  for (const i of order) {
    const p = planets[i];
    if (p.it.id === lifted) continue;
    const label = (p.it.time ? p.it.time + ' ' : '') + p.it.title;
    const full = Math.min(maxW, cx.measureText(label).width + 2);
    const outward = p.x >= c.x ? 0 : 1;
    const prev = frame.spots.get(p.it.id);
    const sides = prev != null ? [prev, outward, 1 - outward, 2, 3] : [outward, 1 - outward, 2, 3];
    for (const sd of sides) {
      const r = rect(p, sd, full);
      if (free(r)) { p.label = r; p.text = label; spots.set(p.it.id, sd); taken.push(grow(r)); break; }
    }
  }
  frame.spots = spots;
  for (const p of planets) {
    if (p.it.id === lifted) continue;
    drawPlanet(p.x, p.y, p.d, RING_COLOR[p.ring], p.it.dated, p.it.running, t);
    if (p.label) {
      cx.font = font; cx.textAlign = 'left'; cx.textBaseline = 'middle';
      cx.fillStyle = drag.hover === p.it.id ? '#FFFFFF' : 'rgba(246,241,231,.88)';
      const txt = fit(p.text, p.label.w);
      cx.fillText(txt, p.label.x, p.label.y + lh / 2 + 0.5);
      if (drag.hover === p.it.id) { cx.fillRect(p.label.x, p.label.y + lh - 2, Math.min(p.label.w, cx.measureText(txt).width), 1); }
    }
  }
  // «+ n» je Bahn
  const chips = Object.entries(more);
  if (chips.length) {
    let x = c.x - chips.length * 34; const y = Math.min(H - 100, c.y + 196 * s * O.squash + 16);
    cx.font = `500 12px ${getComputedStyle(document.body).fontFamily}`; cx.textAlign = 'left';
    for (const [k, n] of chips) {
      cx.fillStyle = RING_COLOR[k]; cx.beginPath(); cx.arc(x + 6, y, 5, 0, 7); cx.fill();
      cx.fillStyle = 'rgba(246,241,231,.8)'; cx.fillText('+ ' + n, x + 15, y + .5); x += 68;
    }
  }
  // angehobener Planet
  if (drag.lift) {
    const L = drag.lift;
    drawPlanet(L.x, L.y, 14, RING_COLOR[L.ring], false, false, t, true);
    cx.font = `600 13px ${getComputedStyle(document.body).fontFamily}`; cx.textAlign = 'center'; cx.fillStyle = '#FFFFFF';
    cx.fillText(fit(L.title, 240), L.x, L.y - 22);
  }
  frame.planets = planets; frame.c = c; frame.s = s; frame.sun = sun;
  updateSrList(items, sun);
}

function drawPlanet(x, y, d, color, dated, running, t, lifted) {
  const r = d / 2;
  if (lifted) { cx.shadowColor = color; cx.shadowBlur = 18; }
  const g = cx.createRadialGradient(x - r * .35, y - r * .4, r * .1, x, y, r);
  g.addColorStop(0, mix(color, '#FFFFFF', .45)); g.addColorStop(1, color);
  cx.fillStyle = g; cx.beginPath(); cx.arc(x, y, r, 0, 7); cx.fill(); cx.shadowBlur = 0;
  if (dated) { cx.strokeStyle = 'rgba(255,255,255,.9)'; cx.lineWidth = 1.2; cx.beginPath(); cx.arc(x, y, r + 0.8, 0, 7); cx.stroke(); }
  if (running) { cx.strokeStyle = hexA('#E06F35', 0.5 + 0.4 * Math.sin(t * 3)); cx.lineWidth = 1.5; cx.beginPath(); cx.arc(x, y, r + 4, 0, 7); cx.stroke(); }
}
function sunSub(t) {
  if (t.timerStart) return Dur.clock((Date.now() - t.timerStart) / 1000 + Act.spent(t) * 60);
  if (ls.get('pausedUID') === t.uid) return '⏸ ' + Dur.clock(ls.get('pausedSeconds', 0));
  if (t.due === Day.today() && t.dueTime) return t.dueTime;
  return '';
}
const box = (x, y, w, h) => ({ x, y, w, h });
const grow = r => box(r.x - 3, r.y - 1, r.w + 6, r.h + 2);
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const onDisc = (r, c, rad) => Math.hypot(c.x - Math.max(r.x, Math.min(c.x, r.x + r.w)), c.y - Math.max(r.y, Math.min(c.y, r.y + r.h))) < rad;
function hexA(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; }
function mix(a, b, t) { const p = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; const x = p(a), y = p(b); return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(',')})`; }
function fit(s, w) { if (cx.measureText(s).width <= w) return s; let lo = 0, hi = s.length; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cx.measureText(s.slice(0, m) + '…').width <= w) lo = m; else hi = m - 1; } return s.slice(0, lo) + '…'; }
function wrap(s, w, max) {
  const words = s.split(/\s+/), lines = []; let cur = '';
  for (const wd of words) { const tr = cur ? cur + ' ' + wd : wd; if (cx.measureText(tr).width <= w || !cur) cur = tr; else { lines.push(cur); cur = wd; } }
  if (cur) lines.push(cur);
  if (lines.length > max) { lines.length = max; lines[max - 1] = fit(lines[max - 1] + ' …', w); }
  return lines.map(l => fit(l, w));
}
function targetRing(x, y) {
  const { c, s } = frame;
  const e = Math.hypot(x - c.x, (y - c.y) / O.squash) / s;
  if (e < (O.sunR + O.rx[1]) / 2) return 0;
  return [1, 2, 3].reduce((b, k) => Math.abs(O.rx[k] - e) < Math.abs(O.rx[b] - e) ? k : b, 1);
}
function hitPlanet(x, y) {
  let best = null, bd = 1e9;
  for (const p of frame.planets) {
    let d = Math.hypot(p.x - x, p.y - y);
    if (p.label && x >= p.label.x - 4 && x <= p.label.x + p.label.w + 4 && y >= p.label.y - 6 && y <= p.label.y + p.label.h + 6) d = Math.min(d, 6);
    if (d < bd) { bd = d; best = p; }
  }
  if (best && bd <= 22) return best.it;
  if (frame.sun && dist({ x, y }, frame.c) <= (O.sunR + 6) * frame.s) return { id: frame.sun.uid, kind: 'task', title: frame.sun.title, dated: !!frame.sun.due, ring: 0 };
  return null;
}
function pos(e) { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

cv.addEventListener('pointerdown', e => {
  const p = pos(e); const it = hitPlanet(p.x, p.y);
  drag.down = { x: p.x, y: p.y, it, t: Date.now() };
  if (it) cv.setPointerCapture(e.pointerId);
});
cv.addEventListener('pointermove', e => {
  const p = pos(e);
  if (drag.lift) { drag.lift.x = p.x; drag.lift.y = p.y; showDragHint(); return; }
  if (drag.down && drag.down.it && dist(p, drag.down) > 4) {
    const it = drag.down.it;
    if (it.dated) { hint('Aufgaben mit Datum wandern von selbst', 2000); drag.down = null; return; }
    drag.lift = { id: it.id, title: it.title, ring: it.ring, x: p.x, y: p.y }; drag.hover = null; showDragHint(); return;
  }
  const it = hitPlanet(p.x, p.y);
  drag.hover = it ? it.id : null;
  cv.style.cursor = it ? 'pointer' : 'default';
});
cv.addEventListener('pointerup', e => {
  const p = pos(e);
  if (drag.lift) {
    const L = drag.lift; const t = store.findTask(L.id);
    if (t) {
      if (dist(p, frame.c) < (O.sunR - 8) * frame.s) { if (!frame.sun || frame.sun.uid !== t.uid) Act.makeSun(t); }
      else { const r = targetRing(p.x, p.y); if (r !== L.ring) Act.toRing(t, r); }
    }
    drag.lift = null; hint(null);
  } else if (drag.down && drag.down.it && Date.now() - drag.down.t < 600 && dist(p, drag.down) < 8) {
    const it = drag.down.it;
    openDetail(it.kind, (it.kind === 'appt' ? store.appts.find(a => a.uid === it.id) : store.findTask(it.id))?._name);
  }
  drag.down = null;
});
cv.addEventListener('pointerleave', () => { drag.hover = null; });
function showDragHint() {
  const L = drag.lift; const c = frame.c;
  const sunHit = dist(L, c) < (O.sunR - 8) * frame.s;
  const to = sunHit ? 0 : targetRing(L.x, L.y);
  $('#hint').innerHTML = `<span class="dot" style="background:${RING_COLOR[L.ring]}"></span> → ` +
    (sunHit ? '<span aria-label="in die Sonne">☀︎</span>' : `<span class="dot" style="background:${RING_COLOR[to]}"></span>`);
  $('#hint').hidden = false;
}
let hintTimer;
function hint(text, ms) { clearTimeout(hintTimer); const h = $('#hint'); if (!text) { h.hidden = true; return; } h.textContent = text; h.hidden = false; if (ms) hintTimer = setTimeout(() => { h.hidden = true; }, ms); }

/** Für Screenreader: die Einträge im Kreis als Liste von Knöpfen */
function updateSrList(items, sun) {
  const key = items.map(i => i.id + i.ring).join() + (sun ? sun.uid : '');
  if (updateSrList.key === key) return; updateSrList.key = key;
  $('#planetList').innerHTML = items.map(i => `<li><button data-kind="${i.kind}" data-id="${esc(i.id)}">${esc(i.title)}, ${i.id === (sun && sun.uid) ? 'Sonne' : RING_NAME[i.ring]}</button></li>`).join('');
}
$('#planetList').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const o = b.dataset.kind === 'appt' ? store.appts.find(a => a.uid === b.dataset.id) : store.findTask(b.dataset.id); if (o) openDetail(b.dataset.kind, o._name); });

function loop() { try { draw(); } catch (e) { report(e, 'Kreis'); } requestAnimationFrame(loop); }

// ---------------------------------------------------------------------------------------------------
// Eingabe mit Farbwahl
function dotsHTML(sel, cls = '') { return [0, 1, 2, 3].map(k => `<button type="button" class="odot ${cls}" data-ring="${k}" style="background:${RING_COLOR[k]}" aria-pressed="${sel === k}" aria-label="${RING_NAME[k]}"></button>`).join(''); }
function renderDots() { $('#dots').innerHTML = `<div class="odots">${dotsHTML(ui.ring, 'small')}</div>`; }
const input = $('#entryInput');
input.addEventListener('focus', () => { renderDots(); $('#dots').hidden = false; });
input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) $('#dots').hidden = true; }, 150));
input.addEventListener('input', () => { $('#entrySend').hidden = !input.value.trim(); });
$('#dots').addEventListener('mousedown', e => e.preventDefault());
$('#dots').addEventListener('click', e => { const b = e.target.closest('[data-ring]'); if (!b) return; ui.ring = +b.dataset.ring; renderDots(); input.focus(); });
$('#entry').addEventListener('submit', e => {
  e.preventDefault();
  const t = Act.add(input.value, ui.ring);
  if (t) { input.value = ''; $('#entrySend').hidden = true; ui.ring = 3; renderDots(); }
});

// ---------------------------------------------------------------------------------------------------
// Aufgabenliste mit Farbbändern
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
  ui.pane = b.dataset.pane;
  document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-selected', x === b));
  renderList();
}));
$('#search').addEventListener('input', () => renderList());

const inkOn = k => k === 2 ? '#F6F1E7' : '#1F2A44';
function metaText(t) {
  const out = [];
  if (t.due) {
    const over = t.due < Day.today();
    out.push(`<span class="${over ? 'over' : ''}">${esc(Day.text(t.due))}${t.dueTime ? ' ' + esc(t.dueTime) : ''}${over ? ' · überfällig' : ''}</span>`);
  }
  if (t.repeatRule) out.push('↻ ' + esc(Repeats.text(t.repeatRule)));
  if (t.latest) out.push('spätestens ' + esc(Day.text(t.latest)));
  if (t.estimate) out.push('~' + esc(Dur.text(t.estimate)));
  return out.join(' · ');
}
function rowHTML(t, k) {
  try { return rowHTML1(t, k); } catch (e) { report(e, 'Zeile'); return `<div class="row" data-name="${esc(t._name)}"><span></span><div class="rtitle">${esc(t.title || '(ohne Titel)')}</div><span></span></div>`; }
}
function rowHTML1(t, k) {
  const bang = t.prio < 4 ? '<span class="bang">' + '!'.repeat(4 - t.prio) + '</span>' : '';
  const meta = metaText(t);
  const labels = t.labels && t.labels.length ? `<div class="labels">${t.labels.map(l => '@' + esc(l)).join(' ')}</div>` : '';
  const side = (t.timerStart ? '⏱ ' : '') + (k != null && inRadar(t) ? '◉' : '');
  return `<div class="row${t.done ? ' doneRow' : ''}" draggable="${!t.done}" data-name="${t._name}" ${k != null ? `style="background:${RING_COLOR[k]};color:${inkOn(k)}"` : ''}>
    <button class="check ${t.prio < 3 ? 'p' + t.prio : ''}" aria-label="${t.done ? 'Wieder öffnen' : 'Als erledigt markieren'}">${t.done ? '✓' : ''}</button>
    <div><div class="rtitle">${bang}${esc(t.title)}</div>${meta ? `<div class="meta">${meta}</div>` : ''}${labels}</div>
    <div class="rside">${side}</div></div>`;
}
function matches(t) {
  const q = $('#search').value.trim().toLowerCase();
  if (!q) return true;
  return (t.title + ' ' + t.body + ' ' + (t.labels || []).join(' ')).toLowerCase().includes(q);
}
function bands() {
  const open = store.tasks.filter(t => t.areaRaw === ui.area && !t.done && matches(t));
  const b = [[], [], [], []], some = [];
  for (const t of open) { if (!t.inCircle && !t.repeatRule) some.push(t); else b[ringOfTask(t)].push(t); }
  const sorter = k => (x, y) => (x.order || 0) - (y.order || 0) || (k === 3 ? (y.created || 0) - (x.created || 0) : x.prio - y.prio || String(x.due || '9').localeCompare(String(y.due || '9')));
  b.forEach((l, k) => l.sort(sorter(k)));
  some.sort(sorter(3));
  return { b, some };
}
function renderList() {
  const el = $('#list');
  if (ui.pane === 'done') {
    const done = store.tasks.filter(t => t.areaRaw === ui.area && t.done && matches(t)).sort((a, b) => String(b.doneOn).localeCompare(String(a.doneOn)));
    if (!done.length) { el.innerHTML = '<div class="empty">Noch nichts erledigt.</div>'; return; }
    let html = '', last = null;
    for (const t of done) { if (t.doneOn !== last) { last = t.doneOn; html += `<div class="dayHead">${esc(t.doneOn ? Day.text(t.doneOn) : '')}</div>`; } html += rowHTML(t, null); }
    el.innerHTML = `<div class="plain">${html}</div>`;
    return;
  }
  const { b, some } = bands();
  el.innerHTML = b.map((l, k) => `<section class="band" data-ring="${k}" aria-label="${RING_NAME[k]}" style="background:${RING_COLOR[k]}"><div class="strip" data-ring="${k}"></div>${l.map(t => rowHTML(t, k)).join('')}</section>`).join('') +
    `<div class="some" data-some="1"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h12v8H2zM1 2h14v3H1z" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>Irgendwann</div>` +
    `<div class="plain">${some.map(t => rowHTML(t, null)).join('')}</div>`;
}
$('#list').addEventListener('click', e => {
  const row = e.target.closest('.row'); if (!row) return;
  const t = store.objs.get(row.dataset.name); if (!t) return;
  if (e.target.closest('.check')) { const wasDone = t.done; const n = Act.toggle(t); if (!wasDone && n) undoToast(n, t.title); return; }
  openDetail('task', t._name);
});
// Ziehen in der Liste: Reihenfolge im Band, anderes Band, Irgendwann
let dragName = null;
$('#list').addEventListener('dragstart', e => { const r = e.target.closest('.row'); if (!r) return; dragName = r.dataset.name; r.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragName); });
$('#list').addEventListener('dragend', () => { dragName = null; clearDrop(); renderList(); });
function clearDrop() { document.querySelectorAll('.dropBefore,.dropTop').forEach(x => x.classList.remove('dropBefore', 'dropTop')); }
function dropTarget(e) {
  const row = e.target.closest('.row'), strip = e.target.closest('.strip'), some = e.target.closest('[data-some]');
  if (some) return { some: true, el: some };
  if (strip) return { ring: +strip.dataset.ring, before: null, el: strip.parentElement };
  if (row) { const band = row.closest('.band'); return band ? { ring: +band.dataset.ring, before: row.dataset.name, el: row } : { some: true, before: row.dataset.name, el: row }; }
  return null;
}
$('#list').addEventListener('dragover', e => {
  if (!dragName) return; const d = dropTarget(e); if (!d) return; e.preventDefault(); clearDrop();
  d.el.classList.add(d.el.classList.contains('row') ? 'dropBefore' : 'dropTop');
});
$('#list').addEventListener('drop', e => {
  e.preventDefault(); const d = dropTarget(e); const t = store.objs.get(dragName); clearDrop(); if (!d || !t) return;
  if (d.some) {
    if (t.repeatRule) { toast('Wiederholte Aufgaben bleiben im Kreis.'); return; }
    Act.setRadar(t, false); return;
  }
  const from = t.inCircle || t.repeatRule ? ringOfTask(t) : null;
  if (from !== d.ring) {
    if (t.due) { toast('Aufgaben mit Datum wandern von selbst.'); renderList(); return; }
    Act.toRing(t, d.ring);
  }
  const list = bands().b[d.ring].filter(x => x !== t);
  const i = d.before ? list.findIndex(x => x._name === d.before) : 0;
  list.splice(i < 0 ? list.length : i, 0, t);
  list.forEach((x, n) => { if (x.order !== n) store.update(x, { order: n }); });
});

// ---------------------------------------------------------------------------------------------------
// Details
function openDetail(kind, name) { if (!name) return; ui.sel = { kind, name }; ui.notesOpen = false; renderDetail(true); }
function closeDetail() { ui.sel = null; $('#detail').hidden = true; }
addEventListener('keydown', e => {
  if (e.key === 'Escape' && ui.sel) closeDetail();
  if (e.key.toLowerCase() === 'n' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); input.focus(); }
});
const icon = {
  watch: '<svg width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="13.5" r="7.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 13.5V9.5M10 2.5h4M18.5 6.5l1.5-1.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  play: '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M4 2.5v11l9.5-5.5z" fill="currentColor"/></svg>',
  pause: '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M4 2.5h3v11H4zM9 2.5h3v11H9z" fill="currentColor"/></svg>',
  stop: '<svg width="14" height="14" viewBox="0 0 14 14"><rect x="1.5" y="1.5" width="11" height="11" rx="2" fill="currentColor"/></svg>',
  check: '<svg width="18" height="18" viewBox="0 0 18 18"><path d="M3.5 9.5 7.5 13.5 14.5 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
function watchHTML(t) {
  const paused = !t.timerStart && ls.get('pausedUID') === t.uid;
  const secs = t.timerStart ? (Date.now() - t.timerStart) / 1000 + Act.spent(t) * 60 : paused ? ls.get('pausedSeconds', 0) : Act.spent(t) * 60;
  const btns = t.timerStart ? `<button class="wbtn" data-w="stop" aria-label="Stopp">${icon.stop}</button><button class="wbtn" data-w="pause" aria-label="Pause">${icon.pause}</button>`
    : paused ? `<button class="wbtn" data-w="stop" aria-label="Stopp">${icon.stop}</button><button class="wbtn" data-w="start" aria-label="Weiter">${icon.play}</button>`
    : `<button class="wbtn" data-w="start" aria-label="Start">${icon.play}</button>`;
  return `<div class="watch${t.timerStart ? ' on' : ''}" role="group" aria-label="Stoppuhr"><span class="ico">${icon.watch}</span><span class="time">${Dur.clock(secs)}</span>${btns}</div>`;
}
function renderDetail(fresh) {
  const d = $('#detail');
  const o = ui.sel && store.objs.get(ui.sel.name);
  if (!o) { closeDetail(); return; }
  if (!fresh && d.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { const w = d.querySelector('.watchBox'); if (w && o._type === 'PlanTask' && !o.done) w.innerHTML = watchHTML(o); return; }
  d.hidden = false;
  if (o._type === 'Appointment') { d.innerHTML = apptHTML(o); return; }
  const t = o, bytesOk = store.canWriteBytes();
  const ring = t.inCircle || t.repeatRule ? ringOfTask(t) : null;
  const firstNote = (t.body || '').split('\n').map(l => l.replace(/^\s*[-•*]\s+/, '').trim()).find(Boolean);
  d.innerHTML = `
    <div class="dTop"><span></span><button class="done" data-a="close">Fertig</button></div>
    <textarea class="dTitle" rows="1" data-f="title" placeholder="Titel" aria-label="Titel">${esc(t.title)}</textarea>
    <button class="notesHead" data-a="notes" aria-expanded="${ui.notesOpen}">
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2h10v12H3zM5.5 5.5h5M5.5 8h5M5.5 10.5h3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>
      <span class="prev">${ui.notesOpen ? '' : esc(firstNote || 'Notizen')}</span><span>${ui.notesOpen ? '⌄' : '›'}</span></button>
    ${ui.notesOpen ? `<textarea class="notes" data-f="body" placeholder="Notizen" aria-label="Notizen">${esc(t.body)}</textarea>` : ''}
    <div class="odots" style="margin-top:10px" ${t.due ? 'aria-disabled="true"' : ''}>${dotsHTML(ring)}</div>
    ${t.due ? '<div class="foot" style="margin-top:6px">Mit Datum wandert die Aufgabe von selbst.</div>' : ''}
    ${t.done ? `<div class="doneState">${icon.check} Erledigt ${t.doneOn === Day.today() ? 'heute' : t.doneOn === Day.add(Day.today(), -1) ? 'gestern' : 'am ' + esc(Day.text(t.doneOn || Day.today()))}</div>
               <button class="big outline" data-a="toggle">Wieder öffnen</button>`
             : `<button class="big" data-a="toggle">${icon.check} Als erledigt markieren</button><div class="watchBox">${watchHTML(t)}</div>`}
    <div class="group">
      <div class="gRow"><label for="dPrio">Priorität</label><select id="dPrio" data-f="prio">${[[4, 'Keine'], [3, 'Niedrig'], [2, 'Mittel'], [1, 'Hoch']].map(([v, n]) => `<option value="${v}" ${t.prio === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="gRow"><label for="dDue">Datum</label><span><input id="dDue" type="date" data-f="due" value="${esc(t.due || '')}"> <input type="time" data-f="dueTime" aria-label="Uhrzeit" value="${esc(t.dueTime || '')}" ${t.due ? '' : 'disabled'}></span></div>
      <div class="gRow"><label for="dLatest">Spätestens</label><input id="dLatest" type="date" data-f="latest" value="${esc(t.latest || '')}"></div>
      <div class="gRow"><span class="lab">Wiederholen</span><span>${esc(Repeats.text(t.repeatRule) || 'Nie')}</span></div>
      ${bytesOk ? '' : '<div class="ro">Wiederholung, Labels und Schritte bearbeitest du vorerst auf iPhone oder Mac.</div>'}
    </div>
    ${t.labels.length ? `<div class="group"><div class="chips">${t.labels.map(l => `<span class="chip">@${esc(l)}</span>`).join('')}</div></div>` : ''}
    ${t.steps.length ? `<div class="group">${t.steps.map(s => `<div class="step ${s.done ? 'done' : ''}"><span>${s.done ? '☑' : '☐'}</span><span>${esc(s.text)}</span></div>`).join('')}</div>` : ''}
    <div class="group">
      <div class="gRow"><label for="dEst">Geschätzt</label><input id="dEst" type="text" data-f="estimate" placeholder="z. B. 45 oder 1:30" value="${esc(Dur.field(t.estimate))}"></div>
      <div class="gRow"><span class="lab">Gebraucht${t.repeatRule ? ' (diese Runde)' : ''}</span><span>${Act.spent(t) ? esc(Dur.text(Act.spent(t))) : '–'}</span></div>
      <div class="gRow"><label for="dLogDay">Nachtragen am</label><span><input id="dLogDay" type="date" value="${Day.today()}"> <input id="dLogMin" type="text" placeholder="Dauer" aria-label="Dauer" style="width:70px"> <button class="wbtn" style="width:auto;height:30px;border-radius:8px;padding:0 10px;display:inline-block" data-a="log">Eintragen</button></span></div>
    </div>
    <div class="group">
      ${t.repeatRule ? '' : `<button class="act" data-a="radar">${t.inCircle ? 'Nach Irgendwann' : 'In den Kreis holen'}</button>`}
      <button class="act" data-a="pp-tomorrow">Verschieben: Morgen</button>
      <button class="act" data-a="pp-nextWeek">Verschieben: Nächste Woche</button>
      <button class="act" data-a="pp-noDate" ${t.due && !t.repeatRule ? '' : 'disabled'}>Verschieben: Ohne Datum</button>
      ${t.repeatRule ? '<button class="act" data-a="pp-skip">Diesmal auslassen</button>' : ''}
      <button class="act" data-a="area">Nach ${t.areaRaw === 'arbeit' ? 'Privat' : 'Arbeit'}</button>
    </div>
    <div class="group"><button class="act danger" data-a="delete">Aufgabe löschen</button></div>`;
}
function apptHTML(a) {
  return `<div class="dTop"><span class="small">Termin</span><button class="done" data-a="close">Fertig</button></div>
    <textarea class="dTitle" rows="1" data-f="title" placeholder="Titel" aria-label="Titel">${esc(a.title)}</textarea>
    <textarea class="notes" data-f="body" placeholder="Notizen" aria-label="Notizen" style="min-height:70px">${esc(a.body)}</textarea>
    <div class="group">
      <div class="gRow"><label for="aDay">Tag</label><input id="aDay" type="date" data-f="day" value="${esc(a.day)}"></div>
      <div class="gRow"><label for="aTime">Beginn</label><input id="aTime" type="time" data-f="time" value="${esc(a.time || '')}"></div>
      <div class="gRow"><label for="aDur">Dauer (Min)</label><input id="aDur" type="text" data-f="duration" value="${a.duration || ''}" placeholder="60"></div>
    </div>
    <div class="group"><button class="act" data-a="area">Nach ${a.areaRaw === 'arbeit' ? 'Privat' : 'Arbeit'}</button></div>
    <div class="group"><button class="act danger" data-a="delete">Termin löschen</button></div>`;
}
$('#detail').addEventListener('click', e => {
  const o = ui.sel && store.objs.get(ui.sel.name); if (!o) return;
  const dot = e.target.closest('.odot');
  if (dot && o._type === 'PlanTask') {
    if (o.due) return;
    Act.toRing(o, +dot.dataset.ring);
    store.update(o, { order: Math.min(0, ...store.tasks.map(t => t.order || 0)) - 1 });
    return;
  }
  const w = e.target.closest('[data-w]');
  if (w) { const k = w.dataset.w; if (k === 'start') Act.startTimer(o); if (k === 'pause') Act.pauseTimer(o); if (k === 'stop') Act.endTimer(o); return; }
  const b = e.target.closest('[data-a]'); if (!b) return;
  const a = b.dataset.a;
  if (a === 'close') closeDetail();
  else if (a === 'notes') { ui.notesOpen = !ui.notesOpen; renderDetail(true); if (ui.notesOpen) $('#detail .notes').focus(); }
  else if (a === 'toggle') { const was = o.done; const n = Act.toggle(o); if (!was) { closeDetail(); if (n) undoToast(n, o.title); } else closeDetail(); }
  else if (a === 'radar') Act.setRadar(o, !o.inCircle);
  else if (a.startsWith('pp-')) Act.postpone(o, a.slice(3));
  else if (a === 'area') { store.update(o, { areaRaw: o.areaRaw === 'arbeit' ? 'privat' : 'arbeit' }); closeDetail(); toast(`Nach ${o.areaRaw === 'arbeit' ? 'Arbeit' : 'Privat'} verschoben.`); }
  else if (a === 'delete') { const title = o.title; store.remove(o); closeDetail(); toast(`Gelöscht: ${title}`); }
  else if (a === 'log') { const m = Dur.parse($('#dLogMin').value); if (m) { Act.logManual(o, $('#dLogDay').value || Day.today(), m); $('#dLogMin').value = ''; toast(`${Dur.text(m)} eingetragen.`); } }
});
$('#detail').addEventListener('change', e => {
  const f = e.target.dataset.f; const o = ui.sel && store.objs.get(ui.sel.name); if (!f || !o) return;
  let v = e.target.value;
  if (f === 'prio') v = +v;
  if (f === 'estimate') v = Dur.parse(v);
  if (f === 'duration') v = v ? parseInt(v, 10) || null : null;
  if (['due', 'dueTime', 'latest', 'time'].includes(f) && !v) v = null;
  const ch = { [f]: v };
  if (f === 'due' && !v) ch.dueTime = null;
  if (f === 'title') ch.title = String(v).trim().slice(0, 200) || o.title;
  store.update(o, ch);
  if (['due', 'prio'].includes(f)) renderDetail(true);
});

// ---------------------------------------------------------------------------------------------------
// Hinweise
let toastTimer;
function toast(msg, action, fn) {
  const t = $('#toast'); clearTimeout(toastTimer);
  t.innerHTML = `<span class="msg">${esc(msg)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  t.hidden = false;
  if (action) t.querySelector('button').onclick = () => { fn(); t.hidden = true; };
  toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}
function undoToast(name, title) {
  toast(`Erledigt: ${title}`, 'Rückgängig', () => { const t = store.objs.get(name); if (t && t.done) Act.toggle(t); });
}

// ---------------------------------------------------------------------------------------------------
// Anmeldung, Status, Zeichnen
function renderGate() {
  const st = store.status;
  const gate = $('#gate');
  const show = !demo && (st.state === 'config' || st.state === 'signin' || (st.state !== 'ok' && !store.objs.size && st.state !== 'sync'));
  gate.hidden = !show;
  if (show) {
    $('#gateText').textContent = st.state === 'config' ? 'Noch nicht eingerichtet: Es fehlt der API-Schlüssel von CloudKit (config.js).' : st.text;
  }
  const s = $('#status'); s.textContent = st.text; s.classList.toggle('error', st.state === 'error');
  $('#techBody').textContent = [
    `Umgebung: ${demo ? 'Testmodus' : (window.PLAN_CONFIG || {}).environment}`,
    `Aufgaben ${store.tasks.length}, Termine ${store.appts.length}, Zeiten ${store.entries.length}`,
    `Bereiche: ${Object.entries(store.tasks.reduce((m, t) => { const k = String(t.areaRaw) + (t.done ? ' erledigt' : ''); m[k] = (m[k] || 0) + 1; return m; }, {})).map(([k, n]) => k + ' ' + n).join(', ') || '–'}`,
    `Bytes-Felder: ${Object.entries(store.formats).map(([k, v]) => k + ' ' + Object.entries(v).map(([f, n]) => f + '×' + n).join('/')).join(', ') || '–'}`,
    `Schreiben von Labels/Schritten/Wiederholung: ${store.canWriteBytes() ? 'ja' : 'nein'}`,
    `Version: ${VERSION}`,
    ...errors.map(e => 'Fehler: ' + e),
  ].join('\n');
}
function render() {
  try { renderList(); } catch (e) { report(e, 'Liste'); }
  try { renderGate(); } catch (e) { report(e, 'Status'); }
  try { if (ui.sel) renderDetail(false); } catch (e) { report(e, 'Details'); }
}
/** Fehler sichtbar machen (Status unten und «Technik»), statt die Ansicht leer zu lassen */
const errors = [];
function report(e, where) {
  const msg = `${where}: ${e && e.message ? e.message : e}`;
  if (errors.includes(msg)) return;
  errors.push(msg); console.error(e);
  const s = document.getElementById('status'); if (s) { s.textContent = 'Fehler – ' + msg; s.classList.add('error'); }
}
addEventListener('error', e => report(e.error || e.message, 'Skript'));
store.on(render);
setInterval(() => { if (ui.sel) { const o = store.objs.get(ui.sel.name); const w = document.querySelector('#detail .watchBox'); if (o && w && o.timerStart) w.innerHTML = watchHTML(o); } }, 1000);
setInterval(() => { $('#today').textContent = Day.long(); }, 60000);

$('#today').textContent = Day.long();
setArea(ui.area);
store.start().catch(e => store.setStatus('error', 'Start fehlgeschlagen: ' + errText(e)));
requestAnimationFrame(loop);
window.Plan = { store, Act, ui, frame };   // für Tests
}
