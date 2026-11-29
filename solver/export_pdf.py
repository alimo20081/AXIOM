"""AXIOM — timetable PDF export (Wave 3, Phase I).

A small, dedicated CLI in the existing Python service boundary: reads ONE
JSON payload on stdin, writes the PDF bytes to stdout. Arabic-first:
 - text is shaped (arabic_reshaper) + bidi-reordered for display;
 - the Noto Naskh Arabic font (assets/fonts) is embedded for full Arabic
   coverage (Latin falls back to Helvetica);
 - RTL layouts put the period column on the RIGHT and reverse day columns.

Exit codes: 0 ok (PDF on stdout) / 2 invalid payload (JSON error on stderr).
Never prints anything else to stdout.
"""
from __future__ import annotations

import io
import json
import sys
from pathlib import Path

import arabic_reshaper
from bidi.algorithm import get_display
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

ROOT = Path(__file__).resolve().parent.parent
FONT_DIR = ROOT / "assets" / "fonts"

_ar_font_registered = False


def register_arabic_font() -> None:
    global _ar_font_registered
    if _ar_font_registered:
        return
    regular = FONT_DIR / "NotoNaskhArabic-Regular.ttf"
    bold = FONT_DIR / "NotoNaskhArabic-Bold.ttf"
    if not regular.exists():
        raise RuntimeError(f"Arabic font missing: {regular}")
    pdfmetrics.registerFont(TTFont("NotoNaskhArabic", str(regular)))
    if bold.exists():
        pdfmetrics.registerFont(TTFont("NotoNaskhArabic-Bold", str(bold)))
    else:
        pdfmetrics.registerFont(TTFont("NotoNaskhArabic-Bold", str(regular)))
    _ar_font_registered = True


def shape(text: str) -> str:
    """Arabic shaping + bidi reorder (no-op for pure Latin)."""
    if not text:
        return ""
    reshaped = arabic_reshaper.reshape(text)
    return get_display(reshaped)


class ExportPdfInput:
    def __init__(self, payload: dict) -> None:
        self.pages: list["Grid"] = []
        pages = payload.get("pages")
        if pages is not None:
            if not isinstance(pages, list) or not pages:
                raise ValueError("pages must be a non-empty list")
            for page in pages:
                if not isinstance(page, dict):
                    raise ValueError("each page must be an object")
                self.pages.append(Grid(page))
        else:
            self.pages.append(Grid(payload))


class Grid:
    """One timetable grid (one PDF page)."""

    def __init__(self, payload: dict) -> None:
        def req(key: str, ty: type) -> object:
            if key not in payload:
                raise ValueError(f"missing field: {key}")
            if not isinstance(payload[key], ty):  # type: ignore[arg-type]
                raise ValueError(f"field {key} has wrong type")
            return payload[key]

        self.locale: str = payload.get("locale", "ar")
        if self.locale not in ("ar", "en"):
            raise ValueError("locale must be ar or en")
        self.title: str = req("title", str)
        self.subtitle: str = payload.get("subtitle", "")
        self.footer: str = payload.get("footer", "")
        self.weekdays: list[str] = list(req("weekdays", list))
        self.generated_at: str = payload.get("generatedAt", "")
        periods = req("periods", list)
        self.periods: list[dict] = []
        for p in periods:
            if not isinstance(p, dict):
                raise ValueError("period must be an object")
            self.periods.append(p)
        lessons = payload.get("lessons", [])
        self.lessons: list[dict] = []
        for l in lessons:
            if not isinstance(l, dict):
                raise ValueError("lesson must be an object")
            self.lessons.append(l)
        self.rtl = self.locale == "ar"


def read_input() -> "ExportPdfInput":
    raw = sys.stdin.buffer.read()
    try:
        payload = json.loads(raw.decode("utf-8"))
    except Exception as e:  # noqa: BLE001
        raise ValueError(f"invalid JSON payload: {e}") from e
    if not isinstance(payload, dict):
        raise ValueError("payload must be an object")
    return ExportPdfInput(payload)


def build_pdf(x: ExportPdfInput) -> bytes:
    register_arabic_font()
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=landscape(A4),
        leftMargin=12 * mm,
        rightMargin=12 * mm,
        topMargin=12 * mm,
        bottomMargin=12 * mm,
        title=x.pages[0].title,
    )
    story: list = []
    for i, grid in enumerate(x.pages):
        if i > 0:
            from reportlab.platypus import PageBreak
            story.append(PageBreak())
        story.extend(grid_flow(grid))
    doc.build(story)
    return buf.getvalue()


