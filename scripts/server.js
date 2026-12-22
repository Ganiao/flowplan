// Tiny zero-dependency viewer server: serves viewer.html, state JSON, SSE stream, and approve/reject.
const http = require('http'), fs = require('fs'), path = require('path'), url = require('url');
const C = require('./common');
const html = path.join(__dirname, 'viewer.html');

function state(run) {
  const id = run || C.currentId();
  if (!id) return { run: null, plan: null, events: [], runs: C.listRuns() };
  let plan = null; try { plan = C.loadPlan(id); } catch {}
  const ev = C.readEvents(id).map((e, i) => {
    const o = { ...e, i };
    for (const [k, n] of [['input', 220], ['output', 320]]) if (o[k] && o[k].length > n) { o[k] = o[k].slice(0, n) + '…'; o.more = true; }
    return o;
  });
  return { run: id, follow: !run, plan, events: ev.slice(-600), total: ev.length, runs: C.listRuns() };
}
function sig(run) {
  const id = run || C.currentId(); if (!id) return 'none';
  const s = f => { try { const st = fs.statSync(f); return st.mtimeMs + ':' + st.size; } catch { return '0'; } };
  return id + s(C.planFile(id)) + s(C.eventsFile(id));
}
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };

http.createServer((req, res) => {
  const u = url.parse(req.url, true), run = u.query.run || null;
  if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return fs.createReadStream(html).pipe(res); }
  if (u.pathname === '/api/ping') return json(res, 200, { ok: 1 });
  if (u.pathname === '/api/event') {
    const id = run || C.currentId(), e = id && C.readEvents(id)[+u.query.i];
    return e ? json(res, 200, e) : json(res, 404, { error: 'not found' });
  }
  if (u.pathname === '/api/state') return json(res, 200, state(run));
  if (u.pathname === '/api/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    let last = '';
    const tick = () => { const s = sig(run); if (s !== last) { last = s; res.write('data: ' + JSON.stringify(state(run)) + '\n\n'); } };
    tick();
    const t = setInterval(tick, 300), hb = setInterval(() => res.write(': hb\n\n'), 15000);
    req.on('close', () => { clearInterval(t); clearInterval(hb); });
    return;
  }
  if (u.pathname === '/api/decision' && req.method === 'POST') {
    let b = ''; req.on('data', c => b += c).on('end', () => {
      try {
        const { action, feedback } = JSON.parse(b || '{}');
        const id = run || C.currentId(), p = C.loadPlan(id);
        if (p.phase !== 'awaiting_approval' && action !== 'cancel') return json(res, 409, { error: 'not awaiting approval' });
        p.phase = { approve: 'running', reject: 'rejected', cancel: 'cancelled' }[action];
        if (!p.phase) return json(res, 400, { error: 'bad action' });
        p.feedback = (feedback || '').trim() || null;
        C.savePlan(id, p); C.appendEvent(id, { type: 'decision', action, feedback: p.feedback, by: 'viewer' });
        json(res, 200, { ok: 1, phase: p.phase });
      } catch (e) { json(res, 500, { error: e.message }); }
    });
    return;
  }
  res.writeHead(404); res.end();
}).listen(C.PORT, '127.0.0.1');
