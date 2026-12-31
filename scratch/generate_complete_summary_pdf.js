const fs = require('fs');
const path = require('path');

/**
 * Pure Node.js PDF 1.4 Generator for ZOIKOSHIELD_COMPLETE_PROJECT_SUMMARY.md
 */
class SimplePDFBuilder {
  constructor() {
    this.objects = [];
    this.pages = [];
    this.currentPage = null;
  }

  addObject(dict, stream = null) {
    const id = this.objects.length + 1;
    this.objects.push({ id, dict, stream });
    return id;
  }

  addPage() {
    const page = { ops: [] };
    this.pages.push(page);
    this.currentPage = page;
    return page;
  }

  setColor(r, g, b) {
    this.currentPage.ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
  }

  setStrokeColor(r, g, b) {
    this.currentPage.ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
  }

  drawRect(x, y, w, h, fill = true, stroke = false) {
    this.currentPage.ops.push(
      `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${fill && stroke ? 'b' : fill ? 'f' : 's'}`,
    );
  }

  drawLine(x1, y1, x2, y2, width = 0.5) {
    this.currentPage.ops.push(
      `${width.toFixed(2)} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`,
    );
  }

  drawText(text, x, y, font = 'F1', size = 9.5) {
    const ascii = String(text)
      .replace(/\u2014/g, '--')
      .replace(/\u2013/g, '-')
      .replace(/\u2194/g, '<->')
      .replace(/\u2192/g, '->')
      .replace(/\u2022/g, '*')
      .replace(/\u00a7/g, 'Sec.')
      .replace(/[^\x20-\x7E]/g, ' ');
    const cleanText = ascii
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
    this.currentPage.ops.push(
      `BT /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${cleanText}) Tj ET`,
    );
  }

