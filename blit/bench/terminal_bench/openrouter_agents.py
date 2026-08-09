"""Claude Code and Codex, pointed at OpenRouter.

The stock adapters read `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` and talk to each
vendor directly. Sending all three agents through one provider is what makes the
comparison about harnesses instead of about model routing: same weights, same
endpoint, same rate limits, so what is left is the scaffold.

Nothing about the harness or the tasks is touched — only which URL the agent's
own client dials.
"""

import inspect
import os
import shlex
import tempfile
from pathlib import Path

from terminal_bench.agents.installed_agents.claude_code.claude_code_agent import (
    ClaudeCodeAgent,
)
from terminal_bench.agents.installed_agents.abstract_installed_agent import (
    AbstractInstalledAgent,
)
from terminal_bench.agents.installed_agents.codex.codex_agent import CodexAgent
from terminal_bench.terminal.models import TerminalCommand
from terminal_bench.utils.template_utils import render_setup_script

# Claude Code appends `/v1/messages` itself, so its base must stop at `/api`;
# the Codex client wants the full OpenAI-compatible root. Getting this wrong
# fails as "the model may not exist", which is a long way from the truth.
def _stock_setup_script(agent, agent_class: type, name: str) -> Path:
    """
    Render the setup script that ships with the stock adapter.

    `_get_templated_script_path` resolves the template beside the *subclass's*
    own file, so a subclass living in another repository sends it hunting for a
    template it does not have — and returning the raw `.j2` instead would ship
    an unrendered `{{ version }}` into the container. Only the endpoint is being
    changed here, so both the template and the rendering stay the stock ones.
    """
    template = Path(inspect.getfile(agent_class)).parent / name
    script = render_setup_script(template, agent._get_template_variables())
    handle = tempfile.NamedTemporaryFile(mode="w", suffix=".sh", delete=False)
    handle.write(script)
    handle.close()
    os.chmod(handle.name, 0o755)
    return Path(handle.name)


OPENROUTER_ANTHROPIC = "https://openrouter.ai/api"
OPENROUTER_OPENAI = "https://openrouter.ai/api/v1"


class ClaudeCodeOpenRouter(ClaudeCodeAgent):
    """Claude Code against OpenRouter's Anthropic-compatible `/messages`."""

    @staticmethod
    def name() -> str:
        return "claude-code-openrouter"

    @property
    def _install_agent_script_path(self) -> Path:
        return _stock_setup_script(self, ClaudeCodeAgent, "claude-code-setup.sh.j2")

    @property
    def _env(self) -> dict[str, str]:
        key = os.environ["OPENROUTER_API_KEY"]
        model = self._model_name or os.environ.get("VIEWPORT_MODEL", "anthropic/claude-opus-5")
        # Only the auth token: with `ANTHROPIC_API_KEY` also set, the CLI prefers
        # it, ignores the custom base URL, and reports the model as nonexistent.
        return {
            "ANTHROPIC_AUTH_TOKEN": key,
            "ANTHROPIC_BASE_URL": OPENROUTER_ANTHROPIC,
            # The stock adapter strips the vendor prefix; OpenRouter needs it.
            "ANTHROPIC_MODEL": model,
            "ANTHROPIC_SMALL_FAST_MODEL": model,
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
            "DISABLE_TELEMETRY": "1",
            "FORCE_AUTO_BACKGROUND_TASKS": "1",
            "ENABLE_BACKGROUND_TASKS": "1",
        }


class CodexOpenRouter(CodexAgent):
    """Codex against OpenRouter's OpenAI-compatible endpoint."""

    @staticmethod
    def name() -> str:
        return "codex-openrouter"

    def __init__(self, model_name: str, *args, **kwargs):
        super().__init__(model_name, *args, **kwargs)
        # The stock adapter keeps only the part after the slash; OpenRouter
        # routes on the whole thing.
        self._model_name = model_name

    @property
    def _install_agent_script_path(self) -> Path:
        return _stock_setup_script(self, CodexAgent, "codex-setup.sh.j2")

    @property
    def _env(self) -> dict[str, str]:
        key = os.environ["OPENROUTER_API_KEY"]
        env = {
            "OPENAI_API_KEY": key,
            "OPENAI_BASE_URL": OPENROUTER_OPENAI,
        }
        if self._model_name:
            env["CODEX_MODEL"] = self._model_name
        return env


class PiAgent(AbstractInstalledAgent):
    """The vanilla pi coding agent — a conventional harness on viewport's own LLM layer.

    The most direct comparison available: same provider catalogs, same wire
    protocols, same retry logic, and a transcript-shaped context instead of a
    rendered one.
    """

    @staticmethod
    def name() -> str:
        return "pi"

    def __init__(self, model_name: str | None = None, **kwargs):
        super().__init__(**kwargs)
        self._model_name = model_name or "anthropic/claude-opus-5"
        self._version = kwargs.get("version", "latest")

    @property
    def _env(self) -> dict[str, str]:
        return {"OPENROUTER_API_KEY": os.environ["OPENROUTER_API_KEY"]}

    @property
    def _install_agent_script_path(self) -> Path:
        return self._get_templated_script_path("pi_setup.sh.j2")

    def _run_agent_commands(self, instruction: str) -> list[TerminalCommand]:
        command = (
            "pi -p --provider openrouter "
            f"--model {shlex.quote(self._model_name)} "
            "--no-session --no-extensions --no-skills --no-context-files "
            f"-- {shlex.quote(instruction)}"
        )
        return [
            TerminalCommand(
                command=command, min_timeout_sec=0.0, max_timeout_sec=float("inf"), block=True, append_enter=True
            )
        ]


class KimiAgent(AbstractInstalledAgent):
    """Kimi Code CLI, routed through OpenRouter by its own provider catalog."""

    @staticmethod
    def name() -> str:
        return "kimi"

    def __init__(self, model_name: str | None = None, **kwargs):
        super().__init__(**kwargs)
        self._model_name = model_name or "anthropic/claude-opus-5"
        self._version = kwargs.get("version", "1.49.0")

    @property
    def _env(self) -> dict[str, str]:
        return {"OPENROUTER_API_KEY": os.environ["OPENROUTER_API_KEY"]}

    @property
    def _install_agent_script_path(self) -> Path:
        return self._get_templated_script_path("kimi_setup.sh.j2")

    def _get_template_variables(self) -> dict[str, str]:
        return {"version": self.version or "1.49.0", "model": self._model_name}

    def _run_agent_commands(self, instruction: str) -> list[TerminalCommand]:
        # `--prompt` refuses to combine with `--yolo`/`--auto`; in prompt mode it
        # runs unattended anyway.
        return [
            TerminalCommand(
                command=f'export PATH="$HOME/.kimi-code/bin:$PATH" && kimi -p {shlex.quote(instruction)}',
                min_timeout_sec=0.0,
                max_timeout_sec=float("inf"),
                block=True,
                append_enter=True,
            )
        ]
