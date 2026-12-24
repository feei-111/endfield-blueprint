"""Build portable ZIPs from the repository's release files."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
dist = root / "dist"
dist.mkdir(exist_ok=True)


def pack(name, files, prefix):
    archive = dist / name
    with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=9) as output:
        for path in sorted(files):
            output.write(path, prefix + path.relative_to(root).as_posix())
    print(f"{archive.name}  {archive.stat().st_size:,} bytes")


skill = [
    root / name for name in (
        "SKILL.md", "LICENSE", "NOTICE.md", "THIRD-PARTY.txt", "package.json", "package-lock.json",
        "requirements.txt", "agents/openai.yaml", "references/usage.md",
        "references/four-ovens.json", "references/industrial-planner.patch",
        "scripts/cpsat.py", "references/editor.md", "references/sharing.md", "references/bottle-design.json",
    )
]
skill.extend((root / "scripts").glob("*.mjs"))
pack("endfield-blueprint.zip", skill, "endfield-blueprint/")

example_files = ("blueprint.json", "game.akeblueprint.json", "layout.html",
                 "report.json", "replay.json")
examples = [p for p in (root / "examples").iterdir()
            if p.is_dir() and not p.name.startswith(".")]
pack("endfield-blueprint-examples.zip",
     [p / f for p in examples for f in example_files] + [root / "LICENSE", root / "NOTICE.md", root / "THIRD-PARTY.txt"], "")