  build() {
    this.addObject({ Type: '/Catalog', Pages: '2 0 R' });
    this.addObject({ Type: '/Pages', Kids: '[]', Count: 0 }); // placeholder id=2
    const font1Id = this.addObject({ Type: '/Font', Subtype: '/Type1', BaseFont: '/Helvetica' });
    const font2Id = this.addObject({ Type: '/Font', Subtype: '/Type1', BaseFont: '/Helvetica-Bold' });
    const font3Id = this.addObject({ Type: '/Font', Subtype: '/Type1', BaseFont: '/Courier' });

    const pageIds = [];
    for (const page of this.pages) {
      const streamData = page.ops.join('\n');
      const contentId = this.addObject(
        { Length: Buffer.byteLength(streamData, 'utf-8') },
        streamData,
      );
      const pId = this.addObject({
        Type: '/Page',
        Parent: '2 0 R',
        MediaBox: '[0 0 595.28 841.89]',
        Contents: `${contentId} 0 R`,
        Resources: `<< /Font << /F1 ${font1Id} 0 R /F2 ${font2Id} 0 R /F3 ${font3Id} 0 R >> >>`,
      });
      pageIds.push(`${pId} 0 R`);
    }

    this.objects[1] = {
      id: 2,
      dict: { Type: '/Pages', Kids: `[${pageIds.join(' ')}]`, Count: pageIds.length },
      stream: null,
    };

    const chunks = ['%PDF-1.4\n'];
    const offsets = [];
    let currentOffset = Buffer.byteLength(chunks[0], 'utf-8');

    for (const obj of this.objects) {
      offsets.push(currentOffset);
      const dictEntries = Object.entries(obj.dict)
        .map(([k, v]) => `/${k} ${v}`)
        .join(' ');
      let serialized = `${obj.id} 0 obj\n<< ${dictEntries} >>\n`;
      if (obj.stream !== null) {
        serialized += `stream\n${obj.stream}\nendstream\n`;
      }
      serialized += 'endobj\n';
      chunks.push(serialized);
      currentOffset += Buffer.byteLength(serialized, 'utf-8');
    }

    const xrefOffset = currentOffset;
    chunks.push(`xref\n0 ${this.objects.length + 1}\n0000000000 65535 f \n`);
    for (const off of offsets) {
      chunks.push(`${String(off).padStart(10, '0')} 00000 n \n`);
    }
    chunks.push(
      `trailer\n<< /Size ${this.objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    );
    return Buffer.from(chunks.join(''), 'utf-8');
  }
}

function stripMarkdown(s) {
  return s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+?)`/g, '$1');
}

function wrapText(text, maxChars) {
  const words = stripMarkdown(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

function generatePdf(mdPath, pdfPath) {
  const mdLines = fs.readFileSync(mdPath, 'utf-8').split(/\r?\n/);
  const pdf = new SimplePDFBuilder();
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const marginX = 44;
  const contentWidth = pageWidth - marginX * 2;
  const topY = pageHeight - 54;
  const bottomY = 48;

  let y = topY;
  function startNewPage() {
    pdf.addPage();
    pdf.setColor(0.059, 0.09, 0.165);
    pdf.drawRect(0, pageHeight - 28, pageWidth, 28, true, false);
    pdf.setColor(1, 1, 1);
    pdf.drawText('ZOIKOSHIELD PLATFORM  |  COMPLETE ENGINEERING & RECONCILIATION SUMMARY', marginX, pageHeight - 18, 'F2', 8);
    y = topY;
  }

  function ensureSpace(neededHeight) {
    if (y - neededHeight < bottomY) {
      startNewPage();
    }
  }

  startNewPage();

  for (let i = 0; i < mdLines.length; i++) {
    const raw = mdLines[i];
    const line = raw.trimEnd();
    if (!line.trim()) {
      y -= 4;
      continue;
    }

    if (line.trim() === '---') {
      ensureSpace(12);
      pdf.setStrokeColor(0.796, 0.835, 0.882);
      pdf.drawLine(marginX, y, pageWidth - marginX, y, 0.6);
      y -= 10;
      continue;
    }

    if (line.startsWith('# ')) {
      const wrapped = wrapText(line.slice(2), 62);
      ensureSpace(wrapped.length * 18 + 8);
      pdf.setColor(0.059, 0.09, 0.165);
      for (const wl of wrapped) {
        pdf.drawText(wl, marginX, y, 'F2', 14.5);
        y -= 18;
      }
      y -= 4;
      continue;
    }

    if (line.startsWith('## ')) {
      const wrapped = wrapText(line.slice(3), 72);
      ensureSpace(wrapped.length * 15 + 10);
      y -= 4;
      pdf.setColor(0.059, 0.463, 0.431);
      for (const wl of wrapped) {
        pdf.drawText(wl, marginX, y, 'F2', 11.5);
        y -= 15;
      }
      y -= 2;
      continue;
    }

    if (line.startsWith('### ')) {
      const wrapped = wrapText(line.slice(4), 80);
      ensureSpace(wrapped.length * 13 + 6);
      y -= 2;
      pdf.setColor(0.118, 0.161, 0.231);
      for (const wl of wrapped) {
        pdf.drawText(wl, marginX, y, 'F2', 10);
        y -= 13;
      }
      continue;
    }

    if (line.trim().startsWith('|')) {
      const rows = [];
      while (i < mdLines.length && mdLines[i].trim().startsWith('|')) {
        const tline = mdLines[i].trim();
        const cells = tline.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) {
          rows.push(cells);
        }
        i++;
      }
      i--;
      if (rows.length > 0) {
        const cols = Math.max(...rows.map((r) => r.length));
        const colWidths =
          cols === 4
            ? [92, 130, 50, contentWidth - 272]
            : cols === 3
              ? [120, 250, contentWidth - 370]
              : Array(cols).fill(contentWidth / cols);

        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          const cellLines = [];
          let maxLines = 1;
          for (let c = 0; c < cols; c++) {
            const maxChars = Math.max(8, Math.floor((colWidths[c] - 8) / 4.4));
            const wrapped = wrapText(row[c] || '', maxChars);
            cellLines.push(wrapped);
            if (wrapped.length > maxLines) maxLines = wrapped.length;
          }
          const rowH = maxLines * 10.5 + 7;
          ensureSpace(rowH + 2);
          if (r === 0) {
            pdf.setColor(0.059, 0.09, 0.165);
            pdf.drawRect(marginX, y - rowH + 10, contentWidth, rowH, true, false);
          } else if (r % 2 === 1) {
            pdf.setColor(0.973, 0.98, 0.988);
            pdf.drawRect(marginX, y - rowH + 10, contentWidth, rowH, true, false);
          }
          pdf.setStrokeColor(0.82, 0.85, 0.9);
          pdf.drawRect(marginX, y - rowH + 10, contentWidth, rowH, false, true);

          let cx = marginX;
          for (let c = 0; c < cols; c++) {
            pdf.setColor(r === 0 ? 1 : 0.118, r === 0 ? 1 : 0.161, r === 0 ? 1 : 0.231);
            const linesInCell = cellLines[c];
            for (let l = 0; l < linesInCell.length; l++) {
              pdf.drawText(linesInCell[l], cx + 4, y - l * 10.5, r === 0 ? 'F2' : 'F1', 7.8);
            }
            cx += colWidths[c];
          }
          y -= rowH;
        }
        y -= 6;
      }
      continue;
    }

    const numMatch = line.match(/^(\d+)\.\s+(.*)$/);
    if (numMatch) {
      const wrapped = wrapText(`${numMatch[1]}. ${numMatch[2]}`, 96);
      ensureSpace(wrapped.length * 12 + 3);
      pdf.setColor(0.118, 0.161, 0.231);
      for (let idx = 0; idx < wrapped.length; idx++) {
        pdf.drawText(wrapped[idx], marginX + (idx === 0 ? 6 : 16), y, idx === 0 ? 'F2' : 'F1', 8.8);
        y -= 12;
      }
      continue;
    }

    const bulMatch = line.match(/^(\s*)[-*]\s+(.*)$/);
    if (bulMatch) {
      const indent = bulMatch[1].length > 0 ? 18 : 8;
      const wrapped = wrapText(`* ${bulMatch[2]}`, 94 - Math.floor(indent / 4));
      ensureSpace(wrapped.length * 11.5 + 2);
      pdf.setColor(0.118, 0.161, 0.231);
      for (let idx = 0; idx < wrapped.length; idx++) {
        pdf.drawText(wrapped[idx], marginX + indent + (idx === 0 ? 0 : 8), y, 'F1', 8.8);
        y -= 11.5;
      }
      continue;
    }

    const wrapped = wrapText(line, 98);
    ensureSpace(wrapped.length * 12 + 2);
    pdf.setColor(0.118, 0.161, 0.231);
    for (const wl of wrapped) {
      pdf.drawText(wl, marginX, y, 'F1', 9);
      y -= 12;
    }
  }

  // Add page numbers to all pages
  const totalPages = pdf.pages.length;
  for (let p = 0; p < totalPages; p++) {
    pdf.currentPage = pdf.pages[p];
    pdf.setColor(0.4, 0.45, 0.52);
    pdf.drawText(
      `ZS-COMPLETE-SUMMARY-2026-12-31   |   Page ${p + 1} of ${totalPages}`,
      marginX,
      24,
      'F1',
      8,
    );
  }

  const buf = pdf.build();
  fs.writeFileSync(pdfPath, buf);
  return { bytes: buf.length, pages: totalPages };
}

const root = path.resolve(__dirname, '..');
const mdPath = path.join(root, 'ZOIKOSHIELD_COMPLETE_PROJECT_SUMMARY.md');
const pdfPath = path.join(root, 'ZOIKOSHIELD_COMPLETE_PROJECT_SUMMARY.pdf');
const res = generatePdf(mdPath, pdfPath);
console.log(`Generated ${pdfPath} (${res.bytes} bytes, ${res.pages} pages)`);
