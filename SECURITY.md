# Security

## What this software does to your machine

bottega is an agent harness. The agent it runs is a language model, and the
model acts through tools that have the same power you do:

- **`sh` runs any shell command**, as your user, with your environment, in the
  working directory you point it at. There is no allowlist, no approval
  prompt and no sandbox. The command's output goes back to the model.
- **`read`, `write` and `edit` reach any path** the process can reach,
  relative to the working directory or absolute. Nothing confines them to the
  project.
- **API keys are read from the environment and from the store's `.env`**
  (`~/.bottega/.env`; `BOTTEGA_HOME` moves the store). Every variable in that file is
  loaded into the process; one already exported in the shell wins. A `.env` in
  the working directory is never read. The desktop writes keys to that file
  with mode `0600`.
- **Chat integrations act as the account whose token you give them.** A Slack
  token is a permission model; the agent can post as that account in every
  channel the token can see. The token lives in `~/.bottega/.env` as
  `BOTTEGA_KEY_SLACK_TOKEN`, put there by the desktop's **Settings › Apps** or
  by hand; an app's other settings go to `~/.bottega/apps.json`, written with
  the same mode. Neither file is read from the working directory.

What the model does with these tools is decided by the model, from the task
you give it and from **everything it reads**: a file in the repository, a
command's output, a message in a channel. Text in any of those can instruct
the model, and the model may follow it. Treat every input the agent can see
as untrusted, because the agent will not.

## How to run it safely

- Run it in a **container, a VM, or a disposable checkout**, with only the
  files it needs and only the keys it needs. This is the recommended way to
  run it against code you did not write.
- Give it **a key with a spending limit**. A run that loops costs money until
  something stops it; the step and time limits in the runtime are a backstop,
  not a budget.
- Do not point it at a working directory that contains secrets, and do not
  keep unrelated secrets in a `.env` on the path above it.
- Read what it did. The journal window, the trajectory (`BOTTEGA_TRACE_DIR`)
  and the desktop's frame inspector exist so that nothing the agent did is
  invisible afterwards.

The desktop's renderer runs sandboxed with context isolation, cannot
navigate away from the app's own page or open windows, accepts messages
from the main process only from that page, and shows raw HTML in the model's
text as text. Those are the browser-side protections; none of them constrain
what the agent does to the filesystem or the shell.

## Reporting a vulnerability

If you find a way for the agent, a task, or a file it reads to do something
this document does not describe — escape a stated boundary, read a key it
should not see, execute in the desktop's page — please report it privately
rather than in a public issue. Open a
[private security advisory](https://github.com/botiverse/umwelt/security/advisories/new)
on GitHub, or email the maintainer listed in `package.json`. You will get an
acknowledgement within a week.

Reports about the model doing something harmful *with* the access described
above are not vulnerabilities in this software; they are what the first
section is for. Bugs in the limits — a step cap that does not stop, a timeout
that does not fire — are, and are welcome.
