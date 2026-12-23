#!/usr/bin/env python3
"""Download gov.uk original / easy-read pairs (OGL v3.0) and extract plain text.
Writes data/govuk/<id>/original.txt (guides: one file per part as original-<slug>.txt) and easy.txt.
Needs: pdftotext (poppler-utils). Standard library only otherwise."""
import json, os, re, subprocess, sys, urllib.request, html

ROOT = os.path.join("data", "govuk")
UA = {"User-Agent": "equalvoice-eval/0.1"}

def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()

def html_to_text(h):
    h = re.sub(r"(?is)<(script|style).*?</\1>", "", h)
    h = re.sub(r"(?i)<br\s*/?>", "\n", h)
    h = re.sub(r"(?i)</(p|li|h[1-6]|tr|div)>", "\n", h)
    h = re.sub(r"(?i)<li[^>]*>", "- ", h)
    t = html.unescape(re.sub(r"<[^>]+>", "", h))
    t = re.sub(r"[ \t]+", " ", t)
    return re.sub(r"\n\s*\n+", "\n\n", t).strip() + "\n"

def clean_pdf_text(t):
    """Easy-read PDFs: drop page numbers and repeated running headers, then join wrapped lines into paragraphs."""
    t = t.replace("\f", "\n\n")
    lines = [re.sub(r"[ \t]+", " ", l).strip() for l in t.split("\n")]
    counts = {}
    for l in lines:
        if l:
            counts[l] = counts.get(l, 0) + 1
    def junk(l):
        return (re.fullmatch(r"\d{1,3}", l) or re.fullmatch(r"Page \d{1,3}", l) or re.search(r"\sPage \d{1,3}$", l)
                or (counts.get(l, 0) >= 3 and len(l) > 15))
    paras, cur = [], []
    for l in lines:
        if not l:
            if cur:
                paras.append(" ".join(cur)); cur = []
            continue
        if junk(l):
            continue
        cur.append(l)
    if cur:
        paras.append(" ".join(cur))
    return "\n\n".join(paras).strip() + "\n"

def docx_text(path):
    """Paragraph text from a .docx, including text boxes and tables (pandoc drops text boxes)."""
    import zipfile
    xml = zipfile.ZipFile(path).read("word/document.xml").decode("utf8")
    paras = []
    for p in re.findall(r"<w:p[ >].*?</w:p>", xml, flags=re.S):
        text = "".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", p))
        text = html.unescape(text).strip()
        if text and (not paras or paras[-1] != text):
            paras.append(text)
    return "\n\n".join(paras) + "\n"

def fetch(spec, outdir, name):
    """Writes <name>.txt for files; returns the text for gov.uk guides."""
    os.makedirs(outdir, exist_ok=True)
    if spec["type"] == "pdf":
        raw = os.path.join(outdir, name + ".pdf")
        open(raw, "wb").write(get(spec["url"]))
        txt = subprocess.run(["pdftotext", raw, "-"], capture_output=True, text=True, check=True).stdout
        open(os.path.join(outdir, name + ".txt"), "w").write(clean_pdf_text(txt))
    elif spec["type"] == "docx":
        raw = os.path.join(outdir, name + ".docx")
        open(raw, "wb").write(get(spec["url"]))
        open(os.path.join(outdir, name + ".txt"), "w").write(docx_text(raw))
    elif spec["type"] == "govuk-guide":
        data = json.loads(get("https://www.gov.uk/api/content" + spec["path"]))
        parts = data.get("details", {}).get("parts", [])
        texts = []
        if not parts:
            texts.append("# " + data.get("title", "") + "\n\n" + html_to_text(data.get("details", {}).get("body", "")))
        for p in parts:
            if spec.get("parts") and p["slug"] not in spec["parts"]:
                continue
            texts.append("# " + p["title"] + "\n\n" + html_to_text(p["body"]))
        return "\n\n".join(texts)
    else:
        raise ValueError(spec["type"])

def main():
    manifest = json.load(open(os.path.join("eval", "govuk", "manifest.json")))
    ok = True
    for pair in manifest["pairs"]:
        out = os.path.join(ROOT, pair["id"])
        try:
            fetch(pair["easy"], out, "easy")
            texts = []
            for i, spec in enumerate(pair["original"]):
                if spec["type"] == "govuk-guide":
                    texts.append(fetch(spec, out, f"original-{i}"))
                else:
                    fetch(spec, out, f"original-{i}")
                    texts.append(open(os.path.join(out, f"original-{i}.txt")).read())
            open(os.path.join(out, "original.txt"), "w").write("\n\n".join(texts).strip() + "\n")
            print("ok", pair["id"])
        except Exception as e:  # keep going, report at the end
            ok = False
            print("FAILED", pair["id"], e, file=sys.stderr)
    sys.exit(0 if ok else 1)

if __name__ == "__main__":
    main()
