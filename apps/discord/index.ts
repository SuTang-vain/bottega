/** The Discord app: the channels app, wired to the Discord adapter. */

import { channelsApp } from "@bottega/channels/index.ts";
import { discordBackend } from "./api.ts";

export const discord = channelsApp(discordBackend);
