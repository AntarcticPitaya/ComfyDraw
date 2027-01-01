"""Offline assets shared by the two distributions; phone tree is canonical."""
import argparse
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "project/www"
DEST = ROOT / "InkDesk/tools"
SHARED = """
artist-alias-data.js ARTIST-DATA-NOTICE.txt artist-data.js artist-nsfw-data.js
artist-pixiv-uid-data.js artist-search.js cselect.js drafts.js creative-backup.js
local_workflows.js motion.css motion.js nai-studio.css nai-studio.js nai-tags.js
NAI-STYLE-CRAFT-LICENSE.txt NAI-STYLE-CRAFT-NOTICE.txt NAI5-SKILLS-LICENSE.txt
NAI5-SKILLS-NOTICE.txt skill-library.js tags.js wf.js worldbooks.js
""".split()


def verify(sync=False):
    changed = []
    for name in SHARED:
        source, target = SOURCE / name, DEST / name
        if not target.is_file() or source.read_bytes() != target.read_bytes():
            if sync:
                shutil.copyfile(source, target)
            else:
                changed.append(name)
    if changed:
        raise SystemExit("Review mismatched shared assets: " + ", ".join(changed) +
                         ". After review run: python tools/shared_assets.py --sync")
    print(f"Verified {len(SHARED)} shared assets")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--sync", action="store_true", help="update the desktop mirrors from project/www")
    verify(p.parse_args().sync)
