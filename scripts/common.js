const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = process.env.FLOWPLAN_HOME || path.join(os.homedir(), '.flowplan');
const RUNS = path.join(ROOT, 'runs');
const PORT = +process.env.FLOWPLAN_PORT || 4747;
const VERSION = '6';

const ensure = () => fs.mkdirSync(RUNS, { recursive: true });
const currentId = () => { try { return fs.readFileSync(path.join(ROOT, 'current'), 'utf8').trim() || null; } catch { return null; } };
const setCurrent = id => fs.writeFileSync(path.join(ROOT, 'current'), id);
const runDir = id => path.join(RUNS, id);
const planFile = id => path.join(runDir(id), 'plan.json');
const eventsFile = id => path.join(runDir(id), 'events.jsonl');

function writeJSON(f, o) { const t = f + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); }
const loadPlan = id => JSON.parse(fs.readFileSync(planFile(id), 'utf8'));
function savePlan(id, p) { p.updatedAt = new Date().toISOString(); writeJSON(planFile(id), p); }
function appendEvent(id, e) { fs.appendFileSync(eventsFile(id), JSON.stringify({ ts: new Date().toISOString(), ...e }) + '\n'); }
function readEvents(id) {
  try {
    return fs.readFileSync(eventsFile(id), 'utf8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
function clip(v, n = 300) {
  if (v == null) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + '…' : s;
}
function listRuns(limit = 20) {
  try {
    return fs.readdirSync(RUNS).sort().reverse().slice(0, limit).map(id => {
      try { const p = loadPlan(id); return { id, goal: p.goal, phase: p.phase }; } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

function check(p) { // throws on a bad plan
  if (!p || !Array.isArray(p.nodes) || !p.nodes.length) throw new Error('plan needs nodes[]');
  const by = new Map();
  for (const n of p.nodes) {
    if (!n.id || !n.label) throw new Error('each node needs id+label');
    if (by.has(n.id)) throw new Error('duplicate id ' + n.id);
    by.set(n.id, n); n.after = n.after || [];
  }
  const seen = {}, visit = id => {
    if (seen[id] === 1) throw new Error('cycle at ' + id);
    if (seen[id]) return;
    seen[id] = 1;
    for (const a of by.get(id).after) { if (!by.has(a)) throw new Error(`${id}.after -> unknown ${a}`); visit(a); }
    seen[id] = 2;
  };
  p.nodes.forEach(n => visit(n.id));
}
function downstream(p, id) { // the step plus everything that depends on it
  const out = new Set([id]); let grew = true;
  while (grew) { grew = false; for (const n of p.nodes) if (!out.has(n.id) && n.after.some(a => out.has(a))) { out.add(n.id); grew = true; } }
  return out;
}

module.exports = { check, downstream, VERSION, ROOT, RUNS, PORT, ensure, currentId, setCurrent, runDir, planFile, eventsFile,
  loadPlan, savePlan, appendEvent, readEvents, clip, listRuns };
