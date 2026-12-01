"""
Isolated Short-Lived Subprocess Worker for Heavy PDF / MuPDF Operations.
Why:
- Keeps `pymupdf` (MuPDF C++ engine) and `Pillow` completely out of the persistent `server.py` daemon!
- As soon as PDF parsing, page rendering, or figure re-cropping finishes, this subprocess exits
  and the OS reclaims 100% of C++ heap & image buffers (zero memory fragmentation or resident bloat).
"""

import sys
import json
import pymupdf


def main():
    payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    cmd = payload["cmd"]

    if cmd == "page_count":
        doc = pymupdf.open(payload["pdf_path"])
        n = len(doc)
        doc.close()
        sys.stdout.buffer.write(json.dumps({"ok": True, "page_count": n}).encode("utf-8"))

    elif cmd == "render_page":
        doc = pymupdf.open(payload["pdf_path"])
        pnum = int(payload["page_num"])
        dpi = int(payload.get("dpi", 160))
        if pnum < 1 or pnum > len(doc):
            doc.close()
            sys.stderr.write("页码超出范围")
            sys.exit(2)
        pix = doc[pnum - 1].get_pixmap(dpi=min(300, max(96, dpi)))
        png_bytes = pix.tobytes("png")
        doc.close()
        sys.stdout.buffer.write(png_bytes)

    elif cmd == "recrop":
        doc = pymupdf.open(payload["pdf_path"])
        pnum = int(payload["page_num"])
        norm = payload["norm_rect"]
        dpi = int(payload.get("dpi", 240))
        out_path = payload["out_path"]
        if pnum < 1 or pnum > len(doc):
            doc.close()
            sys.stderr.write("页码超出范围")
            sys.exit(2)
        page = doc[pnum - 1]
        pw, ph = page.rect.width, page.rect.height
        x0 = max(0.0, min(pw - 10, norm[0] * pw))
        y0 = max(0.0, min(ph - 10, norm[1] * ph))
        x1 = max(x0 + 20, min(pw, norm[2] * pw))
        y1 = max(y0 + 20, min(ph, norm[3] * ph))
        pix = page.get_pixmap(clip=pymupdf.Rect(x0, y0, x1, y1), dpi=dpi)
        pix.save(out_path)
        doc.close()
        sys.stdout.buffer.write(json.dumps({"ok": True}).encode("utf-8"))

    elif cmd == "parse":
        from backend.pdf_parser import parse_paper_pdf
        parsed = parse_paper_pdf(
            pdf_path=payload["pdf_path"],
            output_dir=payload["output_dir"],
            supp_pdf_paths=payload.get("supp_pdf_paths") or [],
            movie_files=payload.get("movie_files") or [],
        )
        with open(payload["out_json"], "w", encoding="utf-8") as f:
            json.dump(parsed, f, ensure_ascii=False, indent=2)
        sys.stdout.buffer.write(json.dumps({"ok": True}).encode("utf-8"))

    else:
        sys.stderr.write(f"Unknown command: {cmd}")
        sys.exit(1)


if __name__ == "__main__":
    main()
