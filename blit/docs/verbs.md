# The verb matrix

Everything the agent can do is one of six things to some object: **read, write,
edit, search, delete, close** — plus **open**, which almost never has to be said
because reading, writing or running something opens the window its result belongs
in.

Laying the tool set out this way is how the gaps became visible. Each blank below
is either a gap that got filled, or a blank on purpose with a reason.

| object | open | read | write | edit | search | delete | close |
|---|---|---|---|---|---|---|---|
| **file** | automatic | `read` | `write` | `edit` | `grep` `glob` `ls` | `sh rm` | `close <file>` |
| **note** | automatic | always on screen | `note_add` | `note_update` | — small | `note_remove` | — |
| **task** | automatic | always on screen | `task_add` | `task_update` | — small | `task_update dropped` | — |
| **journal** | automatic | `journal_expand` | written for you | — | `journal_find` | — | — |
| **chat** | automatic | always on screen | `chat_say` | — | — | — | — |
| **command** | `sh` | on screen, folding with age | `sh` | — | — | — | `close c3` |
| **window** | `open` | rendered | — | `resize` `scroll_window` `focus` | — | — | `close w4` |

## What the blanks mean

**A sent message cannot be unsent.** `chat` writes and never deletes because the
user has already read it. Offering a retraction would be offering a lie.

**A history you can rewrite is not a history.** The journal is written by the
system, not the agent, and has no edit or delete. Its verbs are the ones that
make a record useful — find, and expand what was folded.

**A dropped task is information.** `task_update status=dropped` says *this was
considered and abandoned*, which is worth more than the row disappearing. So
tasks have no delete, only a status that means one.

**Files are deleted through the shell**, as they are in every agent the model has
been trained on. A `delete` syscall would be a new spelling for something it
already knows how to do.

**Notes cannot be closed.** This is the one blank that took an argument to get
right. `close` is about the screen — a closed file is still on disk, a closed
window opens again — but a note exists nowhere except the window showing it, so
hiding one *is* forgetting it. That is `note_remove`, and it is a different act:
one says *I am done looking at this*, the other says *this was wrong*. They must
not share a spelling, however convenient.

## Closing carries a note

`close` takes an optional `note`, kept after the window is gone. Not to save a
step — `note_add` and `close` fit in one step anyway — but because of *when*.
Once something is closed it is off the screen, and an agent whose only memory is
the screen has nothing left to write from, so a reminder in `close`'s **result**
would arrive one step too late. The parameter is the reminder, and it sits at the
moment the decision is being made.

Two properties keep it honest. It is **optional**, because making the agent
produce a finding before it is allowed to put a file down would tax the exact
behaviour this is trying to buy. And it is taken **before** anything closes, so
mistyping the target does not also cost the agent the thing it was keeping.

## The two rules that follow

**An app is closable exactly when its contents exist somewhere else.** The
editor's files are on disk; the terminal's commands can be run again; the files
list is the filesystem. Chat, notes, tasks and the journal are the only copy of
what they hold, so they are docked and cannot be closed.

**Close granularity is the app's to decide.** Some windows hold one thing and
close whole; some hold several the agent can name, and those implement
`AppDef.close` — the editor drops one file, the terminal drops one command's
output, everything else falls through to closing the window. One verb, `close`,
resolved by what was named rather than by where it lives.

## Open

Because closing is allowed, there has to be a way back that does not depend on
happening to trigger a read: `open <app>`. It also gives a second terminal to
leave a server running in. Reaching for it should stay rare — an app tool opens
its own window when there is none, so `note_add` works with no notes window the
same way `read` works with no editor.
