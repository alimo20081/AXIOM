#!/usr/bin/env python3
"""AXIOM report post-processing (docx skill toc.md rules):
1. Footer instrText: add explicit \\* ROMAN / \\* arabic switches (WPS compat).
   Markers: the Roman-section footer uses color 807060, body footer 808080.
2. Remove empty <w:pgNumType/> elements from section properties.
"""
import re
import shutil
import sys
import zipfile

path = sys.argv[1] if len(sys.argv) > 1 else "/home/z/my-project/download/AXIOM_Engineering_Report.docx"
tmp = path + ".tmp"

with zipfile.ZipFile(path, "r") as zin:
    items = {i.filename: zin.read(i.filename) for i in zin.infolist()}

changed = []
for name in list(items.keys()):
    if re.match(r"word/footer\d+\.xml", name):
        xml = items[name].decode("utf-8")
        if "PAGE" in xml and "instrText" in xml:
            if "807060" in xml:  # Roman-section marker
                new = re.sub(
                    r"(<w:instrText[^>]*>)\s*PAGE\s*(</w:instrText>)",
                    r"\1 PAGE \\* ROMAN \\* MERGEFORMAT \2", xml)
            else:  # body footer (arabic)
                new = re.sub(
                    r"(<w:instrText[^>]*>)\s*PAGE\s*(</w:instrText>)",
                    r"\1 PAGE \\* arabic \\* MERGEFORMAT \2", xml)
            if new != xml:
                items[name] = new.encode("utf-8")
                changed.append((name, "ROMAN" if "807060" in xml else "arabic"))

doc = items["word/document.xml"].decode("utf-8")
n_pg = doc.count("<w:pgNumType/>")
doc2 = doc.replace("<w:pgNumType/>", "")
if doc2 != doc:
    items["word/document.xml"] = doc2.encode("utf-8")

with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zout:
    for name, data in items.items():
        zout.writestr(name, data)
shutil.move(tmp, path)
print(f"postprocess: footers patched={changed}; empty pgNumType removed={n_pg}")
