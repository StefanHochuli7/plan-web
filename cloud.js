// Plan für Windows: Daten aus iCloud (CloudKit JS), dieselben Datensätze wie iPhone und Mac.
// SwiftData legt sie in der privaten Datenbank in der Zone com.apple.coredata.cloudkit.zone ab,
// Datensatztyp CD_<Klasse>, Felder CD_<Eigenschaft> (Apple: «Reading CloudKit Records for Core Data»).
'use strict';

const ZONE = { zoneName: 'com.apple.coredata.cloudkit.zone' };

/** Felder je Klasse mit CloudKit-Typ. B = Bool (als INT64 0/1 gespeichert). */
const SCHEMA = {
  PlanTask: {
    uid: 'STRING', title: 'STRING', body: 'STRING', areaRaw: 'STRING', created: 'TIMESTAMP', order: 'DOUBLE',
    done: 'B', doneOn: 'STRING', inCircle: 'B', posX: 'DOUBLE', posY: 'DOUBLE', labels: 'BYTES', prio: 'INT64',
    due: 'STRING', dueTime: 'STRING', latest: 'STRING', estimate: 'INT64', remindOff: 'B', remindBefore: 'INT64',
    steps: 'BYTES', repeatRule: 'BYTES', cycleFrom: 'STRING', originUID: 'STRING', prevDue: 'STRING', prevCycle: 'STRING',
    spent: 'INT64', timerStart: 'TIMESTAMP',
  },
  Appointment: { uid: 'STRING', title: 'STRING', body: 'STRING', areaRaw: 'STRING', day: 'STRING', time: 'STRING', duration: 'INT64', remindOff: 'B', remindBefore: 'INT64' },
  TimeEntry: { uid: 'STRING', taskUID: 'STRING', title: 'STRING', areaRaw: 'STRING', day: 'STRING', minutes: 'INT64', how: 'STRING' },
  SavedView: { uid: 'STRING', name: 'STRING', areaRaw: 'STRING', labels: 'BYTES', prio: 'INT64', sort: 'STRING' },
};
/** Standardwerte wie in Plan/Model.swift */
const DEFAULTS = {
  PlanTask: () => ({ uid: uuid(), title: '', body: '', areaRaw: 'arbeit', created: Date.now(), order: 0, done: false, doneOn: null, inCircle: true, posX: null, posY: null, labels: [], prio: 4, due: null, dueTime: null, latest: null, estimate: null, remindOff: false, remindBefore: 0, steps: [], repeatRule: null, cycleFrom: null, originUID: null, prevDue: null, prevCycle: null, spent: null, timerStart: null }),
  Appointment: () => ({ uid: uuid(), title: '', body: '', areaRaw: 'arbeit', day: Day.today(), time: null, duration: null, remindOff: false, remindBefore: 0 }),
  TimeEntry: () => ({ uid: uuid(), taskUID: '', title: '', areaRaw: 'arbeit', day: Day.today(), minutes: 0, how: 'hand' }),
};
const BYTES_EMPTY = { labels: [], steps: [], repeatRule: null };

function uuid() { return (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); })).toUpperCase(); }

class Store {
  constructor() {
    this.recs = new Map();        // recordName -> {recordName, recordType, recordChangeTag, fields}
    this.objs = new Map();        // recordName -> JS-Objekt
    this.pending = new Map();     // recordName -> 'save' | 'delete'
    this.listeners = new Set();
    this.status = { state: 'start', text: '' };
    this.formats = {};            // Feld -> erkanntes Format (Diagnose)
    this.emptyBytes = {};         // Feld -> Base64 eines leeren Werts aus echten Daten (Vorlage für neue Datensätze)
    this.timer = null;
  }
  on(fn) { this.listeners.add(fn); }
  emit() { for (const f of this.listeners) f(); }
  setStatus(state, text) { this.status = { state, text }; this.emit(); }

