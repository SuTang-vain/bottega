# apps

One package an app. An app owns the state behind its windows, declares the
verbs the agent can call on it, projects each window as text for the model,
and draws it for a person. It reaches core only through the app contract,
and never another app; what two apps share is a library.

`@umwelt/apps` (the `standard/` package) is the set a runtime installs. Every
app below is in it except Slack, which needs a token and is turned on per
session.

## files

Listings and searches from the working directory. `ls`, `glob` and `grep`
each open a window of their own, so a listing stays on screen while the
agent works from it, and a second search does not overwrite the first.

## editor

One window per file the agent has read or changed, showing the file as it is
on disk now. `read` opens it, `write` creates or replaces it, `edit`
replaces one passage. Editing is saving; there is no dirty state to forget.

## terminal

One window per command. `sh` runs it and the window holds the command line,
its exit code and its output. A window that has served its purpose is closed
by the agent; nothing is closed for it.

## chat

The conversation with the user. `chat_post` is the only way the agent
speaks: text it writes outside a tool call reaches nobody. What the user
types lands here too, and the agent reads it on its next step. Locked, so
the conversation is always on screen.

## notes

What the agent has learned, in its own words, kept for the whole session:
`notes_add`, `notes_update`, `notes_remove`. Locked. This is the memory the
agent writes to before it closes the window it learned something from.

## tasks

The agent's plan, as a checklist. Each item is added with an acceptance
check, so "is this done?" is a question the screen keeps asking rather than
a mood. `tasks_add`, `tasks_set`, `tasks_edit`, `tasks_remove`; `tasks_list`
refreshes it. Locked.

## journal

Every action the agent has taken, one line each, with the model's reasoning
and any text it wrote outside a call. It is written by the world, not by the
agent; the agent only reads it, and `journal_find` and `journal_expand` open
what an elided line stands for. Locked.

## board

A list of work the user and the agent both act on, kept in a file with the
project so every session in that directory shares it. The user ticks and
rewords items from the desktop; the agent does the same with `board_add`,
`board_set`, `board_edit`, `board_remove`. Locked.

## slack

A Slack workspace: one window listing the channels, one per channel the
agent opens, each a live view rather than a copy of a fetch. Driven through
one tool, `app(slack, "post #eng the deploy is green")`, with the verbs
`list`, `open`, `join`, `post`, `find`, `thread`, `reply`, `refresh`. Needs
a bot token, set in the desktop's Settings › Apps or as
`UMWELT_KEY_SLACK_TOKEN`.

## Built in

The `turn` window is core's own, in every session: what the user did since
the agent's last step, what the agent did since, and `wait`, the verb that
ends a turn. It is an app in shape and part of the harness in fact.

## Libraries

`channels` and `tracker` are not apps. `chat` and `slack` are the channels
app over two services, one local and one hosted; `tasks` and `board` are the
tracker app over two stores, the session and a file. A second chat service
or a second tracker is another backend, not another app.

## Writing one

An app is `index.ts` for core (state, verbs, `act`, the window as the model
reads it), `view.tsx` for the desktop (the window as a person sees it, and a
panel when the person has hands in it), and `shape.ts` for the snapshot both
share. The contract, the import fence between the two sides, how a verb
becomes a tool and how an app's settings reach it are in
[`docs/architecture.md`](../docs/architecture.md).
