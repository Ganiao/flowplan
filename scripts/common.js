const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = process.env.FLOWPLAN_HOME || path.join(os.homedir(), '.flowplan');
const RUNS = path.join(ROOT, 'runs');
const PORT = +process.env.FLOWPLAN_PORT || 4747;
const VERSION = '5';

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

module.exports = { VERSION, ROOT, RUNS, PORT, ensure, currentId, setCurrent, runDir, planFile, eventsFile,
  loadPlan, savePlan, appendEvent, readEvents, clip, listRuns };
