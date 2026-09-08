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
| **chat** | automatic | always on screen | `chat post` | — | `chat find` | — | — docked |
| **board item** | automatic | always on screen | `board add` | `board start` `board done` `board drop` `board reopen` `board edit` | `board list` | `board remove` | — docked |
| **channel** | `slack open` (`slack join` first, if refused) | on screen, refreshed on touch | `slack post` `slack reply` | — | `slack list` | — the service's | `close #eng` |
| **service** | — `--apps slack` | — the app's own name | — one app each | — | — | — | — |
| **command** | `sh` | on screen, standing down with age | `sh` | — | — | — | `close w7` |
| **search** | `grep` `glob` `ls` | on screen | re-run it | — | — | — | `close w6` |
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
been trained on. A `delete` action would be a new spelling for something it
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
list is the filesystem. Chat, notes, tasks, the board and the journal are the
only copy of what they hold — or, for the board, the copy the person is
looking at too — so they are docked and cannot be closed.

**Close granularity is not an app's business.** It used to be: an app that held
several things implemented `AppDef.close` and dropped one of them. That is gone
along with the panes, because an app holding several things was the problem. One
file, one window; one command, one window; one search, one window — so closing
one of them is closing a window, and there is one mechanism rather than one per
app. `close` still names the *thing* (`close solver.py`) and the window manager
resolves it to the window showing it; what changed is that there is always such a
window.

## Which windows hold one thing

The split is not "every app is a multi-window app". It is between the two kinds
of window this harness has, and the line falls where it does for a reason.

**Sequence windows hold one object each.** A file, a command, a search. These are
*results* — the agent made one, looked at it, and will not touch it again. They
arrive one at a time, they go cold in the order they arrived, and the screen has
no room for all of them. All three properties are the window manager's to
exploit: paint the cold ones first and they stay byte-identical, stand the
poorest one down to a line, retire the oldest. An app that kept them internally
did all of this worse, and invisibly.

**Docked windows hold a collection, on purpose.** The plan, the notebook, the
log, the conversation. These are not results but *memory*, and a collection is
what they are for — a plan split across nine windows is not a plan. They are
small, they are always on screen, and they change rarely enough that keeping them
whole costs nothing. Where a sequence window is a thing the agent produced, a
docked window is the thing it is thinking with.

So `notes` keeping many notes is not the same shape of mistake as the editor
keeping many files, even though both are "several things in one window". The test
is whether the app is imposing a layout on independent objects, or holding one
object that happens to have parts.

## Open

Because closing is allowed, there has to be a way back that does not depend on
happening to trigger a read: `open <app>`. It also gives a second terminal to
leave a server running in. Reaching for it should stay rare — an app tool opens
its own window when there is none, so `note_add` works with no notes window the
same way `read` works with no editor.
