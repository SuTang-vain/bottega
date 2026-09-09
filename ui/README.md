# ui

What a window is drawn with for a person.

- `view.ts` — the contract an app's `view.tsx` meets: `AppView`, with a
  `Window` for the agent's screen, an optional `Panel` for the person's, and
  `is`, the guard that says a snapshot is this app's shape. A window gets
  `host`, which for it is only `openExternal`: read-only, but a link in it
  still opens. A panel gets the whole `host` (what only the runtime can do:
  speak, interrupt, say what the agent is doing), `act` (a tool by name —
  `board_add {text}` — the call the agent would make) and `frozen` (a past
  step is being looked at). `inView(view, index, collapsed)` says whether a
  buffer line reached the model this turn, so a view marks `.out` the same
  way everywhere.
- The components: `Button`, `IconButton`, `Checkbox`, `Chip`, `Tick`, `Tag`,
  `Field`, `TextInput`, `Textarea`, `Select`, `Modal`, list rows, `Nav`, and
  the glyphs. Base UI underneath for the parts that have to be right —
  dialogs, selects, tabs — and this package's own CSS for how they look.
- `tokens.css` — the palette, light and dark; `ui.css` — the components'
  stylesheet, and the few classes a view is drawn with: `.stub` for a window
  with nothing in it yet, `.out` for content the model did not see this turn,
  the `pulse` keyframes for a dot that says something is happening. Every
  `button` starts bare here; `.btn` and `.icon` carry the look.

Import a component from its own file — `@umwelt/ui/Button.tsx` — so a view
brings only what it draws with. `index.ts` re-exports them all and is what
brings the stylesheets: a page imports it once, and the bundler takes the CSS
once however many views draw with the kit.

An app's view and a runtime's own pages draw with the same components, so a
box to tick on the board, to take one example, is the box in the settings.
An app declares its own hue in its own `view.css`; this package imports no
app and styles none, and names one only as an example, as this paragraph
does. Loaded only where there is a page: a runtime without one — pi, a bench
— never imports this package.
