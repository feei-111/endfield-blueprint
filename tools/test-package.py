"""Run the installed CLI outside the checkout, including Windows-style UTF-8 BOM input."""
import json
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
platform = sys.argv[1]
with TemporaryDirectory(prefix="终末地 安装 ") as tmp:
    cwd = Path(tmp)
    skill = cwd / "endfield-blueprint"
    with ZipFile(root / "dist/endfield-blueprint.zip") as z:
        z.extractall(cwd)
        for entry in z.infolist():
            if "/bin/" in entry.filename:
                assert entry.external_attr >> 16 & 0o111
                (cwd / entry.filename).chmod(0o755)

    def run(*args):
        output = subprocess.check_output(
            ["node", str(skill / "scripts/blueprint.mjs"), *args], cwd=cwd,
            env=dict(os.environ, ENDFIELD_PYTHON="endfield-missing-interpreter"),
            encoding="utf-8", timeout=60)
        return json.loads(output)

    status = run("doctor")
    assert status["platform"] == platform and status["native"]["available"], status
    expected = "endfield-geometry.exe" if platform.startswith("win32-") else "endfield-geometry"
    assert Path(status["native"]["path"]).samefile(skill / "bin" / platform / expected), status
    assert not status["cpSat"]["available"]
    spec = cwd / "生产 需求.json"
    spec.write_text('{"targets":{"紫晶零件":30},"gpu":"on"}', encoding="utf-8-sig")
    out = "成果 紫晶零件"
    assert run("make", str(spec), out)["pass"]
    assert run("check", out)["pass"]
    report = json.loads((cwd / out / "report.json").read_text(encoding="utf-8"))
    assert report["targets"][0]["actual"] == 30
    assert run("feasibility", out, "几何 预检")["pass"]
    assert run("geometry-check", "几何 预检")["pass"]
    print(platform, "ZIP passed: doctor / make / check / native geometry")
