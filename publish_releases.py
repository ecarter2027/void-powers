"""Publishes every Void Powers and Void Powers: Epic Fight jar as a GitHub release of ecarter2027/void-powers, oldest
first, each with its own changelog section as its notes. Skips tags that already exist, so it can be run again."""
import os
import re
import subprocess
import sys
import tempfile

REPO = "ecarter2027/void-powers"
ROOT = os.path.join(os.path.expanduser("~"), "Desktop", "ClaudeMods")


def vkey(v):
    return tuple(int(x) for x in v.split("."))


def sections(path):
    text = open(path, encoding="utf-8").read()
    out = {}
    for m in re.finditer(r"^## (\d+\.\d+\.\d+)\s*\n(.*?)(?=^## |\Z)", text, re.S | re.M):
        out[m.group(1)] = m.group(2).strip()
    return out


def existing():
    r = subprocess.run(["gh", "release", "list", "-R", REPO, "--limit", "1000", "--json", "tagName", "-q", ".[].tagName"],
                       capture_output=True, text=True)
    return set(r.stdout.split())


def jars(folder, prefix):
    found = []
    for f in os.listdir(folder):
        m = re.fullmatch(prefix + r"-(\d+\.\d+\.\d+)\.jar", f)
        if m:
            found.append((m.group(1), os.path.join(folder, f)))
    return sorted(found, key=lambda x: vkey(x[0]))


def publish(tag, title, notes, jar, latest):
    with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False, encoding="utf-8") as t:
        t.write(notes)
    cmd = ["gh", "release", "create", tag, jar, "-R", REPO, "--title", title, "--notes-file", t.name,
           "--latest=" + ("true" if latest else "false")]
    r = subprocess.run(cmd, capture_output=True, text=True)
    os.unlink(t.name)
    print(("ok   " if r.returncode == 0 else "FAIL ") + tag + ("" if r.returncode == 0 else " " + r.stderr.strip()[:200]), flush=True)


def main():
    have = existing()
    addon = jars(os.path.join(ROOT, "VoidPowersEpicFight"), "VoidPowersEpicFight")
    mod = jars(os.path.join(ROOT, "VoidPowers"), "VoidPowers")
    addon_notes = sections(os.path.join(ROOT, "VoidPowersEpicFight", "CHANGELOG.md"))
    mod_notes = sections(os.path.join(ROOT, "VoidPowers", "CHANGELOG.md"))
    for v, jar in addon:
        tag = f"epicfight-v{v}"
        if tag not in have:
            publish(tag, f"Void Powers: Epic Fight {v}", addon_notes.get(v, f"Void Powers: Epic Fight {v} (Forge 1.20.1)."), jar, False)
    for i, (v, jar) in enumerate(mod):
        tag = f"v{v}"
        if tag not in have:
            publish(tag, f"Void Powers {v}", mod_notes.get(v, f"Void Powers {v} (Forge 1.20.1)."), jar, i == len(mod) - 1)


if __name__ == "__main__":
    sys.exit(main())
