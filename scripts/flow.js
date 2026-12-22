#!/usr/bin/env node
// flowplan CLI. Output is deliberately terse (one line) to save tokens.
const fs = require('fs'), path = require('path'), http = require('http'), { spawn, execSync } = require('child_process');
const C = require('./common');
const [cmd, ...args] = process.argv.slice(2);
const die = (m, code = 1) => { console.log('ERR ' + m); process.exit(code); };
const now = () => new Date().toISOString();

function readInput(a) {
  const raw = !a || a === '-' ? fs.readFileSync(0, 'utf8') : fs.existsSync(a) ? fs.readFileSync(a, 'utf8') : a;
  try { return JSON.parse(raw); } catch (e) { die('bad JSON: ' + e.message); }
}

function validate(p) { try { C.check(p); } catch (e) { die(e.message); } }

// resolves: false (no server) | 'old' (different version) | true (current)
const ping = () => new Promise(r => {
  const q = http.get({ host: '127.0.0.1', port: C.PORT, path: '/api/ping', timeout: 400 }, s => {
    let b = ''; s.on('data', c => b += c).on('end', () => { try { r(JSON.parse(b).v === C.VERSION ? true : 'old'); } catch { r('old'); } });
  });
  q.on('error', () => r(false)); q.on('timeout', () => { q.destroy(); r(false); });
});
const shutdown = () => new Promise(r => { const q = http.request({ host: '127.0.0.1', port: C.PORT, path: '/api/shutdown', method: 'POST', timeout: 800 }, s => { s.resume(); s.on('end', r); }); q.on('error', r); q.on('timeout', () => { q.destroy(); r(); }); q.end(); });

async function ensureServer() {
  const st = await ping();
  if (st === true) return;
  if (st === 'old') {
    await shutdown();
    for (let i = 0; i < 15 && await ping(); i++) await new Promise(r => setTimeout(r, 100));
    if (await ping()) { killPort(); for (let i = 0; i < 15 && await ping(); i++) await new Promise(r => setTimeout(r, 100)); }
  }
  spawn(process.execPath, [path.join(__dirname, 'server.js')], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 100)); if (await ping() === true) return; }
  die('viewer server failed to start');
}

