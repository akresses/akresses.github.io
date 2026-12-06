#!/usr/bin/env python3
"""Print assets and the vCard, generated from site.config.json.

  print/qr-akresses.svg   vector QR (for the printer), error correction Q, 4-module quiet zone
  print/qr-akresses.png   1200px+ raster QR
  andrew-kresses.vcf      vCard 3.0, CRLF, lines folded at 75 octets (RFC 2425)

Called by tools/apply-config.py; can also run alone:  python3 tools/make-print.py
QR needs `pip install segno`; decoding check needs `pip install zxing-cpp pillow` (skipped if missing).
"""
import json
import math
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PRINT = ROOT / "print"

VCARD_FIELDS = {
    "family": "Kresses", "given": "Andrew", "org": "Nexight Group",
    "title": "Technical Consultant, Strategy & Innovation",
    "email": "akresses@nexightgroup.com", "tel": "+1-706-455-2316",
}


def vesc(v: str) -> str:
    return v.replace("\\", "\\\\").replace(",", "\\,").replace(";", "\\;").replace("\n", "\\n")


def fold(line: str) -> str:
    """RFC 2425 folding: max 75 octets per physical line; continuation lines start with one space."""
    data = line.encode("utf-8")
    if len(data) <= 75:
        return line
    out, chunk, limit = [], b"", 75
    for ch in line:
        b = ch.encode("utf-8")
        if len(chunk) + len(b) > limit:
            out.append(chunk.decode("utf-8"))
            chunk, limit = b"", 74          # the leading space counts toward the 75
        chunk += b
    out.append(chunk.decode("utf-8"))
    return "\r\n ".join(out)


def write_vcard(cfg: dict) -> pathlib.Path:
    f = VCARD_FIELDS
    lines = [
        "BEGIN:VCARD", "VERSION:3.0",
        f"N:{vesc(f['family'])};{vesc(f['given'])};;;", f"FN:{f['given']} {f['family']}",
        f"ORG:{vesc(f['org'])}", f"TITLE:{vesc(f['title'])}",
        f"EMAIL;TYPE=INTERNET,WORK,PREF:{f['email']}", f"TEL;TYPE=WORK,VOICE,PREF:{f['tel']}",
        f"item1.URL:{cfg['siteUrl'].rstrip('/')}", "item1.X-ABLabel:Website",
        f"item2.URL:{cfg['linkedinUrl']}", "item2.X-ABLabel:LinkedIn",
        "END:VCARD",
    ]
    path = ROOT / "andrew-kresses.vcf"
    with open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write("\r\n".join(fold(l) for l in lines) + "\r\n")
    return path


def write_qr(cfg: dict) -> str:
    try:
        import segno
    except ImportError:
        sys.exit("make-print: QR codes need segno. Run: pip install segno")
    url = cfg["siteUrl"].rstrip("/") + "/?src=qr"
    qr = segno.make(url, error="q", micro=False, boost_error=False)
    PRINT.mkdir(exist_ok=True)
    modules = qr.symbol_size(border=4)[0]
    scale = math.ceil(1200 / modules)
    qr.save(PRINT / "qr-akresses.png", scale=scale, border=4, dark="#000000", light="#ffffff")
    # Vector: viewBox in modules (scales cleanly to any print size), default physical size 30 mm.
    svg_path = PRINT / "qr-akresses.svg"
    qr.save(svg_path, scale=1, border=4, dark="#000000", light="#ffffff", xmldecl=True, svgns=True,
            title=url, omitsize=True)
    svg = svg_path.read_text(encoding="utf-8")
    svg = svg.replace("<svg ", '<svg width="30mm" height="30mm" shape-rendering="crispEdges" ', 1)
    svg_path.write_text(svg, encoding="utf-8")
    (PRINT / "qr-akresses.txt").write_text(
        f"Encodes: {url}\nError correction: Q (25%)  Version: {qr.version}  Modules: {modules - 8} + 4-module quiet zone each side\n"
        f"PNG: {modules * scale}x{modules * scale}px. SVG: vector, 30 mm default. Print at 2.5 cm or larger; keep the white border.\n", encoding="utf-8")
    return url


def verify_qr(url: str) -> str:
    try:
        import zxingcpp
        from PIL import Image
    except ImportError:
        return "decode check skipped (pip install zxing-cpp pillow)"
    res = zxingcpp.read_barcodes(Image.open(PRINT / "qr-akresses.png"))
    got = [r.text for r in res]
    if got != [url]:
        sys.exit(f"make-print: QR decode mismatch: {got!r} != {url!r}")
    return f"decoded PNG OK: {got[0]} (ec {res[0].ec_level})"


def main() -> None:
    cfg = json.loads((ROOT / "site.config.json").read_text(encoding="utf-8"))
    vcf = write_vcard(cfg)
    url = write_qr(cfg)
    print(f"make-print: wrote {vcf.name}, print/qr-akresses.svg/.png; {verify_qr(url)}")


if __name__ == "__main__":
    main()
