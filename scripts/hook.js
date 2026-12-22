#!/usr/bin/env node
// PostToolUse hook: logs every tool call against the running node(s). Costs Claude zero tokens.
const C = require('./common');
let d = '';
process.stdin.on('data', c => d += c).on('end', () => { try { main(JSON.parse(d)); } catch {} process.exit(0); });

function summarize(t, i) {
  return C.clip(i.command || i.file_path || i.query || i.url || i.pattern || i.description || i.prompt || i, 2000);
}

// Edits are logged as - old / + new lines so the viewer can show what changed.
function change(t, i) {
  const pre = (c, x) => String(x || '').split('\n').map(l => c + ' ' + l).join('\n');
  if (t === 'Edit' && i.old_string != null) return pre('-', i.old_string) + '\n' + pre('+', i.new_string);
  if (t === 'MultiEdit' && Array.isArray(i.edits)) return i.edits.map(e => pre('-', e.old_string) + '\n' + pre('+', e.new_string)).join('\n');
  if (t === 'Write' && i.content != null) return pre('+', i.content);
  return null;
}
function main(h) {
  if (process.env.FLOWPLAN_SIDE) return; // Q&A helper session, not the run
  const id = C.currentId(); if (!id) return;
  const p = C.loadPlan(id);
  if (p.phase !== 'running') return;
  if (Date.now() - Date.parse(p.updatedAt) > 2 * 3600e3) return;           // stale run
  if (p.cwd && h.cwd && !h.cwd.startsWith(p.cwd) && !p.cwd.startsWith(h.cwd)) return; // other project
  const i = h.tool_input || {};
  if (h.tool_name === 'Bash' && /flow\.js/.test(i.command || '')) return; // skip our own calls
  const nodes = p.nodes.filter(n => n.status === 'running').map(n => n.id);
  const r = h.tool_response;
  const err = r && typeof r === 'object' && (r.is_error || r.error || r.interrupted);
  C.appendEvent(id, { type: 'tool', nodes, tool: h.tool_name, input: summarize(h.tool_name, i), diff: !err && change(h.tool_name, i) != null || undefined, output: C.clip(!err && change(h.tool_name, i) != null ? change(h.tool_name, i) : r && typeof r === 'object' && (r.stdout != null || r.stderr) ? [r.stdout, r.stderr].filter(Boolean).join('\n') : r, 8000), error: !!err });
}
