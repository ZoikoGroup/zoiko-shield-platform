import os
import re
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import inch
from reportlab.pdfgen import canvas
from reportlab.platypus import (
    HRFlowable,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)


class NumberedCanvas(canvas.Canvas):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states = []

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        num_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self.draw_decorations(num_pages)
            super().showPage()
        super().save()

    def draw_decorations(self, page_count):
        self.saveState()
        self.setFont("Helvetica", 8)
        self.setFillColor(colors.HexColor("#64748b"))
        self.drawString(
            0.7 * inch,
            0.45 * inch,
            "ZOIKOSHIELD / ENGINEERING & RECONCILIATION COMPLETE SUMMARY (2026-12-31)",
        )
        self.drawRightString(
            letter[0] - 0.7 * inch,
            0.45 * inch,
            f"Page {self._pageNumber} of {page_count}",
        )
        self.restoreState()


def inline_md_to_rl(text: str) -> str:
    escaped = escape(text)
    escaped = re.sub(
        r"\*\*(.+?)\*\*",
        r"<b>\1</b>",
        escaped,
    )
    escaped = re.sub(
        r"`([^`]+?)`",
        r'<font name="Courier" size="8.5" color="#0f172a">\1</font>',
        escaped,
    )
    return escaped


def build_pdf(md_path: str, pdf_path: str) -> None:
    with open(md_path, "r", encoding="utf-8") as f:
        lines = f.read().splitlines()

    styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "TitleStyle",
        parent=styles["Title"],
        fontName="Helvetica-Bold",
        fontSize=17,
        leading=21,
        textColor=colors.HexColor("#0f172a"),
        alignment=0,
        spaceAfter=8,
    )
    h2_style = ParagraphStyle(
        "H2Style",
        parent=styles["Heading2"],
        fontName="Helvetica-Bold",
        fontSize=12.5,
        leading=16,
        textColor=colors.HexColor("#0f766e"),
        spaceBefore=12,
        spaceAfter=5,
    )
    h3_style = ParagraphStyle(
        "H3Style",
        parent=styles["Heading3"],
        fontName="Helvetica-Bold",
        fontSize=10.5,
        leading=14,
        textColor=colors.HexColor("#1e293b"),
        spaceBefore=8,
        spaceAfter=4,
    )
    body_style = ParagraphStyle(
        "BodyStyle",
        parent=styles["BodyText"],
        fontName="Helvetica",
        fontSize=9.2,
        leading=13,
        textColor=colors.HexColor("#1e293b"),
        spaceAfter=4,
    )
    bullet_style = ParagraphStyle(
        "BulletStyle",
        parent=body_style,
        leftIndent=14,
        firstLineIndent=-9,
        spaceAfter=3,
    )
    table_cell_style = ParagraphStyle(
        "TableCell",
        parent=body_style,
        fontSize=8.2,
        leading=11,
        spaceAfter=0,
    )
    table_header_style = ParagraphStyle(
        "TableHeader",
        parent=table_cell_style,
        fontName="Helvetica-Bold",
        textColor=colors.white,
    )

    story = []
    i = 0
    while i < len(lines):
        line = lines[i].rstrip()
        if not line.strip():
            i += 1
            continue

        if line.strip() == "---":
            story.append(Spacer(1, 4))
            story.append(
                HRFlowable(width="100%", thickness=0.6, color=colors.HexColor("#cbd5e1"))
            )
            story.append(Spacer(1, 6))
            i += 1
            continue

        if line.startswith("# "):
            story.append(Paragraph(inline_md_to_rl(line[2:].strip()), title_style))
            i += 1
            continue

        if line.startswith("## "):
            story.append(Paragraph(inline_md_to_rl(line[3:].strip()), h2_style))
            i += 1
            continue

        if line.startswith("### "):
            story.append(Paragraph(inline_md_to_rl(line[4:].strip()), h3_style))
            i += 1
            continue

        if line.startswith("|"):
            table_lines = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                table_lines.append(lines[i].strip())
                i += 1

            parsed_rows = []
            for idx, tline in enumerate(table_lines):
                cells = [c.strip() for c in tline.strip("|").split("|")]
                if idx == 1 and all(re.fullmatch(r":?-+:?", c) for c in cells):
                    continue
                parsed_rows.append(cells)

            if parsed_rows:
                col_count = max(len(r) for r in parsed_rows)
                avail_width = letter[0] - 1.4 * inch
                if col_count == 4:
                    col_widths = [1.2 * inch, 2.0 * inch, 0.7 * inch, avail_width - 3.9 * inch]
                elif col_count == 3:
                    col_widths = [1.6 * inch, 3.6 * inch, avail_width - 5.2 * inch]
                else:
                    col_widths = [avail_width / col_count] * col_count

                rl_rows = []
                for r_idx, row in enumerate(parsed_rows):
                    padded = row + [""] * (col_count - len(row))
                    st = table_header_style if r_idx == 0 else table_cell_style
                    rl_rows.append([Paragraph(inline_md_to_rl(c), st) for c in padded])

                tbl = Table(rl_rows, colWidths=col_widths, repeatRows=1)
                tbl.setStyle(
                    TableStyle(
                        [
                            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
                            ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
                            ("VALIGN", (0, 0), (-1, -1), "TOP"),
                            ("TOPPADDING", (0, 0), (-1, -1), 5),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                            ("LEFTPADDING", (0, 0), (-1, -1), 6),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                        ]
                    )
                )
                story.append(Spacer(1, 4))
                story.append(tbl)
                story.append(Spacer(1, 6))
            continue

        m_num = re.match(r"^(\d+)\.\s+(.*)$", line)
        if m_num:
            story.append(
                Paragraph(
                    f"<b>{m_num.group(1)}.</b> {inline_md_to_rl(m_num.group(2))}",
                    bullet_style,
                )
            )
            i += 1
            continue

        m_bul = re.match(r"^(\s*)[-*]\s+(.*)$", line)
        if m_bul:
            indent = len(m_bul.group(1))
            st = (
                ParagraphStyle(
                    f"SubBullet{indent}",
                    parent=bullet_style,
                    leftIndent=14 + indent * 6,
                )
                if indent > 0
                else bullet_style
            )
            story.append(Paragraph(f"• {inline_md_to_rl(m_bul.group(2))}", st))
            i += 1
            continue

        story.append(Paragraph(inline_md_to_rl(line), body_style))
        i += 1

    doc = SimpleDocTemplate(
        pdf_path,
        pagesize=letter,
        leftMargin=0.7 * inch,
        rightMargin=0.7 * inch,
        topMargin=0.65 * inch,
        bottomMargin=0.65 * inch,
        title="ZoikoShield Platform — Complete Engineering, Reconciliation & Closure Summary",
        author="ZoikoShield Engineering",
    )
    doc.build(story, canvasmaker=NumberedCanvas)


if __name__ == "__main__":
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    md_file = os.path.join(root, "ZOIKOSHIELD_COMPLETE_PROJECT_SUMMARY.md")
    pdf_file = os.path.join(root, "ZOIKOSHIELD_COMPLETE_PROJECT_SUMMARY.pdf")
    build_pdf(md_file, pdf_file)
    print(f"Generated {pdf_file} ({os.path.getsize(pdf_file)} bytes)")
