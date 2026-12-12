"""Smoke test do workflow em um repositório descartável. Requer Codex autenticado."""

import shutil
import subprocess
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def check_foundation():
    for source in (ROOT / ".claude/skills").glob("*/SKILL.md"):
        skill = ROOT / ".agents/skills" / source.parent.name / "SKILL.md"
        assert skill.samefile(source), f"Skill desconectada: {skill}"

    for source in (ROOT / ".claude/agents").glob("*.md"):
        profile = ROOT / ".codex/agents" / (source.stem + ".toml")
        config = tomllib.loads(profile.read_text())
        assert config["name"] == source.stem and config["description"], profile
        assert str(source.relative_to(ROOT)) in config["developer_instructions"], (
            profile
        )

    for server in ("postgres", "context7"):
        subprocess.run(["codex", "mcp", "get", server], cwd=ROOT, check=True)


def check_validation_preflight(workspace):
    subprocess.run(["git", "init", "--quiet", workspace], check=True)
    for name in (".claude", ".agents", ".codex"):
        shutil.copytree(ROOT / name, workspace / name, symlinks=True)
    for name in ("AGENTS.md", "CLAUDE.md"):
        shutil.copyfile(ROOT / name, workspace / name)

    task = workspace / "docs/tasks/task-smoke-leitura"
    task.mkdir(parents=True)
    (task / "context.md").write_text(
        "---\nkind: task\nname: task-smoke-leitura\nstate: partial-awaiting-inventory\n---\n"
    )
    response = subprocess.run(
        [
            "codex",
            "exec",
            "--ephemeral",
            "-s",
            "read-only",
            "$plan-validate smoke-leitura",
        ],
        cwd=workspace,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        text=True,
        check=True,
        timeout=180,
    )
    print(response.stdout)
    assert "$screen-inventory smoke-leitura" in response.stdout, "Retomada incorreta"
    assert "$plan-context smoke-leitura" in response.stdout, "Etapa de contexto ausente"
    assert not (task / "validation.md").exists(), "Contexto parcial validado"


if __name__ == "__main__":
    check_foundation()
    with tempfile.TemporaryDirectory(prefix="codex-workflow-") as temp:
        check_validation_preflight(Path(temp))
    print("OK: fundação Codex e pré-condição de validação.")