function killPort() { // fallback for servers too old to accept /api/shutdown
  const sh = c => { try { return execSync(c, { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return ''; } };
  if (process.platform === 'win32') {
    const pids = new Set(sh('netstat -ano -p tcp').split('\n').filter(l => l.includes('127.0.0.1:' + C.PORT + ' ') && /LISTENING/.test(l)).map(l => l.trim().split(/\s+/).pop()));
    pids.forEach(p => sh('taskkill /PID ' + p + ' /F'));
  } else {
    const pids = sh(`lsof -ti tcp:${C.PORT} -sTCP:LISTEN`).split(/\s+/).filter(Boolean);
    if (pids.length) pids.forEach(p => { try { process.kill(+p); } catch {} }); else sh(`fuser -k ${C.PORT}/tcp`);
  }
}

function openBrowser(url) {
  if (process.env.FLOWPLAN_NO_OPEN || process.argv.includes('--no-open')) return;
  const c = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(c[0], c[1], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch {}
}

const edits = p => ((p.edits || []).length ? '\nUSER EDITED THE PLAN: ' + p.edits.join('; ') : '');
function cur() { const id = C.currentId(); if (!id) die('no active plan'); return [id, C.loadPlan(id)]; }
function node(p, id) { const n = p.nodes.find(n => n.id === id); if (!n) die('unknown node ' + id); return n; }
const ready = p => p.nodes.filter(n => n.status === 'pending' && n.after.every(a => ['done', 'skipped'].includes(node(p, a).status))).map(n => n.id);

// Things the user did in the viewer that Claude has not heard about yet. Printed once.
function news(id, p) {
  const m = p.inbox || []; if (!m.length) return '';
  p.inbox = []; C.savePlan(id, p);
  return '\n' + m.map(x => `RETRY ${x.node}${x.hint ? ' hint: ' + x.hint : ''}`).join('\n');
}
async function setNode(status, field) {
  let files = null; const fi = args.indexOf('--files');
  if (fi >= 0) files = args.splice(fi, 2)[1];
  let [id, p] = cur();
  if (p.phase !== 'running') die('plan not approved (phase=' + p.phase + ')');
  let n = node(p, args[0]);
  if (status === 'running') { // the user can pause the run, or put a stop in front of one step
    for (const t0 = Date.now(); p.paused || n.hold;) {
      if (n.waiting !== true) { n.waiting = true; C.savePlan(id, p); }
      if (Date.now() - t0 > (+process.env.FLOWPLAN_HOLD || 100) * 1000) { console.log('HOLD user paused before ' + n.id); process.exit(3); }
      await new Promise(r => setTimeout(r, 700));
      p = C.loadPlan(id); n = node(p, args[0]);
      if (p.phase !== 'running') die('plan is ' + p.phase);
    }
    delete n.waiting; n.startedAt = now(); delete n.endedAt; delete n.output; delete n.answer;
  } else n.endedAt = now();
  n.status = status;
  if (args[1] != null) n[field] = C.clip(args.slice(1).join(' '), 2000);
  if (files) n.files = files.split(',').map(f => path.resolve(f.trim())).filter(f => fs.existsSync(f) || console.log('missing file ' + f));
  C.savePlan(id, p); C.appendEvent(id, { type: 'node', node: n.id, status });
  console.log(`ok ${n.id}=${status}` + (status !== 'running' ? ` next:${ready(p).join(',') || '-'}` : n.note ? ' user note: ' + n.note : '') + news(id, p));
}

(async () => {
  switch (cmd) {
    case 'init': {
      C.ensure();
      const p = readInput(args.find(a => a !== '--no-open')); validate(p);
      const slug = (p.goal || 'plan').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/-$/, '');
      const id = now().replace(/[-:T]/g, '').slice(0, 14) + '-' + slug;
      fs.mkdirSync(C.runDir(id), { recursive: true });
      p.nodes.forEach(n => { n.status = 'pending'; });
      Object.assign(p, { id, phase: 'awaiting_approval', revision: 1, cwd: process.cwd(), createdAt: now() });
      C.savePlan(id, p); C.setCurrent(id); C.appendEvent(id, { type: 'plan', revision: 1 });
      await ensureServer();
      const url = `http://localhost:${C.PORT}/`;
      openBrowser(url);
      console.log(`ok ${p.nodes.length} nodes ${url}`);
      break;
    }
    case 'revise': { // replace nodes; keeps status of unchanged ids. --keep-approval for minor mid-run edits
      const [id, old] = cur();
      const keep = args.includes('--keep-approval');
      const p = readInput(args.find(a => a !== '--keep-approval')); validate(p);
      p.nodes.forEach(n => {
        const o = old.nodes.find(x => x.id === n.id);
        Object.assign(n, o && old.phase === 'running' ? { ...o, ...n, status: o.status } : { note: o && o.note, hold: o && o.hold, status: 'pending' });
      });
      const np = { ...old, ...p, revision: old.revision + 1, feedback: null, edits: [], phase: keep && old.phase === 'running' ? 'running' : 'awaiting_approval' };
      C.savePlan(id, np); C.appendEvent(id, { type: 'plan', revision: np.revision });
      await ensureServer();
      console.log(`ok rev${np.revision} ${np.phase}`);
      break;
    }
    case 'wait': { // blocks until user decides in the viewer
      const limit = (+args[0] || 570) * 1000, t0 = Date.now();
      const [id] = cur();
      while (Date.now() - t0 < limit) {
        const p = C.loadPlan(id);
        if (p.phase === 'running') { console.log('APPROVED' + (p.feedback ? ' note: ' + p.feedback : '') + ` start:${ready(p).join(',')}` + edits(p)); process.exit(0); }
        if (p.phase === 'rejected') { console.log('CHANGES: ' + (p.feedback || '(none given)') + edits(p)); process.exit(2); }
        if (p.phase === 'cancelled') { console.log('CANCELLED'); process.exit(4); }
        await new Promise(r => setTimeout(r, 800));
      }
      console.log('WAITING'); process.exit(3);
    }
    case 'approve': case 'reject': {
      const [id, p] = cur();
      p.phase = cmd === 'approve' ? 'running' : 'rejected'; p.feedback = args.join(' ') || null;
      C.savePlan(id, p); C.appendEvent(id, { type: 'decision', action: cmd, feedback: p.feedback });
      console.log('ok ' + p.phase); break;
    }
    case 'start': await setNode('running', 'input'); break;
    case 'done': await setNode('done', 'output'); break;
    case 'fail': await setNode('failed', 'output'); break;
    case 'skip': await setNode('skipped', 'output'); break;
    case 'finish': {
      const [id, p] = cur();
      p.phase = p.nodes.some(n => n.status === 'failed') ? 'failed' : 'done';
      p.summary = args.join(' ') || null; p.finishedAt = now();
      C.savePlan(id, p); C.appendEvent(id, { type: 'finish', phase: p.phase });
      console.log('ok ' + p.phase); break;
    }
    case 'answer': { // wait for the user to finish a "your turn" step in the viewer
      const limit = (+args[1] || 570) * 1000, t0 = Date.now();
      while (Date.now() - t0 < limit) {
        const [id, p] = cur(), n = node(p, args[0]);
        if (p.phase !== 'running') { console.log('STOPPED ' + p.phase); process.exit(4); }
        if (n.status === 'done') { console.log(`ANSWER ${n.id}: ${n.answer || n.output || 'done'} next:${ready(p).join(',') || '-'}` + news(id, p)); process.exit(0); }
        await new Promise(r => setTimeout(r, 800));
      }
      console.log('WAITING'); process.exit(3);
    }
    case 'listen': { // after a failure or the end: wait for the user to press Retry
      const limit = (+args[0] || 570) * 1000, t0 = Date.now();
      while (Date.now() - t0 < limit) {
        const [id, p] = cur(), t = news(id, p);
        if (t) { console.log(t.trim() + ` next:${ready(p).join(',') || '-'}`); process.exit(0); }
        await new Promise(r => setTimeout(r, 800));
      }
      console.log('WAITING'); process.exit(3);
    }
    case 'note': { // optional one-line reasoning note, attached to running step(s)
      const [id, p] = cur();
      C.appendEvent(id, { type: 'note', nodes: p.nodes.filter(n => n.status === 'running').map(n => n.id), text: C.clip(args.join(' '), 1000) });
      console.log('ok'); break;
    }
    case 'cancel': {
      const [id, p] = cur(); p.phase = 'cancelled'; C.savePlan(id, p); C.appendEvent(id, { type: 'finish', phase: 'cancelled' });
      console.log('ok cancelled'); break;
    }
    case 'status': {
      const [, p] = cur();
      console.log(`${p.phase} rev${p.revision} ` + p.nodes.map(n => `${n.id}:${n.status[0]}`).join(' ') + ` next:${ready(p).join(',') || '-'}`);
      break;
    }
    case 'open': await ensureServer(); openBrowser(`http://localhost:${C.PORT}/`); console.log('ok'); break;
    case 'serve': require('./server.js'); break;
    default:
      console.log('usage: flow.js init|revise|wait|approve|reject|start|done|fail|skip|note|answer|listen|finish|cancel|status|open');
  }
})();
