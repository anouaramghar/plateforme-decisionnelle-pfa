// A small PDF 1.4 writer: Helvetica text, rules and tables on A4 pages. Enough
// for the demo's reports without shipping a PDF library.

import type { ReportDocument } from './reports'

const PAGE = { width: 595, height: 842, margin: 40 }
const ROW_HEIGHT = 16
/** Average Helvetica glyph width, as a share of the font size. */
const GLYPH = 0.52

/** The WinAnsi code points that differ from Latin-1 and occur in the reports. */
const WIN_ANSI: Record<string, number> = { '—': 0x97, '–': 0x96, '’': 0x92, 'œ': 0x9c, '…': 0x85, '€': 0x80 }

const encode = (text: string) =>
  Array.from(text, char => {
    const code = WIN_ANSI[char] ?? char.charCodeAt(0)
    return String.fromCharCode(code < 256 ? code : 0x3f)
  }).join('')
const literal = (text: string) => `(${encode(text).replace(/[\\()]/g, '\\$&')})`

export function renderPdf(report: ReportDocument): Blob {
  const pages: string[][] = []
  let y = 0
  const draw = (operator: string) => pages[pages.length - 1].push(operator)
  const text = (x: number, size: number, value: string, bold = false, gray = 0) =>
    draw(`BT ${gray} g /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${y} Td ${literal(value)} Tj ET`)
  const rule = () => draw(`0.85 G 0.5 w ${PAGE.margin} ${y} m ${PAGE.width - PAGE.margin} ${y} l S`)

  const newPage = () => {
    pages.push([])
    y = PAGE.height - PAGE.margin
    text(PAGE.margin, 10, 'ENIAD · BERKANE', true)
    text(PAGE.width - PAGE.margin - 170, 8, `Données fictives de démonstration · ${report.date}`, false, 0.5)
    y -= 8
    rule()
    y -= 28
  }
  const need = (height: number) => { if (y - height < PAGE.margin + 20) newPage() }

  newPage()
  text(PAGE.margin, 18, report.title, true)
  y -= 16
  text(PAGE.margin, 9, report.subtitle, false, 0.4)
  y -= 26

  for (const section of report.sections) {
    const width = (PAGE.width - 2 * PAGE.margin) / section.headers.length
    const row = (cells: string[], bold: boolean) => {
      const fit = Math.floor((width - 6) / (8 * GLYPH))
      cells.forEach((cell, i) =>
        text(PAGE.margin + i * width, 8, cell.length > fit ? `${cell.slice(0, fit - 1)}…` : cell, bold))
      y -= 5
      rule()
      y -= ROW_HEIGHT - 5
    }

    need(80)
    text(PAGE.margin, 12, section.title, true)
    y -= 14
    if (section.lead) {
      text(PAGE.margin, 8, section.lead, false, 0.4)
      y -= 14
    }
    y -= 4
    row(section.headers, true)
    for (const cells of section.rows) {
      need(ROW_HEIGHT)
      row(cells, false)
    }
    y -= 16
  }

  pages.forEach((page, i) => {
    page.push(`BT 0.5 g /F1 8 Tf ${PAGE.width / 2 - 90} 28 Td ${literal(`Plateforme décisionnelle ENIAD · ${i + 1} / ${pages.length}`)} Tj ET`)
  })

  // Objects 1-4 are the catalog, page tree and fonts; each page then takes two.
  const pageObject = (i: number) => 5 + i * 2
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageObject(i)} 0 R`).join(' ')}] >>`,
    font('Helvetica'),
    font('Helvetica-Bold'),
    ...pages.flatMap((page, i) => {
      const content = page.join('\n')
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageObject(i) + 1} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ]
    }),
  ]

  let file = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = file.length
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  file += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`

  // Every character is one byte at this point, so string offsets are byte offsets.
  return new Blob([Uint8Array.from(file, char => char.charCodeAt(0))], { type: 'application/pdf' })
}
