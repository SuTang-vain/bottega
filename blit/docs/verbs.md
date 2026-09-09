# The verb matrix

Everything the agent can do is one of six things to some object: **read, write,
edit, search, delete, close** — plus **open**, which almost never has to be said
because reading, writing or running something opens the window its result belongs
in.

A verb is declared by its app, and core decides how it is spelled. A standard
app's verb is a tool named `<app>_<verb>` — `tasks_add`, `board_set` — except
the seven the prompt teaches by the bare names every agent knows: `read`,
`write`, `edit`, `ls`, `glob`, `grep`, `sh`. An installable app's verbs, Slack's,
are one line each through the tool `app(app, input)`: `app(slack, "post #eng
the deploy is green")`. The window controls are core's own. How the two doors
work is in [`../README.md`](../README.md#a-verb-and-the-two-doors-to-it).

Laying the set out this way is how the gaps became visible. Each blank below
is either a gap that got filled, or a blank on purpose with a reason.

| object | open | read | write | edit | search | delete | close |
|---|---|---|---|---|---|---|---|
| **file** | automatic | `read` | `write` | `edit` | `grep` `glob` `ls` | `sh rm` | `close <file>` |
| **note** | automatic | always on screen | `notes_add` | `notes_update` | — small | `notes_remove` | — locked |
| **plan item** (`tasks`) | automatic | always on screen | `tasks_add` | `tasks_set` `tasks_edit` | `tasks_list` — small | `tasks_remove`; `tasks_set dropped` keeps the row | — locked |
| **board item** | automatic | always on screen | `board_add` | `board_set` `board_edit` | `board_list` — small | `board_remove`; `board_set dropped` keeps the row | — locked |
| **journal** | automatic | `journal_expand` | written for you | — | `journal_find` | — | — locked |
| **chat** | automatic | always on screen | `chat_post` | — | `chat_find` | — | — locked |
| **channel** | `open <channel>` (`join` first, if refused) | on screen; `refresh` re-reads it | `post` `reply` | — | `list` `find` `thread` | — the service's | `close #eng` |
| **service** | — `--apps slack` | — the app's own name | — one app each | — | — | — | — |
| **command** | `sh` | on screen, standing down with age | `sh` | — | — | — | `close w7` |
| **search** | `grep` `glob` `ls` | on screen | re-run it | — | — | — | `close w6` |
| **window** | `open` | rendered | — | `resize` `scroll_window` `focus` | — | — | `close w4` |

## Every verb

Generated from the apps' declarations: the tool as the model calls it, with
required parameters bare and optional ones marked `?`, or the line an installed
app takes; whether the verb only looks, which stall detection and the idle
clock skip; and the first sentence of its description.

| app | as called | does | what |
|---|---|---|---|
| `chat` | `chat_post(text)` | changes | Say it to them; this is the only thing they ever see. |
| `chat` | `chat_find(query)` | looks | Search the conversation. |
| `chat` | `chat_refresh()` | looks | Re-read the conversation. |
| `files` | `ls(path?)` | looks | List a directory in the files window. |
| `files` | `grep(pattern, path?, include?, context?, mode?)` | looks | Search files for a regular expression, recursively from a path. |
| `files` | `glob(pattern, path?)` | looks | Find files by path pattern — `**/*.test.ts`, `src/**`, `*.py`. |
| `editor` | `read(path, offset?, limit?)` | looks | Read a file, or part of one. |
| `editor` | `write(path, content)` | changes | Write a file, creating or replacing it. |
| `editor` | `edit(path, new, old?, offset?, limit?, all?)` | changes | Change part of a file, either by exact snippet (`old`) or by line range (`offset`/`limit`). |
| `terminal` | `sh(command, timeout_seconds?)` | changes | Run a bash command. |
| `notes` | `notes_add(text, source?)` | changes | Write down something you have learned, so it survives the window that taught it. |
| `notes` | `notes_update(note, text, source?)` | changes | Replace a note you already have. |
| `notes` | `notes_remove(note)` | changes | Forget a note: it was wrong, or it stopped being true. |
| `tasks` | `tasks_list()` | looks | The whole list, fresh from where it lives. |
| `tasks` | `tasks_add(text, acceptance?)` | changes | A new item, with the concrete check that will decide it is done. |
| `tasks` | `tasks_set(id, status, note?)` | changes | Move an item: `todo`, `doing`, `done` or `dropped`, with how it came out. |
| `tasks` | `tasks_edit(id, text)` | changes | Reword an item. |
| `tasks` | `tasks_remove(id)` | changes | Take an item off the list for good. |
| `journal` | `journal_find(query?, tool?, since_step?)` | looks | Search the journal. |
| `journal` | `journal_expand(entry)` | looks | Show one journal entry in full. |
| `board` | `board_list()` | looks | The whole list, fresh from where it lives. |
| `board` | `board_add(text, acceptance?)` | changes | A new item, with the concrete check that will decide it is done. |
| `board` | `board_set(id, status, note?)` | changes | Move an item: `todo`, `doing`, `done` or `dropped`, with how it came out. |
| `board` | `board_edit(id, text)` | changes | Reword an item. |
| `board` | `board_remove(id)` | changes | Take an item off the list for good. |
| `slack` | `app(slack, "list")` | looks | Fetch the channel list, or refresh it. |
| `slack` | `app(slack, "open <channel>")` | looks | Show a channel's recent messages in a window of its own. |
| `slack` | `app(slack, "join <channel>")` | changes | Become able to read and post in a channel the list marks `not joined`. |
| `slack` | `app(slack, "post <channel> <text>")` | changes | Say something in a channel. |
| `slack` | `app(slack, "find <channel> <query>")` | looks | Search a channel's history. |
| `slack` | `app(slack, "thread <channel> <n>")` | looks | Open the thread hanging off a message, in a window of its own. |
| `slack` | `app(slack, "reply <channel> <n> <text>")` | changes | Say something in the thread under a message. |
| `slack` | `app(slack, "refresh")` | looks | Re-read every channel and thread window that is open, and the list. |

The window controls, core's own: `open(app, arg?)`, `close(target, note?)`,
`focus(window)`, `scroll_window(window?, by?, to?)`, `resize(window?, tokens)`.
`close` offers `note` only while an enabled app can keep one.

## What the blanks mean

**A sent message cannot be unsent.** `chat` writes and never deletes because the
user has already read it. Offering a retraction would be offering a lie.

**A history you can rewrite is not a history.** The journal is written by the
system, not the agent, and has no edit or delete. Its verbs are the ones that
make a record useful — find, and expand what was folded.

**A dropped item is information.** `tasks_set status=dropped` says *this was
considered and abandoned*, which is worth more than the row disappearing, and
the row stays with the reason on it. `tasks_remove` is for an item that should
never have been on the list; the two are different acts, and the board has the
same pair.

**Files are deleted through the shell**, as they are in every agent the model has
been trained on. A `delete` action would be a new spelling for something it
already knows how to do.

**Notes cannot be closed.** This is the one blank that took an argument to get
right. `close` is about the screen — a closed file is still on disk, a closed
window opens again — but a note exists nowhere except the window showing it, so
hiding one *is* forgetting it. That is `notes_remove`, and it is a different act:
one says *I am done looking at this*, the other says *this was wrong*. They must
not share a spelling, however convenient.

## Closing carries a note

`close` takes an optional `note`, kept after the window is gone. Not to save a
step — `notes_add` and `close` fit in one step anyway — but because of *when*.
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
looking at too — so they are locked and cannot be closed.

**Close granularity is not an app's business.** One file, one window; one
command, one window; one search, one window — so closing one of them is closing
a window, and there is one mechanism rather than one per app. `close` names the
*thing* (`close solver.py`) and the window manager resolves it to the window
showing it; there is always such a window, so no app has a close hook.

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

**Locked windows hold a collection, on purpose.** The plan, the notebook, the
log, the conversation, the board. These are not results but *memory*, and a
collection is what they are for — a plan split across nine windows is not a
plan. They are small, they are always on screen, and they change rarely enough
that keeping them whole costs nothing. Where a sequence window is a thing the
agent produced, a locked window is the thing it is thinking with.

So `notes` keeping many notes is not the same shape of mistake as the editor
keeping many files, even though both are "several things in one window". The test
is whether the app is imposing a layout on independent objects, or holding one
object that happens to have parts.

## Open

Because closing is allowed, there has to be a way back that does not depend on
happening to trigger a read: `open <app>`. It also gives a second terminal to
leave a server running in. Reaching for it should stay rare — a verb opens its
app's window when there is none, so `notes_add` works with no notes window the
same way `read` works with no editor.
