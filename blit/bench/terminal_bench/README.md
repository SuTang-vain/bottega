# terminal-bench — viewport next to Claude Code and Codex

[Terminal-Bench](https://github.com/laude-institute/terminal-bench) exists to
compare *harnesses*. The agent is pluggable, the tasks and the grading are not,
and Claude Code, Codex, Aider, Goose, OpenHands and others ship as first-class
adapters. That makes it the only place this experiment can stand next to them on
equal terms: identical tasks, identical containers, identical scoring.

Its tasks are also broader than coding — sysadmin, forensics, data wrangling,
dependency hell, long-horizon exploration (`play-zork`, `blind-maze-explorer`) —
which is where a context that does not grow with time should matter more than it
does on single-file exercises.

## Running it

```sh
pip install uv && git clone https://github.com/laude-institute/terminal-bench /tmp/tb
cd /tmp/tb && uv sync && uv run tb datasets download -d terminal-bench-core==0.1.1

export PYTHONPATH=/path/to/viewport/bench/terminal_bench
export OPENROUTER_API_KEY=...

uv run tb run --dataset terminal-bench-core==0.1.1 \
  --agent-import-path viewport_agent:ViewportAgent \
  --agent-kwarg model_name=anthropic/claude-opus-5 -t hello-world

uv run tb run --dataset terminal-bench-core==0.1.1 \
  --agent-import-path openrouter_agents:ClaudeCodeOpenRouter \
  --agent-kwarg model_name=anthropic/claude-opus-5 -t hello-world
```

## One model, three harnesses

All three agents are pointed at OpenRouter, so the weights, the provider and the
rate limits are shared and the only thing left to differ is the scaffold.
`openrouter_agents.py` subclasses the stock adapters and changes nothing but the
endpoint.

Four things had to be discovered the hard way, and each failed in a way that
named the wrong culprit:

- **Claude Code appends `/v1/messages` itself**, so `ANTHROPIC_BASE_URL` must
  stop at `https://openrouter.ai/api`. With `/api/v1` it posts to `/api/v1/v1/…`,
  gets a 404 HTML page, and reports *"there's an issue with the selected model —
  it may not exist"*.
- **`ANTHROPIC_API_KEY` must not be set.** With both it and `ANTHROPIC_AUTH_TOKEN`
  present the CLI prefers the key, ignores the custom base URL, and produces the
  same misleading model error.
- **A subclass in another repository breaks the setup script lookup.**
  `_get_templated_script_path` resolves templates beside `inspect.getfile(
  self.__class__)`, so it hunts for `claude-code-setup.sh.j2` in *our* directory.
  Returning the stock `.j2` path directly is not a fix either — that skips
  rendering and ships a literal `{{ version }}` to `npm install`.
- **The setup script must not change directory.** It runs in the same shell the
  agent is later started from, so a stray `cd` silently relocates the task: our
  first run created `hello.txt` in the install directory and failed both tests
  while the agent reported success.

## The viewport adapter

`viewport_agent.py` installs Node 24 and this experiment into the task container
from a base64 tarball embedded in the setup script, since the experiment is not
published anywhere. It then runs one command:

```sh
viewport solve --provider openrouter --model <model> --steps 60 --workdir . '<instruction>'
```

`solve` creates a workspace, posts the instruction into the chat window, and
steps until the agent yields. The workspace itself lives in a temp directory, so
a task never sees the harness's own state among its files.
