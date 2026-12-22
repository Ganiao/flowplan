# flowplan

n8n-style plan viewer for Claude Code. Claude drafts a plan as a flow graph, you approve it in the browser, then you watch each step light up as it runs.

![flowplan running](docs/running.png)

Live log, expanded:

![live log](docs/log.png)

Light theme (toggle top-right):

![flowplan light](docs/light.png)

## Install
```bash
git clone https://github.com/Ganiao/flowplan && node flowplan/install.js
```
Restart Claude Code, then: `/flowplan <your task>`

## How it works
- **Plan** → Claude writes nodes + dependencies; the viewer opens at `localhost:4747`
- **Approve** → click *Approve & run* or *Request changes*. Nothing runs before approval
- **Run** → nodes glow while running, packets flow along active wires, click a node for input/output and tool calls
- **Live log** drawer (bottom, or press `L`): every step, tool call and AI note in order; click a row to expand the full command + output
- A `PostToolUse` hook logs tool calls automatically, so progress tracking costs Claude no tokens

Zero dependencies, just Node. Runs history stored in `~/.flowplan/`.
