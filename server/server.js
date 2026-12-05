#!/usr/bin/env node
// Holding Flow server: keeps your map and sends the Telegram reminders and the weekly summary,
// even when your computer is off. Node.js 18 or newer, no other packages.
//
//   HF_KEY=<your secret key> node server.js
//
// Settings (environment): HF_KEY (required, 16+ characters), PORT (8787), HF_DATA (folder for the data, ./data next to this file)
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const VERSION = '1.3.0';
const PORT = +process.env.PORT || 8787, KEY = process.env.HF_KEY || '';
const DIR = path.resolve(process.env.HF_DATA || path.join(__dirname, 'data'));
const TG = process.env.HF_TELEGRAM_API || 'https://api.telegram.org', TICK = +process.env.HF_TICK_MS || 5 * 60e3;
const MAX_BODY = 25 * 1024 * 1024, BACKUPS = 60;
if (KEY.length < 16) {
  console.error('Set HF_KEY to a secret of 16 or more characters, for example:\n  HF_KEY=$(openssl rand -hex 24) node server.js');
  process.exit(1);
}
const BACKUP_DIR = path.join(DIR, 'backups'), FILE = path.join(DIR, 'structure.json'), NOTIFY = path.join(DIR, 'notify.json'), STATE = path.join(DIR, 'notify-state.json');
fs.mkdirSync(BACKUP_DIR, { recursive: true });
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return d; } };
const writeJSON = (f, o, mode) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o), { mode: mode || 0o600 }); fs.renameSync(f + '.tmp', f); };
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- storage ---------- */
// one copy a day, the last BACKUPS days are kept
function backup(rec) {
  const f = path.join(BACKUP_DIR, new Date().toISOString().slice(0, 10) + '.json');
  if (!fs.existsSync(f)) writeJSON(f, rec);
  fs.readdirSync(BACKUP_DIR).filter(x => /^\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().reverse().slice(BACKUPS).forEach(x => fs.rmSync(path.join(BACKUP_DIR, x), { force: true }));
}
function store(body) {
  const d = body && body.data;
  if (!d || typeof d !== 'object' || !Array.isArray(d.nodes)) throw Object.assign(new Error('no map in the request'), { code: 400 });
  const rec = { data: d, savedAt: Date.now(), appVersion: String(body.version || '') };
  writeJSON(FILE, rec); backup(rec);
  if (body.notify && typeof body.notify === 'object') writeJSON(NOTIFY, body.notify); // holds the bot token: readable by this user only
  return rec;
}

/* ---------- http ---------- */
function authOk(req) {
  const h = String(req.headers.authorization || ''), got = Buffer.from(h.startsWith('Bearer ') ? h.slice(7) : ''), want = Buffer.from(KEY);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function send(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    // the desktop app talks to the server from its own window; the key protects every request
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(obj === undefined ? '' : JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (_) { reject(Object.assign(new Error('not JSON'), { code: 400 })); } });
    req.on('error', reject);
  });
}
const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (req.method === 'OPTIONS') return send(res, 204);
  if (!url.startsWith('/api/')) return send(res, 404, { error: 'not found' });
  if (!authOk(req)) { await new Promise(r => setTimeout(r, 400)); return send(res, 401, { error: 'wrong key' }); }
  try {
    if (url === '/api/health' && req.method === 'GET') {
      const rec = readJSON(FILE, null), n = readJSON(NOTIFY, {}), st = readJSON(STATE, {});
      return send(res, 200, { ok: true, app: 'Holding Flow server', version: VERSION, savedAt: rec ? rec.savedAt : null, notify: { enabled: !!(n.enabled && n.token && n.chatId), lastSent: st.lastSent || null } });
    }
    if (url === '/api/structure' && req.method === 'GET') return send(res, 200, readJSON(FILE, { data: null, savedAt: null }));
    if (url === '/api/structure' && req.method === 'PUT') { const rec = store(await readBody(req)); return send(res, 200, { ok: true, savedAt: rec.savedAt }); }
    return send(res, 404, { error: 'not found' });
  } catch (e) { send(res, e.code || 500, { error: e.message }); }
});

