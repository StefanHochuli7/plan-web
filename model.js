// Plan für Windows: Logik, übernommen aus der nativen App (Plan/Day.swift, CirclePane.swift, Actions.swift).
// Tage als "yyyy-MM-dd" im lokalen Kalender, Uhrzeiten als "HH:mm".
'use strict';

const Day = {
  key(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  },
  today() { return Day.key(); },
  date(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); },
  add(k, n) { const d = Day.date(k); d.setDate(d.getDate() + n); return Day.key(d); },
  /** ISO weekday: 1 = Montag … 7 = Sonntag */
  isoWeekday(k) { return (Day.date(k).getDay() + 6) % 7 + 1; },
  nextMonday() { let d = Day.add(Day.today(), 1); while (Day.isoWeekday(d) !== 1) d = Day.add(d, 1); return d; },
  minutes(t) { if (!t) return null; const p = t.split(':').map(Number); return p.length === 2 && !p.some(isNaN) ? p[0] * 60 + p[1] : null; },
  at(k, t) { const d = Day.date(k); const m = Day.minutes(t); d.setMinutes(m == null ? 12 * 60 : m); return d; },
  wd: ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'],
  months: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'],
  wdLong: ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'],
  /** "Heute", "Morgen", "Gestern" oder "Mo 14.12." */
  text(k) {
    const t = Day.today();
    if (k === t) return 'Heute';
    if (k === Day.add(t, 1)) return 'Morgen';
    if (k === Day.add(t, -1)) return 'Gestern';
    const d = Day.date(k);
    return `${Day.wd[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`;
  },
  long(d = new Date()) { return `${Day.wdLong[d.getDay()]}, ${d.getDate()}. ${Day.months[d.getMonth()]}`; },
  between(a, b) { return Math.round((Day.date(b) - Day.date(a)) / 864e5); },
};

