/** The chat app: the channels app, wired to the conversation with the person.
 *
 * The same one line `slack-app.ts` is, and that is the claim being made — that
 * the conversation with the user is a chat service like any other, with one
 * conversation in it and no network under it.
 */

import { channelsApp } from "./index.ts";
import { localBackend } from "./local.ts";

export const chat = channelsApp(localBackend);
