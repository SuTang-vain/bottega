# blit desktop

blit's screen, drawn as a screen. This is the person's half of the `blit`
package; [`../src/`](../src/) is the agent's.

## Idea

blit's claim is that an agent's context is not a transcript but a **set of app
windows with prices**. If that is true, then the agent's context and a person's
user interface are the same object rendered twice — the model gets the text, the
person gets the pixels — and this app is the second rendering.

So this is not a chat app with a debug panel bolted on. It is two screens on
one workspace, side by side. The **person's screen** holds the windows of the
apps that give them a hand — the board, and the conversation, which is the chat
app's own window — with their hands in them. The **agent's screen** holds the
steps it has taken, the context meter, and one card per window in the order
they are painted into the prompt, each drawn as the app that owns it: an
editor is a file with line numbers, a terminal is a command, its exit code and
its output, the chat is the buffer line for line as the model reads it.

```text
┌ basket.py does not follow SPEC.md ─────────────────────────────────────────────┐
├────────────┬─ Your screen ─────────────┬─ The agent's screen · now ────────────┤
│ ~/project  │ Board   2 open, 1 doing   │ ▓▓▓▓ ▓▓▓▓▓▓▓▓ ▓▓▓▓▓▓▓▓▓▓▓▓ ▓▓▓ ┈┈┈┈┈ │
│ ● basket…  │ ☐ write the changelog     │ files    project/   3 entries  ~30 tok │
│   spec fix │ ☐ tag v0.2         [user] │ editor   SPEC.md    ln 1-7/7   ~63 tok │
│ ~/other    │                           │ terminal $ pytest   exit 0     ~52 tok │
│   New chat │ Chat                      │ notes · tasks · journal · board   🔒   │
│            │   user ────▶  ◀── agent   │ chat     [1] 10:04 user: basket.py …   │
│            │ [ say …                 ] │                                        │
└────────────┴───────────────────────────┴────────────────────────────────────────┘
```

Three things follow from drawing the workspace rather than a transcript, and
they are the reasons to build this rather than another chat window.

**The bar over the agent's screen is the prompt, to scale.** One segment per
window, width in tokens, coloured by app. It is the whole context in one line,
because a context *is* one line — and you can watch it breathe as the agent
works.

**You can see what the agent cannot.** A window holds more than its budget lets
it show. A card's foot says how many of its lines reached this turn's prompt,
a window that stood down to a single line says so, and one that fell out of
the context entirely is greyed with a dashed edge. No other agent GUI has
anything to draw here, because in a transcript everything ever read is still
in the context.

**Chats are chats.** The rail on the left lists them by what was said in them,
not by the id on disk; a chat you switch away from **keeps running**, and its row
says so while it is working. A blit session has no reason to end — there is no
compaction, so a project is usually one long conversation — which is why the
word "session" does not appear in this UI.

**The agent's memory is on screen, in its own words.** `notes`, `tasks`,
`journal` and `board` are locked windows in blit — it cannot close them — so
they are always in view here as well: what it has learned, what it planned
with the acceptance check it will be held to, every action it has taken
grouped by step, and the list it shares with you.

`as the model saw it` shows the last step as the API saw it: the prompt body,
then the thinking, prose and tool calls that came back. The drawn screen and the
prompt body should always agree; when they do not, one of them is a bug.

