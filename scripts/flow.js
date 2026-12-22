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

function validate(p) {
  if (!p || !Array.isArray(p.nodes) || !p.nodes.length) die('plan needs nodes[]');
  const ids = new Set();
  for (const n of p.nodes) {
    if (!n.id || !n.label) die('each node needs id+label');
    if (ids.has(n.id)) die('duplicate id ' + n.id);
    ids.add(n.id);
  }
  for (const n of p.nodes) {
    n.after = n.after || [];
    for (const a of n.after) if (!ids.has(a)) die(`${n.id}.after -> unknown ${a}`);
  }
  // cycle check
  const seen = {}, visit = id => {
    if (seen[id] === 1) die('cycle at ' + id);
    if (seen[id] === 2) return;
    seen[id] = 1; p.nodes.find(n => n.id === id).after.forEach(visit); seen[id] = 2;
  };
  p.nodes.forEach(n => visit(n.id));
}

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

function cur() { const id = C.currentId(); if (!id) die('no active plan'); return [id, C.loadPlan(id)]; }
function node(p, id) { const n = p.nodes.find(n => n.id === id); if (!n) die('unknown node ' + id); return n; }
const ready = p => p.nodes.filter(n => n.status === 'pending' && n.after.every(a => ['done', 'skipped'].includes(node(p, a).status))).map(n => n.id);

function setNode(status, field) {
  const [id, p] = cur();
  if (p.phase !== 'running') die('plan not approved (phase=' + p.phase + ')');
  const n = node(p, args[0]);
  n.status = status;
  if (args[1] != null) n[field] = C.clip(args.slice(1).join(' '), 2000);
  if (status === 'running') n.startedAt = now(); else n.endedAt = now();
  C.savePlan(id, p); C.appendEvent(id, { type: 'node', node: n.id, status });
  const r = ready(p);
  console.log(`ok ${n.id}=${status}` + (status !== 'running' ? ` next:${r.join(',') || '-'}` : ''));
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
        Object.assign(n, o && old.phase === 'running' ? { status: o.status, input: o.input, output: o.output, startedAt: o.startedAt, endedAt: o.endedAt } : { status: 'pending' });
      });
      const np = { ...old, ...p, revision: old.revision + 1, feedback: null, phase: keep && old.phase === 'running' ? 'running' : 'awaiting_approval' };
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
        if (p.phase === 'running') { console.log('APPROVED' + (p.feedback ? ' note: ' + p.feedback : '') + ` start:${ready(p).join(',')}`); process.exit(0); }
        if (p.phase === 'rejected') { console.log('CHANGES: ' + (p.feedback || '(none given)')); process.exit(2); }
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
    case 'start': setNode('running', 'input'); break;
    case 'done': setNode('done', 'output'); break;
    case 'fail': setNode('failed', 'output'); break;
    case 'skip': setNode('skipped', 'output'); break;
    case 'finish': {
      const [id, p] = cur();
      p.phase = p.nodes.some(n => n.status === 'failed') ? 'failed' : 'done';
      p.summary = args.join(' ') || null; p.finishedAt = now();
      C.savePlan(id, p); C.appendEvent(id, { type: 'finish', phase: p.phase });
      console.log('ok ' + p.phase); break;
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
      console.log('usage: flow.js init|revise|wait|approve|reject|start|done|fail|skip|note|finish|cancel|status|open');
  }
})();