const Dur = {
  /** "45", "1:30", "2h", "90 min" -> Minuten */
  parse(s) {
    const v = String(s || '').trim().toLowerCase().replace(',', '.');
    if (!v) return null;
    const c = v.split(':');
    if (c.length === 2 && /^\d+$/.test(c[0]) && /^\d+$/.test(c[1]) && +c[1] < 60) return +c[0] * 60 + +c[1];
    for (const suf of ['stunden', 'stunde', 'std', 'h']) if (v.endsWith(suf)) { const x = parseFloat(v.slice(0, -suf.length)); if (!isNaN(x)) return Math.round(x * 60); }
    for (const suf of ['minuten', 'min', 'm']) if (v.endsWith(suf)) { const x = parseInt(v.slice(0, -suf.length).trim(), 10); if (!isNaN(x)) return x; }
    return /^\d+$/.test(v) ? +v : null;
  },
  text(min) { if (min < 60) return `${min} Min`; const h = Math.floor(min / 60), m = min % 60; return m ? `${h} Std ${m} Min` : `${h} Std`; },
  field(min) { if (min == null) return ''; return min >= 60 ? `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}` : String(min); },
  clock(sec) { const m = Math.max(0, Math.floor(sec / 60)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; },
};

const RepeatTitle = { daily: 'Täglich', weekdays: 'Werktags', weekly: 'Wöchentlich', biweekly: 'Alle 2 Wochen', monthly: 'Monatlich', yearly: 'Jährlich' };

const Repeats = {
  step(k, r) {
    switch (r.kind) {
      case 'daily': return Day.add(k, 1);
      case 'weekdays': { let d = Day.add(k, 1); while (Day.isoWeekday(d) > 5) d = Day.add(d, 1); return d; }
      case 'weekly': {
        if (!r.weekdays || !r.weekdays.length) return Day.add(k, 7);
        let d = Day.add(k, 1); while (!r.weekdays.includes(Day.isoWeekday(d))) d = Day.add(d, 1); return d;
      }
      case 'biweekly': return Day.add(k, 14);
      case 'monthly': case 'yearly': {
        const d = Day.date(k);
        const dom = r.dayOfMonth || d.getDate();
        const n = new Date(d.getFullYear() + (r.kind === 'yearly' ? 1 : 0), d.getMonth() + (r.kind === 'monthly' ? 1 : 0), 1);
        const last = new Date(n.getFullYear(), n.getMonth() + 1, 0).getDate();
        n.setDate(Math.min(dom, last));
        return Day.key(n);
      }
    }
    return Day.add(k, 1);
  },
  first(from, r) {
    if (r.kind === 'weekdays' && Day.isoWeekday(from) > 5) return Repeats.step(from, r);
    if (r.kind === 'weekly' && r.weekdays && r.weekdays.length && !r.weekdays.includes(Day.isoWeekday(from))) return Repeats.step(from, r);
    return from;
  },
  next(after, r) { let d = Repeats.step(after, r); while (d <= Day.today()) d = Repeats.step(d, r); return d; },
  text(r) {
    if (!r) return '';
    const wd = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
    if (r.kind === 'weekly' && r.weekdays && r.weekdays.length) return 'Jeden ' + [...r.weekdays].sort().map(n => wd[n - 1]).join(', ');
    return RepeatTitle[r.kind] || '';
  },
};

/** Schnelleingabe wie Todoist: @label p1 ~45 heute morgen übermorgen 24.12. bis 24.12. 14:00 täglich werktags montags */
function parseEntry(text) {
  const out = { title: '', labels: [], prio: 4, estimate: null, due: null, dueTime: null, latest: null, repeatRule: null };
  const weekdayWords = { montags: 1, dienstags: 2, mittwochs: 3, donnerstags: 4, freitags: 5, samstags: 6, sonntags: 7 };
  const dateOf = w => {
    const lw = w.toLowerCase(), t = Day.today();
    if (lw === 'heute') return t;
    if (lw === 'morgen') return Day.add(t, 1);
    if (lw === 'übermorgen') return Day.add(t, 2);
    if (!(w.endsWith('.') || w.split('.').length === 3)) return null;
    const p = w.split('.').filter(x => x !== '');
    if (p.length < 2) return null;
    const d = +p[0], m = +p[1];
    if (!Number.isInteger(d) || !Number.isInteger(m) || d < 1 || d > 31 || m < 1 || m > 12) return null;
    const ey = p.length >= 3 ? +p[2] : null;
    const y = ey || new Date().getFullYear();
    const dt = new Date(y, m - 1, d);
    if (dt.getMonth() !== m - 1) return null;
    let k = Day.key(dt);
    if (ey == null && k < t) k = Day.key(new Date(y + 1, m - 1, d));
    return k;
  };
  const keep = [];
  let bis = null;
  for (const w of text.split(/[ \t]+/).filter(Boolean)) {
    const lw = w.toLowerCase();
    if (bis) { const b = bis; bis = null; const d = dateOf(w); if (d) { out.latest = d; continue; } keep.push(b); }
    if (lw === 'bis') { bis = w; continue; }
    if (w.startsWith('@') && w.length > 1 && w.length <= 31) { const l = w.slice(1); if (!out.labels.includes(l)) out.labels.push(l); continue; }
    if (/^p[1-4]$/.test(lw)) { out.prio = +lw[1]; continue; }
    if (w.startsWith('~')) { const m = Dur.parse(w.slice(1)); if (m != null) { out.estimate = m; continue; } }
    const d = dateOf(w); if (d) { out.due = d; continue; }
    const tp = w.replace('.', ':').split(':');
    if (tp.length === 2 && /^\d{1,2}$/.test(tp[0]) && /^\d{2}$/.test(tp[1]) && +tp[0] <= 23 && +tp[1] <= 59) {
      out.dueTime = `${tp[0].padStart(2, '0')}:${tp[1]}`; continue;
    }
    const kinds = { 'täglich': 'daily', werktags: 'weekdays', 'wöchentlich': 'weekly', monatlich: 'monthly', 'jährlich': 'yearly' };
    if (kinds[lw]) { out.repeatRule = { kind: kinds[lw], weekdays: [] }; continue; }
    if (weekdayWords[lw]) {
      const r = out.repeatRule && out.repeatRule.kind === 'weekly' ? out.repeatRule : { kind: 'weekly', weekdays: [] };
      if (!r.weekdays.includes(weekdayWords[lw])) r.weekdays.push(weekdayWords[lw]);
      out.repeatRule = r; continue;
    }
    keep.push(w);
  }
  if (bis) keep.push(bis);
  if (out.dueTime && !out.due) out.due = Day.today();
  if (out.repeatRule) {
    const d = Repeats.first(out.due || Day.today(), out.repeatRule);
    out.due = d;
    if (out.repeatRule.kind === 'monthly' || out.repeatRule.kind === 'yearly') out.repeatRule.dayOfMonth = Day.date(d).getDate();
  }
  out.title = keep.join(' ');
  return out;
}

/** Abstand eines datierten Eintrags von der Mitte (0 = Mitte, 1 = Rand), wie radarRho in Day.swift. */
function radarRho(day, time, now = new Date()) {
  const start = Day.at(day, time);
  const mins = (start - now) / 60000;
  if (mins <= 0) return 0.02;
  if (mins <= 60) return 0.02 + (mins / 60) * 0.23;
  const today = Day.key(now);
  const midnight = Day.date(Day.add(today, 1));
  const toMid = Math.max(61, (midnight - now) / 60000);
  const days = Day.between(today, day);
  if (days <= 0) return 0.25 + Math.min(1, (mins - 60) / Math.max(1, toMid - 60)) * 0.25;
  if (days <= 7) return 0.56 + (days - 1) / 6 * 0.16;
  return 0.78 + Math.min(1, (days - 8) / 23) * 0.17;
}

/** fester Pseudozufall-Winkel aus der uid (FNV-1a über UTF-8), wie radarAngle in CirclePane.swift */
function radarAngle(uid) {
  let h = 1469598103934665603n;
  const M = (1n << 64n) - 1n;
  for (const b of new TextEncoder().encode(uid)) { h = ((h ^ BigInt(b)) * 1099511628211n) & M; }
  return Number(h % 3600n) / 3600 * 2 * Math.PI;
}

const RING_MAX = [0.26, 0.51, 0.76, 1.0];
const RING_MID = [0.13, 0.385, 0.635, 0.87];
const RING_NAME = ['Jetzt', 'Heute', 'Diese Woche', 'Später'];   // nur für Screenreader (Regel 2)
const RING_COLOR = ['#FFC93C', '#E06F35', '#8E3B66', '#9AA3BD'];
const ringOf = rho => { const i = RING_MAX.findIndex(m => rho <= m); return i < 0 ? 3 : i; };

/** Steht die Aufgabe im Kreis? Wiederholte nur, wenn ihr Tag erreicht ist. */
function inRadar(t) {
  if (t.repeatRule) return !!t.due && t.due <= Day.today();
  return t.inCircle;
}

/** Ring einer Aufgabe in der Liste (Bänder) bzw. im Kreis */
function taskRho(t, now = new Date()) {
  const today = Day.key(now);
  if (t.due) return t.due < today ? 0.02 : radarRho(t.due, t.dueTime, now);
  if (t.posX != null && t.posY != null) return Math.min(0.97, Math.hypot(t.posX, t.posY));
  return 0.87;
}

function radarItems(tasks, appts, area, now = new Date()) {
  const today = Day.key(now);
  const items = [];
  for (const t of tasks) {
    if (t.areaRaw !== area || t.done || !inRadar(t)) continue;
    if (t.due) {
      items.push({ id: t.uid, kind: 'task', title: t.title, time: t.due === today ? t.dueTime : null, rho: taskRho(t, now), ang: radarAngle(t.uid), dated: true, running: !!t.timerStart, repeats: !!t.repeatRule });
    } else if (t.posX != null && t.posY != null) {
      items.push({ id: t.uid, kind: 'task', title: t.title, time: null, rho: Math.min(0.97, Math.hypot(t.posX, t.posY)), ang: Math.atan2(t.posY, t.posX), dated: false, running: !!t.timerStart, repeats: false });
    } else {
      items.push({ id: t.uid, kind: 'task', title: t.title, time: null, rho: 0.87, ang: radarAngle(t.uid), dated: false, running: !!t.timerStart, repeats: false });
    }
  }
  for (const a of appts) {
    if (a.areaRaw !== area || a.day < today) continue;
    const end = new Date(Day.at(a.day, a.time).getTime() + (a.duration || 60) * 60000);
    if (a.day === today && a.time && end < now) continue;
    items.push({ id: a.uid, kind: 'appt', title: a.title, time: a.day === today ? a.time : null, rho: radarRho(a.day, a.time, now), ang: radarAngle(a.uid), dated: true, running: false, repeats: false });
  }
  for (const it of items) it.ring = ringOf(it.rho);
  return items.sort((a, b) => a.rho - b.rho);
}

/** Platz auf einer Bahn: Winkel behalten, Radius auf die Bahnmitte */
function ringPos(t, ring) {
  const x = t.posX != null ? t.posX : Math.cos(radarAngle(t.uid)) * 0.87;
  const y = t.posY != null ? t.posY : Math.sin(radarAngle(t.uid)) * 0.87;
  const a = Math.atan2(y, x), mid = RING_MID[Math.max(0, Math.min(3, ring))];
  return { posX: Math.cos(a) * mid, posY: Math.sin(a) * mid };
}

/** Standard-Bereich nach der Uhr: werktags 7–18 Uhr Arbeit, sonst Privat */
function defaultArea(now = new Date()) {
  const wd = now.getDay(), h = now.getHours();
  return wd >= 1 && wd <= 5 && h >= 7 && h < 18 ? 'arbeit' : 'privat';
}

if (typeof module !== 'undefined') module.exports = { Day, Dur, Repeats, parseEntry, radarRho, radarAngle, ringOf, inRadar, taskRho, radarItems, ringPos, defaultArea, RING_MID, RING_COLOR, RING_NAME };