  get tasks() { return [...this.objs.values()].filter(o => o._type === 'PlanTask'); }
  get appts() { return [...this.objs.values()].filter(o => o._type === 'Appointment'); }
  get entries() { return [...this.objs.values()].filter(o => o._type === 'TimeEntry'); }

  // ---- Datensatz <-> Objekt -------------------------------------------------------------------
  fromRecord(rec) {
    const type = rec.recordType.replace(/^CD_/, '');
    const sch = SCHEMA[type];
    if (!sch) return null;
    const o = { _type: type, _name: rec.recordName };
    for (const [k, t] of Object.entries(sch)) {
      const f = rec.fields && rec.fields['CD_' + k];
      const v = f ? f.value : null;
      if (t === 'B') o[k] = !!v;
      else if (t === 'BYTES') {
        const d = Codec.decode(v);
        if (d.format !== 'leer') this.noteFormat(k, d, v);
        o[k] = d.value != null ? this.shape(k, d.value) : (k === 'repeatRule' ? null : []);
        o['_' + k + 'Unknown'] = d.format === 'unbekannt' || d.format === 'keyed';
      } else o[k] = v == null ? null : v;
    }
    return o;
  }
  /** Werte aus den Bytes in die Form der App bringen */
  shape(k, v) {
    if (k === 'labels') return Array.isArray(v) ? v.map(String) : [];
    if (k === 'steps') return Array.isArray(v) ? v.map(s => ({ id: String(s.id || uuid()), text: String(s.text || ''), done: !!s.done })) : [];
    if (k === 'repeatRule') {
      if (!v || typeof v !== 'object' || !v.kind) return null;
      const kind = typeof v.kind === 'object' ? Object.keys(v.kind)[0] : String(v.kind);
      return { kind, weekdays: Array.isArray(v.weekdays) ? v.weekdays.map(Number) : [], dayOfMonth: v.dayOfMonth != null ? Number(v.dayOfMonth) : null };
    }
    return v;
  }
  noteFormat(k, d, b64) {
    const f = this.formats[k] || (this.formats[k] = {});
    f[d.format] = (f[d.format] || 0) + 1;
    const empty = d.value == null || (Array.isArray(d.value) && d.value.length === 0);
    if (empty && (d.format === 'json' || d.format === 'bplist' || d.format === 'keyed') && !this.emptyBytes[k]) this.emptyBytes[k] = b64;
  }
  /** Schreiben nur, wenn alle nicht leeren Werte ein einfaches Format haben (JSON oder bplist) */
  decideWriteFormat() {
    const seen = new Set();
    for (const f of Object.values(this.formats)) for (const fmt of Object.keys(f)) seen.add(fmt);
    if (seen.has('keyed') || seen.has('unbekannt')) { Codec.setWriteFormat(null); return; }
    if (seen.has('json') && !seen.has('bplist')) Codec.setWriteFormat('json');
    else if (seen.has('bplist') && !seen.has('json')) Codec.setWriteFormat('bplist');
    else Codec.setWriteFormat(null);
  }

  toFields(o, base) {
    const sch = SCHEMA[o._type];
    const fields = Object.assign({}, base || {});
    fields.CD_entityName = { value: o._type, type: 'STRING' };
    for (const [k, t] of Object.entries(sch)) {
      const key = 'CD_' + k, v = o[k];
      if (t === 'BYTES') {
        let b64;
        const isEmpty = v == null || (Array.isArray(v) && !v.length);
        if (Codec.canWrite) b64 = isEmpty && k === 'repeatRule' ? null : Codec.encode(v);
        else if (isEmpty && k !== 'repeatRule' && this.emptyBytes[k]) b64 = this.emptyBytes[k];
        else if (isEmpty && k === 'repeatRule') b64 = null;
        else continue;      // Format unbekannt: Feld nicht anfassen
        if (b64 == null) delete fields[key]; else fields[key] = { value: b64, type: 'BYTES' };
        continue;
      }
      if (v == null) { delete fields[key]; continue; }
      if (t === 'B') fields[key] = { value: v ? 1 : 0, type: 'INT64' };
      else if (t === 'TIMESTAMP') fields[key] = { value: typeof v === 'number' ? v : new Date(v).getTime(), type: 'TIMESTAMP' };
      else if (t === 'INT64') fields[key] = { value: Math.round(v), type: 'INT64' };
      else fields[key] = { value: v, type: t };
    }
    return fields;
  }

