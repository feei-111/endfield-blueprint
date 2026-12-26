"""Build portable ZIPs from the repository's release files."""
import argparse
import stat
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

targets = [f"{os}-{arch}" for os in ("linux", "darwin", "win32") for arch in ("x64", "arm64")]
parser = argparse.ArgumentParser()
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--platform", choices=targets, help="Require a solver built for this target")
mode.add_argument("--universal", action="store_true", help="Require all release binaries")
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
dist = root / "dist"
dist.mkdir(exist_ok=True)


def pack(name, files, prefix):
    archive = dist / name
    with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=9) as output:
        for path in sorted(files):
            relative = path.relative_to(root)
            name = prefix + relative.as_posix()
            if relative.parts[0] == "bin":
                # Artifact download strips execute bits. Restore them for unzip on Unix.
                info = ZipInfo.from_file(path, name)
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | 0o755) << 16
                output.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED)
            else:
                output.write(path, name)
    print(f"{archive.name}  {archive.stat().st_size:,} bytes")


skill = [root / f for f in ("SKILL.md","LICENSE","NOTICE.md","THIRD-PARTY.txt",
    "package.json","package-lock.json","requirements.txt","agents/openai.yaml","native/CMakeLists.txt","native/JsonCpp-LICENSE.txt")]
for directory in ("references", "native/src", "native/tests", "scripts"):
    skill.extend(p for p in (root / directory).rglob("*") if p.is_file() and
                 p.suffix in (".hpp", ".cpp", ".md", ".json", ".patch", ".mjs", ".py"))
skill = [p for p in skill if not p.name.endswith(".test.mjs") and p.name not in ("test.mjs","fixtures.mjs")]
for target in targets if args.universal else ([args.platform] if args.platform else []):
    binary = root / "bin" / target / ("endfield-geometry.exe" if target.startswith("win32-") else "endfield-geometry")
    if not binary.is_file() or not binary.stat().st_size:
        parser.error(f"missing {binary}")
    skill.append(binary)
pack("endfield-blueprint.zip", skill, "endfield-blueprint/")
example_files = ("blueprint.json", "game.akeblueprint.json", "layout.html",
                 "report.json", "replay.json")
examples = [p for p in (root / "examples").iterdir()
            if p.is_dir() and not p.name.startswith(".")]
pack("endfield-blueprint-examples.zip",
     [p / f for p in examples for f in example_files] + [root / "LICENSE", root / "NOTICE.md", root / "THIRD-PARTY.txt"], "")

city = root / "city" / "武陵389"
pack("endfield-blueprint-wuling.zip", [p for p in city.rglob("*") if p.is_file()] +
     [root/"LICENSE",root/"NOTICE.md",root/"THIRD-PARTY.txt"], "")
