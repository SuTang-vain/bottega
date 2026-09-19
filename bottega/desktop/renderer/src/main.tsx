/** The page: a rail of chats, a conversation, and the agent's screen. */

import "@bottega/ui/index.ts";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("#root is not on the page");
createRoot(root).render(<App />);