Three columns — chats, the person's screen, the agent's — with draggable
dividers. The chat list folds away (`⌘\`); the other two do not, because they
are the app: one is the half you are in and the other is the half you are
watching. Widths are remembered.

## Two screens, one kind of card

Both screens are made of the same card, `WindowCard`, and a click on either
header folds it. On the agent's it carries the window's cost and is read-only —
those windows belong to the agent, and this is the pane you watch it work in —
though a link in one still opens in the browser. On the
person's it is tinted with its app and has your hands in it: tick an item on
the board, reword it, add one, and the change is the tool the agent would
call — `board_set`, `board_edit`, `board_add` — through the same door
(`personActs`), landing in the journal as `[user] board_add(…)` and waking
the agent to look.
Everything you say goes through the conversation, which is the chat app's card.

The strip of steps over the agent's screen scrubs back through what it saw:
click a step, or press ← and → when nothing is taking typing, and the agent's
screen shows that step's frame. The person's screen stays on now: a frame is
a record of what the model saw, and the person acts on the world as it is. A
frame carries
each window as its app projected it, described by core's `describeWindows`
the same way for a live window and a recorded one, so a past step is drawn by
the code that draws now. `now` is the live
workspace. What a benchmark run left behind is looked at with `blit trace` and
`blit replay` instead, since this app opens sessions, not trajectory
directories.

## Install and run

```sh
pnpm install                 # at the workspace root
pnpm --filter blit start     # or `npm start` inside blit/
```

The main process has no build step: Electron 44 carries Node 24, which strips
TypeScript types natively, so it imports blit's `.ts` sources directly. The
page is React with TypeScript, on [Base UI](https://base-ui.com) for the parts
that have to be right — dialogs, selects, the model picker, tabs — and its own
CSS for how they look. esbuild bundles `renderer/src/` into `renderer/dist/`
(`pnpm build:renderer`; `start`, `dev` and `app` do it first), which is the
one build step in the repository.

The rail lists every chat blit has, grouped by the directory it is about; `＋`
starts one, and `Open a folder…` adds a directory blit has not been run in
before. Either way a sheet asks what the chat is about — the model, how hard it
thinks, how much screen it gets, which apps it has — starting from what **Settings › New chats** says.
The same sheet opens from the status bar on a chat that already exists, and
everything on it can change under a running agent: an app that leaves takes its
windows, one that arrives opens its first.

What is inside a card is drawn by its app: each ships a `view.tsx` with a
`Window` for the agent's screen and, when it has a person-side, a `Panel` for
the person's, on the `@umwelt/ui` contract, drawn with the same components as
the settings and the sheets, with its own CSS for its layout and its hue. The
page draws the card around it — the header, the fold, the cost, the line
under a window that stood down or fell off the screen — and, on the agent's
screen, the prompt's clip marks on every card, `⋮ N line(s) above` and
`below`, in the prompt's own words. When an app projects a snapshot the page
has no view for, the window's lines are shown as plain text instead.

**Settings** (the gear in the rail, or ⌘,) is everything about this machine,
in three panes. **Providers**: the services and their keys, and the endpoints
of your own. **New chats**: what a chat starts with — the model, the context,
the reasoning effort. **Apps**: which apps a new chat gets, and what each of
them needs from you. Keys land in `~/.blit/.env`, preferences in
`~/.blit/settings.json`; blit's command line reads both. A key exported in a
shell wins over the file at every launch, so the panel shows those as
read-only rather than pretending to edit them.

Eleven providers are offered by name, and **a row is a brand rather than an
endpoint**. Five of them run more than one service — typically a mainland-China
one and an international one, on separate hosts with separate consoles and
separate accounts:

| | international | mainland China |
| --- | --- | --- |
| Moonshot | `api.moonshot.ai` | `api.moonshot.cn` |
| Z.AI | `api.z.ai` | `open.bigmodel.cn` |
| Qwen | `ap-southeast-1` | `cn-beijing` |
| MiniMax | `api.minimax.io` | `api.minimaxi.com` |
| Xiaomi | plans in Singapore / Amsterdam | plan in mainland China |

A key issued by one is rejected by the other, so the panel asks **which** when the
key is typed and says which afterwards. Moonshot is the case that forces this:
pi resolves `moonshotai` and `moonshotai-cn` from the *same* `MOONSHOT_API_KEY`,
so one key configures both endpoints as far as pi can tell and exactly one of
them will answer — the choice is remembered in `~/.blit/settings.json` and the
endpoint you did not pick is kept out of the model list, because offering it is
offering a 401 with nothing on screen to explain it. Where the two services have
their own variables, the key names itself and nothing is asked.

Anything else pi supports still works if its variable is in the environment.

**Settings › Providers** also adds **an endpoint of your own** — a proxy, a gateway, a box on
the network. Name it, say which of the three protocols it speaks
(OpenAI-compatible, Anthropic-compatible, OpenAI Responses), give it a URL, a key
and the models it serves — `Fetch` asks the endpoint itself, where it implements
`/models` — and from then on it is a provider like any other, in the picker here
and under `--provider` in the CLI. The definitions live in
`~/.blit/settings.json`; the context window is asked for because the screen is
sized from it and nothing on the wire says what it is.

**Settings › Apps** is one row per app with the two things a person decides
about it: whether a new chat gets it, and — for an app that declared settings
— `Configure`, which opens a dialog drawn from that declaration. An app's
`config` schema names its fields, each with a title and a line of
description, and the page makes a text field of a string, a number field of a
number, a checkbox of a flag, a list of an enum, and a password field of
anything marked secret — which shows only whether one is set, never what it
is. Fields the app marked advanced wait behind an `Advanced` toggle. Slack,
say, asks for a bot token, and for an API base only if you ask.
`Save` puts a secret in `~/.blit/.env` as `UMWELT_KEY_<APP>_<FIELD>` and the
rest in `~/.blit/apps.json`, where a chat already running sees them on its
next turn; `Check`, on an app that offers it, asks the service who the
settings belong to before anything is kept. An app still missing a required
setting says so on its row, and the chat sheet lists it greyed with the same
words — `Slack needs token — Settings › Apps` — rather than adding a
capability the agent would find out it does not have by using it. The command
line reads the same files, and `UMWELT_<APP>_<FIELD>` in the environment wins
over `apps.json` as a key in the shell wins over `.env`.

Both dialogs are decided in the footer — what else you could do on the left, what
happens if you commit on the right — and their bodies hold only actions that
belong to one row. A form whose button floats in the middle of it is a form you
have to look for the end of.

Starting a chat asks for the **model**, the **context size** and the
**reasoning effort**, then which apps. The model box lists the
providers there is a key for, followed by the offered ones there is not; typing
filters both. The list is asked of the services again when what is cached
under `~/.blit/catalog/` is six hours old or more, with a few seconds'
patience before the picker falls back to what is on disk. Choosing one of the latter
asks for the key, then comes back with that provider chosen. A provider missing from the list reads as one blit cannot
talk to, and the only thing missing was ever a key. The default context is
**64k**: blit's own default is 256k because a harness being measured should be
given the whole window, but somebody talking to an agent wants the cheaper,
faster, sharper screen, and a bounded screen forcing useful choices is the
premise of the experiment.

All of it can be changed on a chat that already exists — click the model in
the status bar, the chip that also says the context size and the reasoning
effort. That is a stranger thing than it sounds:
**changing the context size of a running chat is meaningless in a transcript
harness**, where the history *is* the context and shrinking the budget can only
mean throwing some of it away. Here the screen is drawn from the apps every turn,
so a new budget is a different projection of the same state. Nothing is lost,
nothing is rebuilt, and the next screen is simply drawn to fit.

## In the Dock

```sh
npm run icon     # desktop/build/icon.png and icon.icns, drawn from build/icon.html
npm run app      # builds the page, then installs ~/Applications/Blit.app
open ~/Applications/Blit.app       # then keep it in the Dock
```

`Blit.app` contains **no copy of this app**. Its entire entry point is one line
importing `desktop/main/main.js` by absolute path, so editing a file and relaunching
is the whole loop — the same relationship the `blit` command has with
`src/`, which is the only reason a bundle is worth making at all instead of
packaging a release.

What it does contain is Electron, cloned out of `node_modules` with `cp -c`: on
APFS that is copy-on-write, so the 250 MB costs no disk and no time. It has to be
a real bundle rather than a wrapper script, because macOS takes an app's name,
icon and Dock identity from the bundle its executable actually lives in — launch
Electron from a wrapper and the Dock says "Electron".

A packaged launch does not watch its sources — that launch is for *using* the
app — so after editing anything under `desktop/main/` or `src/`, quit and reopen
`Blit.app`. A window left open across such an edit reloads its page but keeps the
old process behind it, and the page says so rather than going quiet.

One thing changes when you launch from the Dock rather than a terminal: **macOS
gives it none of your shell's environment**, so a key exported in a profile is
not there. That is what the settings page is for — it writes `~/.blit/.env`,
which is read whatever the app was started from.

The icon is the context meter — one bar per window, length in tokens, coloured by
app, with the dashed tail of unspent budget — laid out on Apple's macOS icon
grid: a 1024 canvas, an 824 rounded square centred in it, a corner radius of
185.4, and the ambient shadow living in the 100 of margin. `build/icon.html` is
the source; it is drawn by the same code that takes this app's screenshots.

## Shape

```text
main/main.js        the window, the menu, and the verbs the page is allowed
main/agent.js       one live session: blit's `Presenter`, as an event stream
main/workspaces.js  workspaces as files: make one, configure one, list them; the catalog
main/snapshot.js    core's description of a window -> the shape the page draws
main/keys.js        the providers offered, and the key panel's view of the key file
main/appsettings.js an app's settings, drawn from its declaration: listed, checked, kept
main/markdown.js    what the agent said, as HTML (GFM, highlighted)
main/dev.js         file watching for an unpackaged run: the page reloads, the process does not
main/preload.cjs    contextBridge — the renderer's only door to Node
renderer/           index.html, style.css; src/ is bundled by esbuild into dist/
renderer/src/main.tsx      mounts the page; imports @umwelt/ui once, which brings the stylesheets
renderer/src/state.ts      what the page knows and how it learns it: the live state, the rail, the catalog
renderer/src/blit.d.ts     the bridge's types: what `window.blit` offers and the shapes it sends
renderer/src/app/App.tsx   the frame: wiring over the four hooks below
renderer/src/app/frames.ts    which step is being looked at, and the frame that is
renderer/src/app/layout.ts    the column widths and the rail, remembered
renderer/src/app/shortcuts.ts the keyboard and the menu bar
renderer/src/app/views.ts     which view draws which app, looked up by id
renderer/src/app/Rail.tsx, Toolbar.tsx, Status.tsx     the chat list, the bar over the chat, the footer
renderer/src/app/Meter.tsx, FrameStrip.tsx             the context bar; the steps, one button each
renderer/src/app/Screen.tsx, Card.tsx                  the two screens, and the one card both are made of
renderer/src/app/Doc.tsx                               the pager: "as the model saw it"
renderer/src/app/saying.ts, format.ts                  what the agent is doing, in words; numbers as the page says them
renderer/src/sheets/  the chat sheet and the settings page, with its providers pane
renderer/src/ui/      ModelPicker, the one component that is this app's; the rest are @umwelt/ui
(each app's `view.tsx`, in its own package, draws its window and its panel; the page only looks them up)
test/snapshot.test.mjs the wire format, without a window or a model
test/keys.test.mjs     the key file and the settings, as the panels write them
test/appsettings.test.mjs  an app's settings: listed from its schema, checked against it, kept in two files
test/newchat.test.mjs  what a new chat starts with, and which apps it is refused
test/fixture.mjs       a scripted chat with something in every window
test/shot.js           opens a chat in the real app and photographs it
build/icon.html        the icon, as markup; make-icon.js photographs it, make-icns.sh packs it
build/make-app.sh      Blit.app — a Dock icon pointed at this working tree
```

**The agent runs in the main process**, because blit *is* a Node program: the
workspace is a directory, the actions are `node:fs` and `node:child_process`.
Electron's main process is Node, so nothing is shimmed and nothing is proxied
over a socket. The renderer gets none of it — `contextIsolation` on,
`nodeIntegration` off, and a CSP of `default-src 'none'`.

**It is a front end, not an integration.** `Session` takes a `Presenter` —
`turn`, `action`, `note`, `show`, `busy`, `reset` — and `agent.js` is the one
implementation of it, now that the terminal front end the seam was cut for is
gone: each callback becomes an event, and after each of them the workspace is
snapshotted and sent to the page. There is no
model of the session in this app. There is one workspace, and the page is a view
of it, the same way the prompt is.

**Windows travel as structure, not as text.** Every app already holds its content
as data — a path and the regions opened in it, a command and an exit code, a list
of tasks — so the page draws an editor as an editor rather than parsing back the
numbered lines blit produced for the model. The prompt and the page are two
renderings of one workspace; neither is derived from the other.

**Each chat is an `Agent` in a map, and they all keep running.** Only the one on
screen is snapshotted; the others are worth one bit — whether they are working —
and computing a payload nobody will draw is work done for nothing. That bit is
the only thing the rail says about a chat that is not on screen: which chats the
process happens to hold a session for is a fact about the program, and it was on
the rail for a while as a grey dot that meant nothing had happened.

**Everything on screen is patched by a stable id**, both the window cards and the
conversation. The alternative — counting how much has been shown — is a second
model of the state kept beside the real one, and it fails in exactly the two ways
a second model always does: it disagrees when the first one is trimmed, and it
depends on the order things arrive in.

## Tests

```sh
npm test                    # in blit/: its suite, then the wire format — real actions in, checked payload out
npm run demo -- /tmp/basket # a scripted chat, offline, with every app populated
npm run shot -- /tmp/basket <session> --dark --out shot.png
```

`test/fixture.mjs` uses blit's offline `faux` provider: the apps run for real —
real files, real commands, real windows — and only the model's turns come from a
queue. A scripted run therefore produces a workspace that is true in every
respect except that nobody thought about it, which is what a GUI needs to be
developed against. `test/shot.js` imports the app's own main process and clicks
what a person would click, so what it photographs is what ships.

## Why not a base

| considered | verdict |
| --- | --- |
| **Electron** (chosen) | The only thing that gives a local agent both a real Node runtime and a real window. blit runs in the main process unmodified. |
| Vercel `ai-chatbot` / AI SDK | A Next.js app whose value is the streaming-chat plumbing between a browser and a model provider. blit already owns its loop, its providers and its context; adopting it means running the harness as a route handler in exchange for a chat pane that is 200 lines. |
| `assistant-ui` and other chat kits | Same mismatch, smaller: they model a conversation as a message list, which is the abstraction blit exists to replace. The interesting half of this app is the workspace, which no chat kit has. |
| Tauri | Rust host, OS webview, and blit would have to run as a sidecar with a wire protocol between it and the UI — the one thing Electron makes free. |
| A styled component library | Rejected: the page has a look, and a library's look would have to be fought. Base UI is headless — behaviour and accessibility without an opinion about pixels — which is the split wanted here. |

## Known seams

- **The offered-provider table is this app's**, in `main/keys.js`. pi knows
  every provider's variable and does not export the table, so somebody has to
  keep one.
- **A saved key is not checked against the provider.** A typo is found at the
  first turn, as an error from the request, rather than at the moment it is
  pasted. `Fetch` on a custom endpoint is the exception, and only by accident:
  it is the one place a key gets used before it is saved.
- **A custom endpoint's models share one context window and one reasoning flag**,
  because that is one question to answer rather than one per model. An endpoint
  serving two families wants two entries, or a hand-edit of
  `~/.blit/settings.json`.
- **`maxSteps` is fixed at 30.**
- **Chats stay open once opened.** There is no way to stop one from the UI
  short of quitting; every chat you have visited this run keeps its loop alive
  (idle, waiting on a queue — it costs nothing until you speak to it).
