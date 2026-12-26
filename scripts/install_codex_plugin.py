"""Install the local launcher. Browser sessions and identities stay outside the marketplace."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent.parent
PLUGIN = "gxp-test"
MARKET = "cpmtest-local"
NAME = PLUGIN + "@" + MARKET
HOME = Path(os.environ["LOCALAPPDATA"]) / "GxpCpmTest"
FILES = [".codex-plugin/plugin.json", ".mcp.json", "scripts/start_mcp.mjs", "dist/adapters/native-ui.js",
         "skills/gxp-test/SKILL.md", "skills/gxp-test/references/operations.md",
         "skills/gxp-test/references/business-map-guide.md", "skills/gxp-test/references/browser.md",
         "skills/gxp-test/references/pilots.md", "skills/gxp-test/references/acceptance.md"]


def codex(*args: str) -> str:
    exe = shutil.which("codex") or shutil.which("codex.cmd")
    if not exe:
        raise RuntimeError("请先安装本机 Codex CLI")
    return subprocess.run([exe, "plugin", *args], check=True, capture_output=True,
                          encoding="utf-8", timeout=60).stdout


def read(file: Path):
    return json.loads(file.read_text(encoding="utf-8"))


def save(file: Path, value):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def install(dry_run: bool):
    market = HOME / "codex-marketplace"
    registry = market / ".agents/plugins/marketplace.json"
    target = market / "plugins" / PLUGIN
    description = {"name": MARKET, "interface": {"displayName": "GXP Test Local"}, "plugins": [{
        "name": PLUGIN, "source": {"source": "local", "path": "./plugins/" + PLUGIN},
        "policy": {"installation": "INSTALLED_BY_DEFAULT", "authentication": "ON_INSTALL"},
        "category": "Developer Tools"}]}
    for item in FILES + ["dist/mcp/index.js", "dist/cli/index.js"]:
        if not (ROOT / item).is_file() or (ROOT / item).resolve() != ROOT / item:
            raise RuntimeError("缺少文件或不是本项目的普通文件：" + item)
    if read(ROOT / FILES[0])["name"] != PLUGIN:
        raise RuntimeError("插件身份不符")
    if target.resolve() != target or registry.resolve() != registry:
        raise RuntimeError("不接受重定向的安装路径")
    if registry.exists() and read(registry) != description:
        raise RuntimeError("市场登记已有其他内容")
    if target.exists() and read(target / FILES[0])["name"] != PLUGIN:
        raise RuntimeError("目标不是 CpmTest")
    if dry_run:
        return {"dryRun": True, "plugin": NAME, "project": str(ROOT), "target": str(target), "files": FILES}
    registered = False
    for line in codex("marketplace", "list").splitlines():
        parts = line.split(maxsplit=1)
        if parts and parts[0] == MARKET:
            if len(parts) != 2 or Path(parts[1]).resolve() != market.resolve():
                raise RuntimeError("同名市场已绑定另一目录")
            registered = True
    if not registry.exists():
        save(registry, description)
    target.parent.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S%f")
    backup = HOME / "backups" / stamp
    with tempfile.TemporaryDirectory(dir=HOME) as temp:
        staged = Path(temp) / PLUGIN
        for name in FILES:
            dest = staged / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, dest)
        manifest = read(staged / FILES[0])
        manifest["version"] += "+codex.local-" + stamp
        save(staged / FILES[0], manifest)
        save(staged / "scripts/project.json", {"project": str(ROOT)})
        if target.exists():
            backup.parent.mkdir(parents=True, exist_ok=True)
            os.replace(target, backup)
        try:
            os.replace(staged, target)
            if not registered:
                codex("marketplace", "add", str(market), "--json")
            codex("add", NAME, "--json")
            listing = json.loads(codex("list", "--marketplace", MARKET, "--json"))
            if not any(item["pluginId"] == NAME and item["version"] == manifest["version"]
                       and item["enabled"] for item in listing["installed"]):
                raise RuntimeError("Codex 未启用本次安装的 gxp-test 版本")
        except Exception:
            if target.exists():
                os.replace(target, Path(temp) / "failed")
            if backup.exists():
                os.replace(backup, target)
            raise
    return {"plugin": NAME, "path": str(target), "version": manifest["version"],
            "next": "在 Codex 新建对话加载插件"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    print(json.dumps(install(parser.parse_args().dry_run), ensure_ascii=False, indent=2))
