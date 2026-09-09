# ui

What a window is drawn with for a person.

- `view.ts` — the contract an app's `view.tsx` meets: `AppView`, with a
  `Window` for the agent's screen, an optional `Panel` for the person's, and
  `is`, the guard that says a snapshot is this app's shape. A panel gets `act`
  (a tool by name — `board_add {text}` — the call the agent would make), `host` (what only the runtime can
  do: speak, interrupt, say what the agent is doing) and `frozen` (a past step
  is being looked at).
- The components: `Button`, `IconButton`, `Checkbox`, `Chip`, `Tick`, `Tag`,
  `Field`, `TextInput`, `Textarea`, `Select`, `Modal`, list rows, `Nav`, and
  the glyphs. Base UI underneath for the parts that have to be right —
  dialogs, selects, tabs — and this package's own CSS for how they look.
- `tokens.css` — the palette, light and dark; `ui.css` — the components'
  stylesheet. Importing `index.ts` brings both.

An app's view and a runtime's own pages draw with the same components, so a
box to tick on the board is the box in the settings. An app declares its own
hue in its own `view.css`; nothing here names an app. Loaded only where there
is a page: a runtime without one — pi, a bench — never imports this package.
