#!/usr/bin/env python3
"""Apply site.config.json to every file that repeats a configurable value.

Usage:  python3 tools/apply-config.py            (apply)
        python3 tools/apply-config.py --check    (report only, change nothing)

Why: the page must work without JavaScript, so the Apps Script URL and LinkedIn URL have to be
real attributes in the HTML (and in the vCard and Code.gs), not values injected by JS. This script
keeps the single source of truth in site.config.json. Standard library only; no build step.

How: the *current* value of each key is read from a marker in index.html, then that exact
string is replaced everywhere with the new value.
"""
import html
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
FILES = ["index.html", "404.html", "andrew-kresses.vcf", "apps-script/Code.gs", "robots.txt"]


def current_values(index: str) -> dict:
    def grab(pattern, label):
        m = re.search(pattern, index, re.S)
        if not m:
            sys.exit(f"apply-config: could not find the {label} marker in index.html")
        return html.unescape(m.group(1))

    return {
        "appsScriptUrl": grab(r'<form[^>]*id="note-form"[^>]*action="([^"]+)"', "form action"),
        "linkedinUrl": grab(r'data-cfg="linkedin"[^>]*href="([^"]+)"', 'data-cfg="linkedin"'),
        "siteUrl": grab(r'<link rel="canonical" href="([^"]+?)/?"', "canonical link"),
        "eventName": grab(r'<span data-cfg="event">(.*?)</span>', 'data-cfg="event"'),
    }


def main() -> None:
    check = "--check" in sys.argv
    cfg = json.loads((ROOT / "site.config.json").read_text(encoding="utf-8"))
    index = (ROOT / "index.html").read_text(encoding="utf-8")
    old = current_values(index)
    changed = []
    for name in FILES:
        path = ROOT / name
        if not path.exists():
            continue
        with open(path, encoding="utf-8", newline="") as fh:  # keep the vCard's CRLF line endings
            text = fh.read()
        new_text = text
        for key in ("appsScriptUrl", "linkedinUrl", "siteUrl"):
            a, b = old[key].rstrip("/"), str(cfg[key]).rstrip("/")
            if a != b:
                if not re.match(r"^https://", b):
                    sys.exit(f"apply-config: {key} must start with https://")
                new_text = new_text.replace(a, b)
                if name.endswith(".html"):
                    new_text = new_text.replace(html.escape(a, quote=True), html.escape(b, quote=True))
        # Event name: only the marked span in HTML and the EVENT_NAME line in Code.gs.
        ev = str(cfg.get("eventName", ""))
        if name.endswith(".html"):
            new_text = re.sub(r'(<span data-cfg="event">).*?(</span>)',
                              lambda m: m.group(1) + html.escape(ev) + m.group(2), new_text)
        if name.endswith("Code.gs"):
            js = "'" + ev.replace("\\", "\\\\").replace("'", "\\'") + "'"
            new_text = re.sub(r"(EVENT_NAME: )'(?:[^'\\\n]|\\.)*'", lambda m: m.group(1) + js, new_text)
        if new_text != text:
            changed.append(name)
            if not check:
                with open(path, "w", encoding="utf-8", newline="") as fh:
                    fh.write(new_text)
    verb = "would change" if check else "updated"
    print(f"apply-config: {verb}: {', '.join(changed) if changed else 'nothing (already in sync)'}")
    if changed and not check:
        print("Next: if siteUrl changed, regenerate og-image/QR codes; if LinkedIn or siteUrl changed, "
              "re-paste apps-script/Code.gs into Apps Script and deploy a new version.")


if __name__ == "__main__":
    main()
