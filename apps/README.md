# apps

One package an app. Each owns its windows' state and its actions, projects a
window for the model, and draws it for a person.

| package | app |
| --- | --- |
| `chat` | the conversation with the person, as a chat service with one conversation in it |
| `files` | listings and searches: `ls`, `glob` and `grep`, one window each |
| `editor` | one window per file: `read`, `write`, `edit` |
| `terminal` | one window per command: `sh` |
| `notes` | what the agent has learned, in its own words |
| `tasks` | the agent's plan for the session, each item with an acceptance check; `tracker` over a list kept in its window |
| `journal` | every action taken, one line each, searchable |
| `board` | a list of work the person and the agent both act on; `tracker` over a file kept with the project |
| `slack` | a Slack workspace, as channels in windows; installable — driven through `app(slack, "…")` — and needs a token, so not in the standard set |

`channels` and `tracker` are libraries, not apps: `chat` and `slack` are
`channelsApp(backend)` over two backends, `tasks` and `board` are
`trackerApp(backend)` over the session and over a file. `standard/` exports the standard set (`STANDARD_APPS`, `DEFAULT_APPS`,
`installStandardApps`) and their views, and holds the tests that need apps to
render a screen.

An app package has two sides — `index.ts` for core, `view.tsx` for a page —
and a `shape.ts` both share. The files, the import fence between them, how a
verb is reached and how an app's settings reach it are in
[`docs/architecture.md`](../docs/architecture.md); the contract a view meets
is `@umwelt/ui/view.ts`.