  /** Darf die PC-Version Datensätze dieses Typs neu anlegen? Nur wenn die Bytes-Felder geschrieben werden können. */
  canCreate(type) {
    if (type !== 'PlanTask') return true;
    return Codec.canWrite || (this.emptyBytes.labels && this.emptyBytes.steps);
  }
  canWriteBytes() { return Codec.canWrite; }

  // ---- Ändern -----------------------------------------------------------------------------------
  create(type, values) {
    const o = Object.assign(DEFAULTS[type](), values, { _type: type, _name: uuid() });
    this.objs.set(o._name, o);
    this.pending.set(o._name, 'save');
    this.emit(); this.flushSoon();
    return o;
  }
  update(o, changes) {
    Object.assign(o, changes);
    this.pending.set(o._name, 'save');
    this.emit(); this.flushSoon();
  }
  remove(o) {
    this.objs.delete(o._name);
    this.pending.set(o._name, this.recs.has(o._name) ? 'delete' : 'drop');
    this.emit(); this.flushSoon();
  }
  flushSoon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 500); }
  findTask(uid) { return this.tasks.find(t => t.uid === uid); }
}

// ---- iCloud -------------------------------------------------------------------------------------
class CloudStore extends Store {
  constructor(cfg) { super(); this.cfg = cfg; this.syncToken = null; this.busy = false; }