/* ---------- Telegram ---------- */
// the app sends its texts in the user's language; the server only fills in dates and numbers
const fill = (s, vars) => String(s || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
async function tgSend(cfg, text) {
  const r = await fetch(`${TG}/bot${encodeURIComponent(cfg.token)}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: cfg.chatId, text }) });
  const j = await r.json().catch(() => ({})); if (!j.ok) throw new Error(j.description || 'HTTP ' + r.status);
}
function deadlines(d, cfg, today) {
  const compact = new Set((d.categories || []).filter(c => c.compact).map(c => c.id)), out = [];
  (d.nodes || []).forEach(n => {
    if (!n.deadline || compact.has(n.cat)) return;
    const ts = Date.parse(n.deadline + 'T00:00:00Z'); if (!Number.isFinite(ts)) return;
    const days = Math.round((ts - today) / 864e5); if (days <= cfg.days) out.push({ n, days });
  });
  return out.sort((a, b) => a.days - b.days);
}
const fmtDays = (t, d) => d < 0 ? fill(t.over, { n: -d }) : d === 0 ? t.today : d === 1 ? t.tomorrow : fill(t.in, { n: d });
const line = (t, x) => `• ${x.n.deadlineLabel || t.deadline} — ${x.n.name} · ${fmtDays(t, x.days)}`;
// added, changed and removed cards, people and links since a week ago
function weekChanges(d) {
  const old = fs.readdirSync(BACKUP_DIR).filter(x => /^\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().reverse().find(x => Date.parse(x.slice(0, 10)) <= Date.now() - 6.5 * 864e5);
  const prev = old && readJSON(path.join(BACKUP_DIR, old), null)?.data; if (!prev) return null;
  const strip = o => JSON.stringify({ ...o, x: 0, y: 0, collapsed: 0, hx: 0, hy: 0, open: 0 }), c = { a: 0, c: 0, r: 0 };
  [['nodes', strip], ['people', JSON.stringify], ['links', o => `${o.from}>${o.to}:${o.share}`], ['rels', o => `${o.from}>${o.to}:${o.kind}:${o.label}`]].forEach(([k, f]) => {
    const A = new Map((prev[k] || []).map(x => [x.id, f(x)])), B = new Map((d[k] || []).map(x => [x.id, f(x)]));
    B.forEach((v, id) => { if (!A.has(id)) c.a++; else if (A.get(id) !== v) c.c++; }); A.forEach((v, id) => { if (!B.has(id)) c.r++; });
  });
  return c;
}
let busy = false;
async function tick() {
  const cfg = readJSON(NOTIFY, null), rec = readJSON(FILE, null);
  if (busy || !cfg || !cfg.enabled || !cfg.token || !cfg.chatId || !rec || !rec.data) return;
  // the user's local time: reminders go out from 9 a.m.
  const local = new Date(Date.now() + (+cfg.tz || 0) * 60e3); if (local.getUTCHours() < 9) return;
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()), t = cfg.text || {}, st = readJSON(STATE, { sent: {}, lastWeekly: '' });
  st.sent = st.sent || {}; busy = true;
  try {
    if (cfg.deadlines) {
      const steps = [0, 1, 3, 7, 14, 30, 60].filter(x => x <= cfg.days), due = [];
      deadlines(rec.data, cfg, today).forEach(x => { const key = `${x.n.id}|${x.n.deadline}|${x.days < 0 ? 'over' : steps.find(s => s >= x.days) ?? cfg.days}`; if (!st.sent[key]) due.push({ ...x, key }); });
      if (due.length) {
        await tgSend(cfg, [`⏰ ${t.remind}`, ...due.map(x => line(t, x))].join('\n'));
        due.forEach(x => { st.sent[x.key] = 1; }); st.lastSent = Date.now();
        const live = new Set(rec.data.nodes.map(n => `${n.id}|${n.deadline}`)); Object.keys(st.sent).forEach(k => { if (!live.has(k.slice(0, k.lastIndexOf('|')))) delete st.sent[k]; });
        log('reminder sent:', due.length);
      }
    }
    if (cfg.weekly || cfg.noOwner || cfg.income || cfg.changes) {
      const back = (local.getUTCDay() - cfg.weekday + 7) % 7, key = new Date(today - back * 864e5).toISOString().slice(0, 10);
      if (st.lastWeekly !== key) {
        if (st.lastWeekly || !back) {
          const dl = deadlines(rec.data, cfg, today), ch = cfg.changes ? weekChanges(rec.data) : null;
          const text = String(cfg.digest || '').split('\n').flatMap(l => {
            if (l === '{{DEADLINES}}') return dl.length ? dl.map(x => line(t, x)) : [t.noDeadlines];
            if (l === '{{CHANGES}}') return ch ? [fill(t.changes, ch)] : [];
            if (l === '{{INCOME}}') return local.getUTCDate() <= 7 && cfg.incomeText ? [cfg.incomeText] : [];
            return [l];
          }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
          await tgSend(cfg, text); st.lastSent = Date.now(); log('weekly summary sent');
        }
        st.lastWeekly = key;
      }
    }
  } catch (e) { log('telegram:', e.message); } // no connection: the next tick tries again
  finally { writeJSON(STATE, st); busy = false; }
}

server.listen(PORT, () => {
  log(`Holding Flow server ${VERSION} on port ${PORT}, data in ${DIR}`);
  setTimeout(tick, 5000); setInterval(tick, TICK);
});
