"""Terminal-Bench adapter for viewport.

Terminal-Bench exists to compare *harnesses*: the agent is pluggable, the tasks
and the grading are not, and Claude Code is a first-class adapter. So this is the
only way to put this experiment next to it on equal terms — identical tasks,
identical containers, identical scoring, and (pointing both at OpenRouter) an
identical model underneath.

Everything is installed **offline**. The task base images ship no node, and some
tasks break the network before the agent runs (cron-broken-network cuts egress
in an init script), so a runtime `nvm`/`npm` download is not an option. Instead
the node runtime and the whole app (source *and* node_modules) are copied into
the container as tarballs via `copy_to_container`, and the setup script only
unpacks them. Nothing touches the network, and nothing is base64'd through the
shell (a 20 MB payload would blow past ARG_MAX).
"""

import os
import shlex
import tarfile
import tempfile
from pathlib import Path

from terminal_bench.agents.installed_agents.abstract_installed_agent import (
    AbstractInstalledAgent,
)
from terminal_bench.terminal.models import TerminalCommand

# viewport/ — three levels up from bench/terminal_bench/viewport_agent.py
PACKAGE_ROOT = Path(__file__).resolve().parents[2]
CACHE = Path(__file__).resolve().parent / ".cache"
# A pinned linux-arm64 node, cached by bench/terminal_bench/fetch-node.sh.
NODE_TARBALL = CACHE / "node-linux-arm64.tar.gz"
INCLUDE = ("src", "package.json", "package-lock.json", "node_modules")


def _dist_tarball() -> Path:
    """Package the app — source and dependencies — into a gzip tarball.

    terminal-bench runs trials concurrently, so several `ViewportAgent`s call
    this at once. Writing the final path in place means one trial can
    `copy_to_container` a half-written tarball another trial is still gzipping —
    the copy succeeds, the archive is truncated, and the container dies at
    startup with a missing dependency (`typebox`). So build into a
    process-unique temp file and `os.replace` it into place: rename is atomic, so
    every reader sees either the previous complete tarball or the new one, never
    a partial. Rebuilt each call rather than cached, so a code edit always ships.
    """
    out = CACHE / "viewport-dist.tar.gz"
    CACHE.mkdir(exist_ok=True)
    tmp = CACHE / f"viewport-dist.{os.getpid()}.tmp.tar.gz"

    def strip(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
        if ".test." in Path(info.name).name:
            return None
        info.uid = info.gid = 0
        info.uname = info.gname = "root"
        return info

    try:
        with tarfile.open(tmp, "w:gz") as tar:
            for name in INCLUDE:
                path = PACKAGE_ROOT / name
                if not path.exists():
                    raise FileNotFoundError(f"cannot package viewport: {path} is missing")
                tar.add(path, arcname=name, filter=strip)
        os.replace(tmp, out)  # atomic: readers never see a partial archive
    finally:
        tmp.unlink(missing_ok=True)
    return out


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
        context_window: int | None = None,
        **kwargs,
    ):
        super().__init__(**kwargs)
        self._model_name = model_name or os.environ.get("VIEWPORT_MODEL", "anthropic/claude-opus-5")
        self._steps = int(steps)
        self._screen = screen
        self._context = int(context_window) if context_window else None

    @property
    def _env(self) -> dict[str, str]:
        return {"OPENROUTER_API_KEY": os.environ["OPENROUTER_API_KEY"]}

    @property
    def _install_agent_script_path(self) -> Path:
        return self._get_templated_script_path("viewport-setup.sh.j2")

    def _get_template_variables(self) -> dict[str, str]:
        return {"version": self.version or "local"}

    def perform_task(self, instruction, session, logging_dir=None):
        # Copy node and the app in before the setup script runs, so the script
        # only has to unpack them — no network, whatever state the task left it in.
        if not NODE_TARBALL.exists():
            raise FileNotFoundError(
                f"{NODE_TARBALL} missing — run bench/terminal_bench/fetch-node.sh first"
            )
        session.copy_to_container(
            NODE_TARBALL, container_dir="/opt/node-dist", container_filename="node.tar.gz"
        )
        session.copy_to_container(
            _dist_tarball(), container_dir="/opt/viewport-dist", container_filename="viewport.tar.gz"
        )
        return super().perform_task(instruction, session, logging_dir)

    def _run_agent_commands(self, instruction: str) -> list[TerminalCommand]:
        command = (
            "viewport solve "
            f"--provider openrouter --model {shlex.quote(self._model_name)} "
            f"--steps {self._steps} "
            + (f"--context {self._context} " if self._context else "")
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