  async start() {
    this.loadCache();
    if (!this.cfg.apiToken) { this.setStatus('config', 'Kein API-Schlüssel in config.js.'); return; }
    this.setStatus('connecting', 'Verbinde mit iCloud …');
    await loadScript('https://cdn.apple-cloudkit.com/ck/2/cloudkit.js');
    CloudKit.configure({
      locale: 'de-de',
      containers: [{
        containerIdentifier: this.cfg.container,
        apiTokenAuth: { apiToken: this.cfg.apiToken, persist: true,
          signInButton: { id: 'apple-sign-in-button', theme: 'white-with-outline' }, signOutButton: { id: 'apple-sign-out-button', theme: 'white-with-outline' } },
        environment: this.cfg.environment,
      }],
    });
    this.container = CloudKit.getDefaultContainer();
    this.db = this.container.privateCloudDatabase;
    await this.auth();
  }
  async auth() {
    let user = null;
    try { user = await this.container.setUpAuth(); } catch (e) { this.setStatus('error', 'Anmeldung nicht möglich: ' + errText(e)); return; }
    if (user) { this.signedIn(); return; }
    this.setStatus('signin', 'Mit deiner Apple-ID anmelden, damit Plan deine Daten aus iCloud lädt.');
    this.container.whenUserSignsIn().then(() => this.signedIn()).catch(e => this.setStatus('error', errText(e)));
  }
  signedIn() {
    this.setStatus('sync', 'Lade aus iCloud …');
    this.container.whenUserSignsOut().then(() => { this.clearCache(); this.auth(); });
    this.pull();
    clearInterval(this.poll);
    this.poll = setInterval(() => { if (!document.hidden) this.pull(); }, 20000);
    addEventListener('focus', () => this.pull());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.pull(); });
  }

  async pull() {
    if (this.busy) return;
    this.busy = true;
    try {
      let more = true;
      while (more) {
        const opt = { zoneID: ZONE };
        if (this.syncToken) opt.syncToken = this.syncToken;
        const r = await this.db.fetchRecordZoneChanges(opt);
        if (r.hasErrors) throw r.errors[0];
        const z = r.zones[0];
        for (const rec of z.records) this.apply(rec);
        this.syncToken = z.syncToken;
        more = z.moreComing;
      }
      this.decideWriteFormat();
      this.saveCache();
      this.setStatus('ok', 'iCloud · ' + new Date().toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' }));
    } catch (e) {
      const code = e && (e.serverErrorCode || e.ckErrorCode);
      if (code === 'ZONE_NOT_FOUND') this.setStatus('error', 'In iCloud gibt es noch keine Plan-Daten (Zone fehlt). Erst auf iPhone oder Mac etwas eintragen.');
      else if (code === 'AUTHENTICATION_REQUIRED' || code === 'AUTHENTICATION_FAILED') { this.auth(); }
      else this.setStatus('error', 'Abgleich fehlgeschlagen: ' + errText(e));
    } finally { this.busy = false; }
  }
  apply(rec) {
    if (this.pending.has(rec.recordName)) {          // eigene Änderung noch nicht gesendet: nur Change-Tag übernehmen
      if (!rec.deleted && this.recs.has(rec.recordName)) this.recs.get(rec.recordName).recordChangeTag = rec.recordChangeTag;
      return;
    }
    if (rec.deleted) { this.recs.delete(rec.recordName); this.objs.delete(rec.recordName); return; }
    const o = this.fromRecord(rec);
    if (!o) return;
    this.recs.set(rec.recordName, { recordName: rec.recordName, recordType: rec.recordType, recordChangeTag: rec.recordChangeTag, fields: rec.fields });
    this.objs.set(rec.recordName, o);
  }

  async flush() {
    if (!this.db || this.flushing || !this.pending.size) return;
    this.flushing = true;
    const work = [...this.pending.entries()];
    this.pending.clear();
    const batch = this.db.newRecordsBatch({ zoneID: ZONE });
    const sent = [];
    for (const [name, op] of work) {
      if (op === 'drop') continue;
      const old = this.recs.get(name);
      if (op === 'delete') { if (old) { batch.delete({ recordName: name, recordChangeTag: old.recordChangeTag, zoneID: ZONE }); sent.push([name, op]); } continue; }
      const o = this.objs.get(name);
      if (!o) continue;
      // neue Kopie (erledigte Runde einer Wiederholung): Bytes-Felder unverändert vom Original übernehmen
      let base = old && old.fields;
      if (!old && o._baseFrom && this.recs.has(o._baseFrom)) {
        base = {};
        for (const [k, v] of Object.entries(this.recs.get(o._baseFrom).fields)) if (SCHEMA.PlanTask[k.slice(3)] === 'BYTES') base[k] = v;
      }
      const fields = this.toFields(o, base);
      if (old) batch.replace({ recordName: name, recordType: old.recordType, recordChangeTag: old.recordChangeTag, fields, zoneID: ZONE });
      else batch.create({ recordName: name, recordType: 'CD_' + o._type, fields, zoneID: ZONE });
      sent.push([name, op]);
    }
    if (!sent.length) { this.flushing = false; return; }
    this.setStatus('sync', 'Speichere …');
    try {
      const r = await batch.commit();
      for (const rec of r.records || []) {
        if (rec.deleted) { this.recs.delete(rec.recordName); continue; }
        this.recs.set(rec.recordName, { recordName: rec.recordName, recordType: rec.recordType, recordChangeTag: rec.recordChangeTag, fields: rec.fields });
      }
      const failed = r.hasErrors ? r.errors : [];
      for (const e of failed) {
        // Konflikt: jemand anderes war schneller. Seine Fassung holen, dann nochmals anwenden.
        const name = e.recordName;
        const op = (sent.find(s => s[0] === name) || [])[1];
        if (e.ckErrorCode === 'CONFLICT' || e.serverErrorCode === 'CONFLICT') {
          if (e.serverRecord) this.recs.set(name, { recordName: name, recordType: e.serverRecord.recordType, recordChangeTag: e.serverRecord.recordChangeTag, fields: e.serverRecord.fields });
          if (op) this.pending.set(name, op);
        } else if (e.serverErrorCode === 'NOT_FOUND' && op === 'delete') {
          this.recs.delete(name);
        } else {
          this.setStatus('error', 'Speichern fehlgeschlagen: ' + errText(e));
          if (op) this.pending.set(name, op);
        }
      }
      this.saveCache();
      if (!failed.length) this.setStatus('ok', 'iCloud · gespeichert ' + new Date().toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' }));
    } catch (e) {
      for (const [name, op] of sent) if (!this.pending.has(name)) this.pending.set(name, op);
      this.setStatus('error', 'Speichern fehlgeschlagen: ' + errText(e) + ' – wird wiederholt.');
      setTimeout(() => this.flush(), 15000);
    } finally {
      this.flushing = false;
      if (this.pending.size) this.flushSoon();
    }
  }

  // ---- Zwischenspeicher im Browser (schneller Start; massgeblich bleibt iCloud) ---------------------
  cacheKey() { return 'plan.cloud.' + this.cfg.environment; }
  loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(this.cacheKey()) || 'null');
      if (!c) return;
      this.syncToken = c.syncToken;
      for (const rec of c.records) this.apply(rec);
      this.decideWriteFormat();
    } catch { /* ohne Zwischenspeicher weiter */ }
  }
  saveCache() {
    try { localStorage.setItem(this.cacheKey(), JSON.stringify({ syncToken: this.syncToken, records: [...this.recs.values()] })); } catch { /* voll oder gesperrt */ }
  }
  clearCache() { try { localStorage.removeItem(this.cacheKey()); } catch { } this.recs.clear(); this.objs.clear(); this.syncToken = null; this.emit(); }
  signOut() { const b = document.getElementById('apple-sign-out-button'); const a = b && b.querySelector('a, button, div'); if (a) a.click(); }
}