def grid_flow(x: Grid) -> list:
    ar = x.rtl
    font = "NotoNaskhArabic" if ar else "Helvetica"
    font_bold = "NotoNaskhArabic-Bold" if ar else "Helvetica-Bold"

    head_style = ParagraphStyle(
        "head", fontName=font_bold, fontSize=16, leading=20, alignment=1,
        textColor=colors.HexColor("#0f172a"),
    )
    sub_style = ParagraphStyle(
        "sub", fontName=font, fontSize=9, leading=12, alignment=1,
        textColor=colors.HexColor("#475569"),
    )
    cell_style = ParagraphStyle(
        "cell", fontName=font, fontSize=8, leading=10.5, alignment=1,
        textColor=colors.HexColor("#0f172a"),
    )
    empty_style = ParagraphStyle(
        "empty", fontName=font, fontSize=8, leading=10.5, alignment=1,
        textColor=colors.HexColor("#94a3b8"),
    )

    story: list = []
    story.append(Paragraph(shape(x.title), head_style))
    if x.subtitle:
        story.append(Paragraph(shape(x.subtitle), sub_style))
    story.append(Spacer(0, 6))

    day_count = len(x.weekdays)
    n_cols = day_count + 1

    def cell_text(text: str) -> Paragraph:
        return Paragraph(shape(text), cell_style)

    # header row: [period] + weekdays — order depends on direction
    header = [Paragraph(shape(x.title and ""), empty_style)]  # placeholder replaced below
    header[0] = Paragraph(
        shape("الحصة" if ar else "Period"), ParagraphStyle(
            "ph", fontName=font_bold, fontSize=8.5, leading=11, alignment=1,
            textColor=colors.HexColor("#0f172a"),
        )
    )
    day_row = [Paragraph(
        shape(d), ParagraphStyle(
            "dh", fontName=font_bold, fontSize=9, leading=12, alignment=1,
            textColor=colors.HexColor("#0f172a"),
        )
    ) for d in x.weekdays]
    header_cells = ([header[0]] + day_row) if not ar else ([header[0]] + list(reversed(day_row)))

    rows: list[list] = [header_cells]
    spans: list[tuple[int, int, int, int]] = []
    fill_colors: dict[tuple[int, int], str] = {}

    def day_col(day_index: int) -> int:
        # column index (0 = period column) for a day, mirrored for RTL
        return day_index + 1 if not ar else n_cols - 1 - day_index

    by_cell: dict[tuple[int, int], dict] = {}
    for lesson in x.lessons:
        for k in range(int(lesson.get("length", 1))):
            by_cell[(int(lesson["dayIndex"]), int(lesson["periodIndex"]) + k)] = lesson

    period_rows = sorted(x.periods, key=lambda p: int(p["orderIndex"]))
    for row_i, p in enumerate(period_rows, start=1):
        is_break = p.get("isBreak", False)
        period_label = (
            f"{p.get('nameAr' if ar else 'nameEn', '')}\n"
            f"{p.get('startTime', '')}–{p.get('endTime', '')}"
        )
        period_cell = Paragraph(
            shape(period_label.replace("\n", "<br/>")),
            ParagraphStyle(
                "pc", fontName=font_bold, fontSize=7.5, leading=9.5, alignment=1,
                textColor=colors.HexColor("#334155"),
            ),
        )
        row: list = [period_cell]
        occupied: dict[int, dict] = {}
        for day_index in range(day_count):
            lesson = by_cell.get((day_index, int(p["orderIndex"])))
            if lesson is not None:
                occupied[day_col(day_index)] = lesson
        if is_break:
            row = [period_cell] + [
                Paragraph("", empty_style) for _ in range(day_count)
            ]
        else:
            row = [period_cell] + [None] * day_count  # type: ignore[list-item]
            for col, lesson in occupied.items():
                lines = [str(lesson.get("subject", ""))]
                if lesson.get("length", 1) > 1 and int(lesson.get("periodIndex", -1)) == int(p["orderIndex"]):
                    label = f"{lesson['length']} " + ("حصص" if ar else "periods")
                    lines.append(label)
                if lesson.get("room"):
                    lines.append(str(lesson["room"]))
                if lesson.get("class"):
                    lines.append(str(lesson["class"]))
                row[col] = cell_text("\n".join(lines))
                if "color" in lesson and isinstance(lesson["color"], str) and lesson["color"]:
                    fill_colors[(row_i, col)] = lesson["color"]
            for col in range(1, n_cols):
                if row[col] is None:
                    row[col] = Paragraph("—", empty_style)
        rows.append(row)

    # multi-period spans (vertical merges)
    for lesson in x.lessons:
        if int(lesson.get("length", 1)) <= 1:
            continue
        start_order = int(lesson["periodIndex"])
        col = day_col(int(lesson["dayIndex"]))
        order_index = {int(p["orderIndex"]): i + 1 for i, p in enumerate(period_rows)}
        if start_order in order_index:
            r0 = order_index[start_order]
            r1 = r0 + int(lesson["length"]) - 1
            if r1 <= len(period_rows):
                spans.append((r0, col, r1, col))

    # page width for column sizing: A4 landscape minus margins (matches
    # SimpleDocTemplate in build_pdf)
    available = landscape(A4)[0] - 24 * mm
    col_w = [26 * mm] + [(available - 26 * mm) / day_count] * day_count
    table = Table(rows, colWidths=col_w, repeatRows=1)
    style: list = [
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("LEFTPADDING", (0, 0), (-1, -1), 2),
        ("RIGHTPADDING", (0, 0), (-1, -1), 2),
    ]
    for (r, c), color_hex in fill_colors.items():
        style.append(("BACKGROUND", (c, r), (c, r), colors.HexColor(color_hex + "22")))
    for span in spans:
        style.append(("SPAN", (span[1], span[0]), (span[3], span[2])))
    table.setStyle(TableStyle(style))
    story.append(table)
    if x.footer:
        story.append(Spacer(0, 5))
        story.append(Paragraph(shape(x.footer), sub_style))
    return story


def main() -> int:
    try:
        x = read_input()
        data = build_pdf(x)
    except ValueError as e:
        json.dump({"ok": False, "error": str(e)}, sys.stdout, ensure_ascii=False)
        sys.stdout.write("\n")
        return 2
    except Exception as e:  # noqa: BLE001
        json.dump({"ok": False, "error": f"pdf build failed: {e}"}, sys.stdout, ensure_ascii=False)
        sys.stdout.write("\n")
        return 2
    sys.stdout.buffer.write(data)
    return 0


if __name__ == "__main__":
    sys.exit(main())
