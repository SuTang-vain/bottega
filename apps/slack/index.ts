/** The Slack app: the channels app, wired to the Slack adapter.
 *
 * One line, and that is the point of the split. Everything an agent does to a
 * chat service lives in `channelsApp`, everything Slack does differently lives
 * in `slackBackend`, and this is the seam where they meet. A Discord app is this
 * file with one word changed.
 */

import { channelsApp } from "@bottega/channels/index.ts";
import { type SlackConfig, slackBackend } from "./api.ts";

export const slack = channelsApp<SlackConfig>(slackBackend);
