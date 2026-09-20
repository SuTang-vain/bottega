"""What the messages proxy changes on the way through: as little as a provider forces.

Only for a provider the registry marks `strict` — one that refuses a field it does
not know. Two things, both found on Cerebras's Qwen endpoint (2026-09-19), where
OpenRouter and Anthropic are lenient:

- Claude Code 2.1 sends its environment block as a `system` message *after* the
  first user turn. A Qwen chat template refuses it ("System message must be at
  the beginning") and the trial dies on its second request. A system turn that is
  not first becomes a user turn with the same text — the nearest thing the
  template allows, and what the model would have read anyway.
- Claude Code replays the model's thinking blocks in the conversation, and the
  translator turns them into `reasoning_content` / `thinking_blocks` fields on the
  assistant message, which the provider rejects as unsupported. The blocks are
  dropped from the history, which is what pi does for a model it does not mark
  as reasoning and what bottega's fresh screen does by construction.
"""

import sys
from pathlib import Path

from litellm.integrations.custom_logger import CustomLogger

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import providers  # noqa: E402

THINKING = {"thinking", "redacted_thinking"}


def _without_thinking(message):
    content = message.get("content")
    if message.get("role") != "assistant" or not isinstance(content, list):
        return message
    kept = [part for part in content if not (isinstance(part, dict) and part.get("type") in THINKING)]
    return {**message, "content": kept or [{"type": "text", "text": ""}]}


class ForStrictProviders(CustomLogger):
    async def async_pre_call_hook(self, user_api_key_dict, cache, data, call_type):
        messages = data.get("messages")
        if not isinstance(messages, list) or not providers.strict(str(data.get("model", ""))):
            return data
        out = []
        for i, message in enumerate(messages):
            if not isinstance(message, dict):
                out.append(message)
                continue
            if i and message.get("role") == "system":
                message = {**message, "role": "user"}
            out.append(_without_thinking(message))
        data["messages"] = out
        return data


proxy_handler_instance = ForStrictProviders()
