---
name: flowplan
description: Plan a multi-step task as a visual flow graph, wait for the user to approve it in the browser viewer, then execute node by node with live status. Use when the user types /flowplan or asks to "plan first", "show me the plan", or run a task as a flow.
---

# flowplan

CLI: `F=~/.claude/skills/flowplan/scripts/flow.js` (each command prints one line; don't read the scripts).

## 1. Plan
Explore only as much as needed to plan well. Then write a compact plan and pipe it in:

```bash
node $F init - <<'EOF'
{"goal":"<short goal>","nodes":[
 {"id":"a","label":"<≤24 chars>","icon":"📄","kind":"research","description":"<plain words, ≤40 chars>"},
 {"id":"b","label":"...","icon":"🎥","kind":"you","after":["a"]},
 {"id":"c","label":"...","after":["a"]},
 {"id":"d","label":"...","after":["b","c"]}]}
EOF
```
- `icon`: one emoji that shows THIS step's subject (🎥 record videos, 📊 chart, 🧪 tests). `kind`: research|build|run|test|write|decide|you (`you` = the user must do it).
- `options`: for a choice the user makes, e.g. `"kind":"decide","options":["RTMPose","ViTPose"]` (≤4, short). They become buttons. For options only known later, `revise --keep-approval` with them before starting the step.
- `description`: plain-language, ≤40 chars, readable by a non-coder (it's shown on the card).
- 4–12 nodes, each one verifiable outcome. `after` = dependencies (independent branches allowed). Short ids.
- **Where to show it:** if you have a built-in browser / preview pane tool (e.g. Claude desktop app's `Claude_Browser` navigate or preview tools), run `init --no-open -` and open `http://localhost:4747` in that pane so the user sees it inside the app. Otherwise plain `init -` opens their system browser.
- Tell the user in ONE line: "Plan is in the viewer, approve to run." Don't restate the plan in chat.

## 2. Wait for approval (never execute before APPROVED)
`node $F wait` (Bash timeout 600000). Output:
- `APPROVED [note: …] start:a` → go to step 3 (respect any note).
- `CHANGES: <feedback>` → fix plan, `node $F revise - <<'EOF' {...full plan...} EOF`, then wait again.
- `USER EDITED THE PLAN: …` may follow either one. The saved plan already has the edits: follow it, don't undo them.
- `WAITING` → run wait again. `CANCELLED` → stop.
- If the user approves in chat instead, run `node $F approve`.

## 3. Execute
For each node in `next:` order:
`node $F start <id> "<input, short>"` → do the work → `node $F done <id> "<result: first line ≤40 chars, plain words>"`
`user note: …` on start = an instruction from the user for that step. `HOLD` = the user paused: run the same `start` again until it says ok; do no other work on the plan meanwhile.
If the step made a chart, table, image or text the user should see, add `--files out.png,scores.csv` to `done` (they appear in the viewer).
(or `fail <id> "<error>"` / `skip <id> "<why>"`). Tool calls are logged automatically by a hook; don't narrate them.
- Optional `node $F note "<why, 1 line>"` only for real decisions (picked X over Y, changed approach, hit a blocker). Max ~1 per step.
- `kind:you` step or one with `options`: start it, tell the user in chat what to do, then run `node $F answer <id>` as a background command. `ANSWER <id>: …` = they answered in the viewer and the step is already done; use the answer. If they answer in chat instead, run `done` yourself. `WAITING` → run it again.
- `RETRY <id> hint: …` can appear after any command: the user reset that step and the ones after it. Redo from there, following the hint.
- Step failed and nothing else can run: tell the user, then run `node $F listen` in the background; it prints `RETRY …` when they press Retry. If the user says "check flowplan", run `node $F listen 5`.
- Small unplanned step: `revise --keep-approval`. Big change of direction: `revise` (needs re-approval) and wait.
- End: `node $F finish "<one-line summary>"`, then give the user a short result in chat.
