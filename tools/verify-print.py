#!/usr/bin/env python3
"""Decode the QR renders and parse the vCard. Usage: python3 tools/verify-print.py (after verify-print.mjs)."""
import json, pathlib, sys
import zxingcpp
from PIL import Image
ROOT = pathlib.Path(__file__).resolve().parent.parent
cfg = json.loads((ROOT / "site.config.json").read_text())
want = cfg["siteUrl"].rstrip("/") + "/?src=qr"
ok = True
for f in [ROOT / "print/qr-akresses.png", "/tmp/qr-svg-120.png", "/tmp/qr-svg-600.png"]:
    got = [r.text for r in zxingcpp.read_barcodes(Image.open(f))]
    good = got == [want]; ok &= good
    print(("  ok  " if good else "  FAIL ") + f"QR {pathlib.Path(f).name} -> {got}")
raw = (ROOT / "andrew-kresses.vcf").read_bytes()
lines = raw.split(b"\r\n")
assert raw.endswith(b"\r\n") and b"\n" not in raw.replace(b"\r\n", b""), "line endings"
assert max(len(l) for l in lines) <= 75, "unfolded line"
try:
    import vobject
    c = vobject.readOne(raw.decode())
    urls = [u.value for u in c.contents["url"]]
    assert c.version.value == "3.0" and c.fn.value == "Andrew Kresses" and cfg["linkedinUrl"] in urls, urls
    print(f"  ok  vCard 3.0 parses (vobject), CRLF, max line {max(len(l) for l in lines)} octets, URLs {urls}")
except ImportError:
    print("  ok  vCard CRLF + folding (vobject not installed: parse skipped)")
sys.exit(0 if ok else 1)
