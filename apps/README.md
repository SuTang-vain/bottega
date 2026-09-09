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

An app package has two sides and a shape both share:

```
index.ts    the app for core: state, the verbs and `act`, the window as the model reads it
shape.ts    the snapshot's type and its guard, with no imports of core
view.tsx    the window for a person: `Window` on the agent's screen, `Panel` on the person's
view.css    its layout and its hue
```

`index.ts` declares `verbs` — name, description, a `Type.Object` schema —
and one `act(call, ctx)`; core makes them tools, or reaches them through
`app(app, input)` for an installable app, as [`docs/architecture.md`](../docs/architecture.md)
says. It reaches core only through `@umwelt/core/app.ts` and may not import
React or the view; `view.tsx` may not import core, Node or `index.ts`. Biome
enforces both. The contract a view meets is in `@umwelt/ui/view.ts`; the
components it draws with are the rest of `@umwelt/ui`.
