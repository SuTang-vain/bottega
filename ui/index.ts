/** The components, and the palette and stylesheet they are drawn with.
 *
 * One kit for two kinds of page: the runtime's own chrome — its settings, its
 * sheets — and the windows an app draws for a person. A checkbox on the board
 * is the checkbox in the settings, because the person is the same person.
 * Importing anything from here brings the stylesheet along; the bundler takes
 * it once however many views ask.
 */

import "./tokens.css";
import "./ui.css";

export { Button, type ButtonKind, IconButton } from "./Button.tsx";
export { Checkbox, Chip, Tick } from "./Checkbox.tsx";
export { Modal } from "./Dialog.tsx";
export { Field, Fields, FormActions, Textarea, TextInput } from "./Field.tsx";
export * from "./glyphs.tsx";
export { AddRow, ListHeading, PaneHead, Row } from "./List.tsx";
export { Nav, Pane } from "./Nav.tsx";
export { Select } from "./Select.tsx";
export { Tag } from "./Tag.tsx";
export type { Act, AppView, Host, PanelProps, WindowFace, WindowProps, WindowView } from "./view.ts";
