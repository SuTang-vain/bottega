# ui

What a window is drawn with for a person: the components, the palette, and
the contract an app's view meets.

An app's `view.tsx` exports a `Window`, which draws the app's window on the
agent's screen from the same snapshot the model was shown, and optionally a
`Panel`, which draws it on the person's screen with their hands in it — a
box to tick, a field to type in. A view gets the host's few verbs (open a
link, act as the person) and nothing of Node or core.

The components are the ordinary ones — buttons, fields, selects, checkboxes,
chips, modals, list rows — on [Base UI](https://base-ui.com) for the parts
that have to be right and this package's own CSS for how they look. An app's
view and the desktop's own pages draw with the same kit, so a checkbox on the
board is the checkbox in the settings. Each app brings its own hue in its own
stylesheet; this package styles no app.

Loaded only where there is a page. A runtime without one — pi, a benchmark —
never imports React.