// ---- Testmodus (?demo): gleiche Logik, Daten nur im Speicher ---------------------------------------
class DemoStore extends Store {
  async start() {
    Codec.setWriteFormat('json');
    const t = Day.today();
    const mk = (title, extra) => this.create('PlanTask', Object.assign({ title, areaRaw: 'arbeit' }, extra));
    mk('Budget 2027 prüfen', { posX: 0.1, posY: 0.05, prio: 1, labels: ['finanzen'] });
    mk('Mails an Team beantworten', ringPos({ uid: 'a1' }, 1));
    mk('Präsentation für Montag', { due: t, dueTime: '16:30', estimate: 60 });
    mk('Workshop vorbereiten', ringPos({ uid: 'b2' }, 2));
    mk('Rapport Q4', { due: Day.add(t, 2) });
    mk('Ablage aufräumen', {});
    mk('Ideen für Teamtag', {});
    mk('Wochenrückblick', { due: t, repeatRule: { kind: 'weekly', weekdays: [Day.isoWeekday(t)] } });
    mk('Alte Notizen sichten', { inCircle: false });
    mk('Einkaufen', { areaRaw: 'privat', posX: 0.3, posY: -0.2 });
    mk('Geburtstagsgeschenk', { areaRaw: 'privat', due: Day.add(t, 4) });
    this.create('Appointment', { title: 'Jour fixe', day: t, time: '15:00', duration: 45 });
    this.pending.clear();
    this.setStatus('ok', 'Testmodus · Daten nur in diesem Fenster');
  }
  flush() { this.pending.clear(); }
}

function loadScript(src) {
  return new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.async = true; s.onload = ok; s.onerror = () => fail(new Error('Skript nicht geladen: ' + src)); document.head.appendChild(s); });
}
function errText(e) { if (!e) return 'unbekannt'; return e.reason || e.serverErrorCode || e.ckErrorCode || e.message || String(e); }
