#!/usr/bin/env python3
"""Download gov.uk original / easy-read pairs (OGL v3.0) and extract plain text.
Writes data/govuk/<id>/original.txt (guides: one file per part as original-<slug>.txt) and easy.txt.
Needs: pdftotext (poppler-utils), pandoc. Standard library only otherwise."""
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
    t = t.replace("\f", "\n")
    t = re.sub(r"[ \t]+", " ", t)
    return re.sub(r"\n\s*\n+", "\n\n", t).strip() + "\n"

def fetch(spec, outdir, name):
    os.makedirs(outdir, exist_ok=True)
    if spec["type"] == "pdf":
        raw = os.path.join(outdir, name + ".pdf")
        open(raw, "wb").write(get(spec["url"]))
        txt = subprocess.run(["pdftotext", "-layout", raw, "-"], capture_output=True, text=True, check=True).stdout
        open(os.path.join(outdir, name + ".txt"), "w").write(clean_pdf_text(txt))
    elif spec["type"] == "docx":
        raw = os.path.join(outdir, name + ".docx")
        open(raw, "wb").write(get(spec["url"]))
        txt = subprocess.run(["pandoc", raw, "-t", "plain", "--wrap=none"], capture_output=True, text=True, check=True).stdout
        open(os.path.join(outdir, name + ".txt"), "w").write(clean_pdf_text(txt))
    elif spec["type"] == "govuk-guide":
        data = json.loads(get("https://www.gov.uk/api/content" + spec["path"]))
        parts = data.get("details", {}).get("parts", [])
        if not parts:
            body = data.get("details", {}).get("body", "")
            open(os.path.join(outdir, name + ".txt"), "w").write(html_to_text(body))
        for p in parts:
            text = "# " + p["title"] + "\n\n" + html_to_text(p["body"])
            open(os.path.join(outdir, f"{name}-{p['slug']}.txt"), "w").write(text)
    else:
        raise ValueError(spec["type"])

def main():
    manifest = json.load(open(os.path.join("eval", "govuk", "manifest.json")))
    ok = True
    for pair in manifest["pairs"]:
        out = os.path.join(ROOT, pair["id"])
        for name in ("original", "easy"):
            try:
                fetch(pair[name], out, name)
                print("ok", pair["id"], name)
            except Exception as e:  # keep going, report at the end
                ok = False
                print("FAILED", pair["id"], name, e, file=sys.stderr)
    sys.exit(0 if ok else 1)

if __name__ == "__main__":
    main()
