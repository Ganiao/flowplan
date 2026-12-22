// Tiny zero-dependency viewer server: serves viewer.html, state JSON, SSE stream, and approve/reject.
const http = require('http'), fs = require('fs'), path = require('path'), url = require('url'), { spawn } = require('child_process');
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

// --- "Ask about this step": answered by a separate read-only headless Claude, so the main run is never interrupted
const ASK_MODEL = process.env.FLOWPLAN_ASK_MODEL || 'haiku';
const CLAUDE = process.env.FLOWPLAN_CLAUDE || 'claude';
function buildPrompt(p, n, events, q) {
  const cl = (s, k) => C.clip(s || '', k);
  const mine = events.filter(e => (e.nodes || []).includes(n.id) || e.node === n.id);
  const tools = mine.filter(e => e.type === 'tool').slice(-15).map(e => `- ${e.tool}: ${cl(e.input, 300)}\n  → ${cl(e.output, 600)}`).join('\n');
  const notes = mine.filter(e => e.type === 'note').map(e => '- ' + e.text).join('\n');
  const qa = mine.filter(e => e.type === 'qa').slice(-6).map(e => `Q: ${e.q}\nA: ${e.a}`).join('\n\n');
  return `You explain one step of an AI agent's plan to the user who is watching it run. Be brief and plain (under ~120 words unless asked for more), reply in the language of the question. You may read project files to answer, but never change anything. If the question is really a change request, say they can use "Request changes" (before approval) or tell the main Claude Code chat.

GOAL: ${p.goal || ''}
PLAN PHASE: ${p.phase}
STEPS: ${p.nodes.map((x, i) => `${i + 1}. [${x.status}] ${x.label}${x.after.length ? ' (after ' + x.after.join(',') + ')' : ''}`).join('; ')}

THIS STEP: ${n.label} (id ${n.id}, status ${n.status}, tool ${n.tool || '-'})
Description: ${n.description || '-'}
Input: ${cl(n.input, 800) || '-'}
Output: ${cl(n.output, 1500) || '-'}
AI notes:\n${notes || '-'}
Tool calls so far:\n${tools || '-'}
${qa ? '\nEARLIER Q&A ABOUT THIS STEP:\n' + qa : ''}

USER QUESTION: ${q}`;
}
function askClaude(prompt, cwd) {
  return new Promise(resolve => {
    const env = { ...process.env, FLOWPLAN_SIDE: '1' };
    delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT; // allow launching from inside a Claude Code session
    let out = '', err = '', done = false;
    const finish = r => { if (!done) { done = true; resolve(r); } };
    let ch;
    try {
      ch = spawn(CLAUDE, ['-p', '--model', ASK_MODEL, '--max-turns', '4', '--allowedTools', 'Read,Grep,Glob', '--disallowedTools', 'Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch'],
        { cwd: cwd && fs.existsSync(cwd) ? cwd : undefined, env, shell: process.platform === 'win32' });
    } catch (e) { return finish({ error: e.message }); }
    const t = setTimeout(() => { ch.kill(); finish({ error: 'Timed out after 120s' }); }, 120000);
    ch.stdout.on('data', d => out += d); ch.stderr.on('data', d => err += d);
    ch.on('error', e => { clearTimeout(t); finish({ error: e.code === 'ENOENT' ? `"${CLAUDE}" not found on PATH (set FLOWPLAN_CLAUDE)` : e.message }); });
    ch.on('close', code => { clearTimeout(t); finish(code === 0 && out.trim() ? { answer: out.trim() } : { error: C.clip(err.trim() || out.trim() || 'exit ' + code, 400) }); });
    ch.stdin.end(prompt);
  });
}
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };

http.createServer((req, res) => {
  const u = url.parse(req.url, true), run = u.query.run || null;
  if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return fs.createReadStream(html).pipe(res); }
  if (u.pathname === '/api/ping') return json(res, 200, { ok: 1, v: C.VERSION });
  if (u.pathname === '/api/shutdown' && req.method === 'POST') { json(res, 200, { ok: 1 }); return setTimeout(() => process.exit(0), 50); }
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
  if (u.pathname === '/api/ask' && req.method === 'POST') {
    let b = ''; req.on('data', c => b += c).on('end', async () => {
      try {
        const { node, question } = JSON.parse(b || '{}');
        const id = run || C.currentId(), p = C.loadPlan(id), n = p.nodes.find(x => x.id === node);
        const q = (question || '').trim().slice(0, 2000);
        if (!n || !q) return json(res, 400, { error: 'need node and question' });
        C.appendEvent(id, { type: 'ask', node, q });
        const r = await askClaude(buildPrompt(p, n, C.readEvents(id), q), p.cwd);
        C.appendEvent(id, { type: 'qa', node, q, a: r.answer || null, error: r.error || null });
        json(res, 200, r);
      } catch (e) { json(res, 500, { error: e.message }); }
    });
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
