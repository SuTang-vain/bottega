"""Terminal-Bench adapter for viewport.

Terminal-Bench exists to compare *harnesses*: the agent is pluggable, the tasks
and the grading are not, and Claude Code and Codex are first-class adapters. So
this is the only way to put this experiment next to them on equal terms —
identical tasks, identical containers, identical scoring, and (pointing all
three at OpenRouter) an identical model underneath.

The agent is installed into the task container from a tarball embedded in the
setup script, because this experiment is not published anywhere.
"""

import base64
import io
import os
import shlex
import tarfile
from pathlib import Path

from terminal_bench.agents.installed_agents.abstract_installed_agent import (
    AbstractInstalledAgent,
)
from terminal_bench.terminal.models import TerminalCommand

# viewport/ — three levels up from bench/terminal_bench/viewport_agent.py
PACKAGE_ROOT = Path(__file__).resolve().parents[2]
INCLUDE = ("src", "package.json", "package-lock.json")


def _payload() -> str:
    """The agent's source, as a base64 tarball for the setup script."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        for name in INCLUDE:
            path = PACKAGE_ROOT / name
            if not path.exists():
                raise FileNotFoundError(f"cannot package viewport: {path} is missing")
            tar.add(path, arcname=name, filter=_strip)
    return base64.b64encode(buffer.getvalue()).decode()


def _strip(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
    # Tests and node_modules would triple the payload for no benefit.
    if ".test." in Path(info.name).name or "node_modules" in info.name:
        return None
    info.uid = info.gid = 0
    info.uname = info.gname = "root"
    return info


class ViewportAgent(AbstractInstalledAgent):
    """viewport, driven non-interactively by `viewport solve`."""

    @staticmethod
    def name() -> str:
        return "viewport"

    def __init__(
        self,
        model_name: str | None = None,
        steps: int = 60,
        screen: int | None = None,
        **kwargs,
    ):
        super().__init__(**kwargs)
        self._model_name = model_name or os.environ.get("VIEWPORT_MODEL", "anthropic/claude-opus-5")
        self._steps = int(steps)
        self._screen = screen

    @property
    def _env(self) -> dict[str, str]:
        # Everything goes through OpenRouter so that the model is the same one
        # the Claude Code and Codex adapters are pointed at.
        return {"OPENROUTER_API_KEY": os.environ["OPENROUTER_API_KEY"]}

    @property
    def _install_agent_script_path(self) -> Path:
        return self._get_templated_script_path("viewport-setup.sh.j2")

    def _get_template_variables(self) -> dict[str, str]:
        return {"payload": _payload(), "version": self.version or "local"}

    def _run_agent_commands(self, instruction: str) -> list[TerminalCommand]:
        command = (
            "viewport solve "
            f"--provider openrouter --model {shlex.quote(self._model_name)} "
            f"--steps {self._steps} "
            + (f"--screen {self._screen} " if self._screen else "")
            + f"--workdir . {shlex.quote(instruction)}"
        )
        return [
            TerminalCommand(
                command=command,
                min_timeout_sec=0.0,
                max_timeout_sec=float("inf"),
                block=True,
                append_enter=True,
            )
        ]
