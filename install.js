#!/usr/bin/env node
// One-command install: copies the skill to ~/.claude/skills/flowplan and registers the PostToolUse hook.
const fs = require('fs'), path = require('path'), os = require('os');
const dest = path.join(os.homedir(), '.claude', 'skills', 'flowplan');
fs.mkdirSync(path.join(dest, 'scripts'), { recursive: true });
for (const f of ['SKILL.md', ...fs.readdirSync(path.join(__dirname, 'scripts')).map(f => 'scripts/' + f)])
  fs.copyFileSync(path.join(__dirname, f), path.join(dest, f));
const sf = path.join(os.homedir(), '.claude', 'settings.json');
let s = {}; try { s = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch {}
const cmd = `node "${path.join(dest, 'scripts', 'hook.js')}"`;
s.hooks = s.hooks || {}; s.hooks.PostToolUse = s.hooks.PostToolUse || [];
if (!JSON.stringify(s.hooks.PostToolUse).includes('flowplan')) {
  s.hooks.PostToolUse.push({ matcher: '*', hooks: [{ type: 'command', command: cmd, timeout: 5 }] });
  if (fs.existsSync(sf)) fs.copyFileSync(sf, sf + '.bak');
  fs.writeFileSync(sf, JSON.stringify(s, null, 2));
}
console.log('Installed to ' + dest + '\nRestart Claude Code, then try:  /flowplan <your task>');
