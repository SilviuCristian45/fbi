import PDFDocument from 'pdfkit';

export interface PdfSighting {
  reportedBy: string;
  time: Date;
  details: string;
  lat: number;
  lng: number;
}

export interface PdfDossierData {
  name: string;
  description: string;
  imageUrl?: string | null;
  sightings: PdfSighting[];
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(
    date.getUTCDate(),
  )} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

export function generateDossierPdf(data: PdfDossierData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 56, // ~2 cm
      bufferPages: true,
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // 1. HEADER
    const headerTop = doc.y;
    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor('#1565C0')
      .text('FEDERAL BUREAU OF INVESTIGATION', doc.page.margins.left, headerTop, {
        width: pageWidth - 110,
      });

    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#333333')
      .text('CRIMINAL INVESTIGATION DIVISION', {
        characterSpacing: 1,
      });

    doc
      .font('Helvetica-Bold')
      .fontSize(14)
      .fillColor('#D32F2F')
      .text('TOP SECRET', doc.page.margins.left + pageWidth - 105, headerTop + 2, {
        width: 105,
        align: 'right',
      });

    doc.y = Math.max(doc.y, headerTop + 52);

    // 2. SUBJECT SECTION
    const subjectTop = doc.y;
    const mugshotWidth = 110;
    const mugshotHeight = 135;
    const textWidth = pageWidth - mugshotWidth - 16;

    doc
      .font('Helvetica-Bold')
      .fontSize(15)
      .fillColor('#111111')
      .text(`SUBJECT: ${(data.name || 'UNKNOWN').toUpperCase()}`, doc.page.margins.left, subjectTop, {
        width: textWidth,
      });

    doc
      .moveDown(0.5)
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor('#D32F2F')
      .text('STATUS: WANTED / FUGITIVE', { width: textWidth });

    doc
      .moveDown(0.5)
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor('#111111')
      .text('DESCRIPTION:', { width: textWidth });

    doc
      .font('Helvetica-Oblique')
      .fontSize(10.5)
      .fillColor('#222222')
      .text(data.description || 'No description available.', {
        width: textWidth,
      });

    // Mugshot placeholder box on the right
    const boxX = doc.page.margins.left + pageWidth - mugshotWidth;
    doc
      .save()
      .rect(boxX, subjectTop, mugshotWidth, mugshotHeight)
      .fill('#E0E0E0')
      .restore();

    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor('#616161')
      .text('MUGSHOT', boxX, subjectTop + mugshotHeight / 2 - 6, {
        width: mugshotWidth,
        align: 'center',
      });

    doc.y = Math.max(doc.y, subjectTop + mugshotHeight) + 20;

    // Divider line
    doc
      .moveTo(doc.page.margins.left, doc.y)
      .lineTo(doc.page.margins.left + pageWidth, doc.y)
      .lineWidth(1)
      .strokeColor('#E0E0E0')
      .stroke();

    doc.moveDown(1);

    // 3. SURVEILLANCE LOG TABLE
    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor('#111111')
      .text('SURVEILLANCE LOG', doc.page.margins.left);

    doc.moveDown(0.5);

    const colWidths = {
      timestamp: 95,
      agent: 90,
      coords: 110,
      details: pageWidth - 95 - 90 - 110,
    };

    const drawTableHeader = () => {
      const y = doc.y;
      doc
        .save()
        .rect(doc.page.margins.left, y, pageWidth, 22)
        .fill('#EEEEEE')
        .restore();

      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#111111');
      let x = doc.page.margins.left + 4;
      doc.text('TIMESTAMP', x, y + 6, { width: colWidths.timestamp - 8 });
      x += colWidths.timestamp;
      doc.text('AGENT', x, y + 6, { width: colWidths.agent - 8 });
      x += colWidths.agent;
      doc.text('DETAILS', x, y + 6, { width: colWidths.details - 8 });
      x += colWidths.details;
      doc.text('COORDS', x, y + 6, { width: colWidths.coords - 8 });

      doc
        .moveTo(doc.page.margins.left, y + 22)
        .lineTo(doc.page.margins.left + pageWidth, y + 22)
        .lineWidth(1)
        .strokeColor('#000000')
        .stroke();

      doc.y = y + 26;
    };

    drawTableHeader();

    if (data.sightings.length === 0) {
      doc
        .font('Helvetica-Oblique')
        .fontSize(10)
        .fillColor('#666666')
        .text('No surveillance sightings recorded yet.', doc.page.margins.left + 4, doc.y + 4);
    } else {
      for (const log of data.sightings) {
        if (doc.y > doc.page.height - doc.page.margins.bottom - 50) {
          doc.addPage();
          drawTableHeader();
        }

        const rowY = doc.y;
        const detailsText = log.details || '-';
        const rowHeight = Math.max(
          18,
          doc
            .font('Helvetica')
            .fontSize(9.5)
            .heightOfString(detailsText, { width: colWidths.details - 8 }) + 6,
        );

        doc.font('Helvetica').fontSize(9.5).fillColor('#222222');
        let x = doc.page.margins.left + 4;
        doc.text(formatTimestamp(new Date(log.time)), x, rowY + 2, {
          width: colWidths.timestamp - 8,
        });
        x += colWidths.timestamp;
        doc.text(log.reportedBy || '-', x, rowY + 2, {
          width: colWidths.agent - 8,
        });
        x += colWidths.agent;
        doc.text(detailsText, x, rowY + 2, {
          width: colWidths.details - 8,
        });
        x += colWidths.details;
        doc.text(`${Number(log.lat).toFixed(4)}, ${Number(log.lng).toFixed(4)}`, x, rowY + 2, {
          width: colWidths.coords - 8,
        });

        doc
          .moveTo(doc.page.margins.left, rowY + rowHeight)
          .lineTo(doc.page.margins.left + pageWidth, rowY + rowHeight)
          .lineWidth(0.5)
          .strokeColor('#E0E0E0')
          .stroke();

        doc.y = rowY + rowHeight + 4;
      }
    }

    // 4. FOOTER on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const footerY = doc.page.height - doc.page.margins.bottom + 15;
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor('#555555')
        .text(
          `Page ${i + 1} | CONFIDENTIAL DOCUMENT | DO NOT DISTRIBUTE`,
          doc.page.margins.left,
          footerY,
          {
            width: pageWidth,
            align: 'center',
            lineBreak: false,
          },
        );
    }

    doc.end();
  });
}
