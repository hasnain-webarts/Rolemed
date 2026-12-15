import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { formatReferringDoctor } from '@/lib/labCatalogUtils';

const PAGE_WIDTH = 595.28; // A4 width in pt
const PAGE_HEIGHT = 841.89; // A4 height in pt
const MARGIN_X = 40;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;
const TOP_Y = PAGE_HEIGHT - 38;
const BOTTOM_LIMIT = 58;

const COLORS = {
  navy: rgb(15 / 255, 23 / 255, 42 / 255),
  primary: rgb(11 / 255, 79 / 255, 138 / 255),
  accentBlue: rgb(2 / 255, 132 / 255, 199 / 255),
  softBlueBg: rgb(239 / 255, 246 / 255, 255 / 255),
  slateText: rgb(51 / 255, 65 / 255, 85 / 255),
  muted: rgb(100 / 255, 116 / 255, 139 / 255),
  lightBg: rgb(248 / 255, 250 / 255, 252 / 255),
  altRowBg: rgb(249 / 255, 251 / 255, 253 / 255),
  tableHeaderBg: rgb(226 / 255, 232 / 255, 240 / 255),
  border: rgb(203 / 255, 213 / 255, 225 / 255),
  emerald: rgb(21 / 255, 128 / 255, 61 / 255),
  emeraldBg: rgb(240 / 255, 253 / 255, 244 / 255),
  emeraldBorder: rgb(134 / 255, 239 / 255, 172 / 255),
  rose: rgb(185 / 255, 28 / 255, 28 / 255),
  roseBg: rgb(254 / 255, 242 / 255, 242 / 255),
  roseBorder: rgb(254 / 255, 202 / 255, 202 / 255),
  white: rgb(1, 1, 1),
};

/**
 * Normalizes clinical text so StandardFonts WinAnsi encoding never throws on
 * Greek/math glyphs (e.g. <=, >=, mu, em-dash, emojis).
 */
export function sanitizePdfText(value = '') {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/[\u03BC\u00B5]/g, 'u')
    .replace(/\u00D7/g, 'x')
    .replace(/\u00B0/g, ' deg')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2022\u25CF]/g, '|')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[^\n\x20-\x7E\xA0-\xFF]/g, '');
}

/**
 * Builds a clean PDF attachment filename from invoiceId or primary orderId.
 */
export function buildLabReportPdfFilename(data = {}) {
  const reportList = Array.isArray(data.reports) ? data.reports : [];
  const rawToken =
    reportList.length > 1 && data.invoiceId
      ? data.invoiceId
      : reportList[0]?.orderId || data.orderId || data.invoiceId || 'LAB-REPORT';
  const primary = String(rawToken).split(',')[0].trim();
  const safeToken =
    primary.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'LAB-REPORT';
  return `RoleMed-Lab-Report-${safeToken}.pdf`;
}

function wrapLines(text, font, fontSize, maxWidth) {
  const cleaned = sanitizePdfText(text);
  if (!cleaned) return [''];
  const paragraphs = cleaned.split('\n');
  const lines = [];

  for (const para of paragraphs) {
    const trimmedRight = para.replace(/\s+$/, '');
    if (!trimmedRight) {
      lines.push('');
      continue;
    }

    const words = trimmedRight.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        currentLine = candidate;
      } else if (!currentLine) {
        // Hard-wrap an exceptionally long unbroken token
        let chunk = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        currentLine = chunk;
      } else {
        lines.push(currentLine);
        if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
          currentLine = word;
        } else {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
              chunk += ch;
            } else {
              if (chunk) lines.push(chunk);
              chunk = ch;
            }
          }
          currentLine = chunk;
        }
      }
    }

    if (currentLine) {
      lines.push(currentLine);
    }
  }

  return lines.length > 0 ? lines : [''];
}

function normalizeReportsForPdf(data = {}) {
  const fallbackOrderId = data.orderId || 'LAB-000';
  const fallbackTestName = data.testName || 'Diagnostic Investigation';
  const rawList =
    Array.isArray(data.reports) && data.reports.length > 0
      ? data.reports
      : [
          {
            orderId: fallbackOrderId,
            testName: fallbackTestName,
            specimenType: data.specimenType || '',
            doctorName: data.doctorName || '',
            date: data.date || '',
            processedBy: data.processedBy || '',
            findings: data.findings || '',
            criticalAlert: Boolean(data.criticalAlert),
            priority: data.priority || 'Routine',
            metricRows: Array.isArray(data.metricRows) ? data.metricRows : [],
            resultMetrics: data.resultMetrics || {},
          },
        ];

  return rawList.map((entry) => {
    const metricRows =
      Array.isArray(entry.metricRows) && entry.metricRows.length > 0
        ? entry.metricRows
        : Object.entries(entry.resultMetrics || {})
            .filter(([k, v]) => k !== 'findings' && v !== '' && v !== null && v !== undefined)
            .map(([k, v]) => ({
              name: String(k).toUpperCase(),
              value: String(v),
              referenceRange: '-',
            }));

    return {
      orderId: entry.orderId || fallbackOrderId,
      testName: entry.testName || fallbackTestName,
      specimenType: entry.specimenType || data.specimenType || 'Blood',
      doctorName: entry.doctorName || data.doctorName || '',
      date: entry.date || data.date || '',
      processedBy: entry.processedBy || data.processedBy || 'Laboratory Technologist',
      findings: entry.findings || '',
      criticalAlert: Boolean(entry.criticalAlert || entry.priority === 'Emergency'),
      metricRows,
    };
  });
}

function drawRightAlignedText(page, text, rightX, y, font, size, color) {
  const safe = sanitizePdfText(text);
  const width = font.widthOfTextAtSize(safe, size);
  page.drawText(safe, {
    x: rightX - width,
    y,
    size,
    font,
    color,
  });
}

/**
 * Generates an official RoleMed Healthcare System A4 letterhead PDF buffer
 * for consolidated or single completed laboratory test reports.
 */
export async function generateLabReportPdf(data = {}) {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const reports = normalizeReportsForPdf(data);
  const patientName = sanitizePdfText(data.patientName || 'Patient');
  const patientId = sanitizePdfText(data.patientId || 'N/A');
  const invoiceId = sanitizePdfText(data.invoiceId || '');
  const primaryDoctor = formatReferringDoctor(
    data.doctorName || reports[0]?.doctorName || ''
  );
  const reportDate = sanitizePdfText(
    data.date || reports[0]?.date || new Date().toISOString().slice(0, 10)
  );
  const refBadge = sanitizePdfText(
    invoiceId || reports[0]?.orderId || data.orderId || 'LAB-REPORT'
  );
  const details = data.patientDetails && typeof data.patientDetails === 'object' ? data.patientDetails : {};
  const demographicParts = [
    details.gender ? sanitizePdfText(details.gender) : '',
    details.age !== undefined && details.age !== null && details.age !== ''
      ? `${sanitizePdfText(details.age)} yrs`
      : '',
    details.bloodGroup ? `Blood: ${sanitizePdfText(details.bloodGroup)}` : '',
    details.phone ? sanitizePdfText(details.phone) : '',
  ].filter(Boolean);

  pdfDoc.setTitle(sanitizePdfText(`RoleMed Official Lab Report - ${patientName}`));
  pdfDoc.setSubject(sanitizePdfText(`Diagnostic Report ${refBadge}`));
  pdfDoc.setCreator('RoleMed RB-HMS Clinical Laboratories');

  const pages = [];
  let page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  pages.push(page);
  let y = TOP_Y;

  const drawMainLetterhead = () => {
    const logoSize = 42;
    const logoY = y - logoSize + 8;

    // Blue RM institutional monogram badge
    page.drawRectangle({
      x: MARGIN_X,
      y: logoY,
      width: logoSize,
      height: logoSize,
      color: COLORS.primary,
    });
    const rmWidth = fontBold.widthOfTextAtSize('RM', 16);
    page.drawText('RM', {
      x: MARGIN_X + (logoSize - rmWidth) / 2,
      y: logoY + 15,
      size: 16,
      font: fontBold,
      color: COLORS.white,
    });

    const textStartX = MARGIN_X + logoSize + 12;
    page.drawText('ROLEMED HEALTHCARE SYSTEM', {
      x: textStartX,
      y: y - 4,
      size: 15,
      font: fontBold,
      color: COLORS.navy,
    });
    page.drawText('TERTIARY CARE TEACHING HOSPITAL & DIAGNOSTICS CENTER', {
      x: textStartX,
      y: y - 18,
      size: 7.5,
      font: fontBold,
      color: COLORS.muted,
    });
    page.drawText('Civil Lines, Sialkot, Punjab, Pakistan | Ph: +92 (52) 429-8800 | UAN: 111-ROLEMED', {
      x: textStartX,
      y: y - 30,
      size: 7.5,
      font: fontRegular,
      color: COLORS.muted,
    });

    const rightX = PAGE_WIDTH - MARGIN_X;
    drawRightAlignedText(page, 'OFFICIAL DIAGNOSTIC LAB REPORT', rightX, y - 3, fontBold, 9.5, COLORS.primary);
    drawRightAlignedText(page, 'Dept. of Pathology | ISO 15189 Certified', rightX, y - 15, fontRegular, 7.5, COLORS.muted);
    drawRightAlignedText(page, `Ref: ${refBadge}`, rightX, y - 26, fontMono, 8, COLORS.navy);
    drawRightAlignedText(page, `Issued: ${reportDate}`, rightX, y - 36, fontRegular, 7.5, COLORS.muted);

    y -= 44;
    page.drawLine({
      start: { x: MARGIN_X, y },
      end: { x: PAGE_WIDTH - MARGIN_X, y },
      thickness: 1.6,
      color: COLORS.navy,
    });
    y -= 14;
  };

  const drawContinuationHeader = () => {
    page.drawText(sanitizePdfText(`ROLEMED HEALTHCARE SYSTEM - Official Lab Report (${refBadge})`), {
      x: MARGIN_X,
      y: TOP_Y - 4,
      size: 8.5,
      font: fontBold,
      color: COLORS.primary,
    });
    drawRightAlignedText(page, `Patient: ${patientName} (${patientId})`, PAGE_WIDTH - MARGIN_X, TOP_Y - 4, fontRegular, 8, COLORS.muted);
    page.drawLine({
      start: { x: MARGIN_X, y: TOP_Y - 11 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: TOP_Y - 11 },
      thickness: 0.75,
      color: COLORS.border,
    });
    y = TOP_Y - 24;
  };

  const ensureSpace = (neededHeight) => {
    if (y - neededHeight >= BOTTOM_LIMIT) {
      return false;
    }
    page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    pages.push(page);
    drawContinuationHeader();
    return true;
  };

  drawMainLetterhead();

  // Patient & Billing Metadata Box
  const hasDemographics = demographicParts.length > 0;
  const patientBoxHeight = hasDemographics ? 68 : 54;
  page.drawRectangle({
    x: MARGIN_X,
    y: y - patientBoxHeight,
    width: CONTENT_WIDTH,
    height: patientBoxHeight,
    color: COLORS.lightBg,
    borderColor: COLORS.border,
    borderWidth: 0.75,
  });

  const col1X = MARGIN_X + 12;
  const col2X = MARGIN_X + 215;
  const col3X = MARGIN_X + 385;

  page.drawText('PATIENT NAME', { x: col1X, y: y - 14, size: 7, font: fontBold, color: COLORS.muted });
  page.drawText(patientName.slice(0, 32), { x: col1X, y: y - 26, size: 10, font: fontBold, color: COLORS.navy });

  page.drawText('PATIENT MRN / ID', { x: col2X, y: y - 14, size: 7, font: fontBold, color: COLORS.muted });
  page.drawText(patientId, { x: col2X, y: y - 26, size: 9.5, font: fontMono, color: COLORS.primary });

  page.drawText('BILLING VERIFICATION', { x: col3X, y: y - 14, size: 7, font: fontBold, color: COLORS.muted });
  page.drawText('Paid & Settled', { x: col3X, y: y - 26, size: 9.5, font: fontBold, color: COLORS.emerald });

  page.drawText('REFERRING PHYSICIAN', { x: col1X, y: y - 39, size: 6.5, font: fontBold, color: COLORS.muted });
  page.drawText(sanitizePdfText(primaryDoctor).slice(0, 34), { x: col1X, y: y - 49, size: 8.5, font: fontRegular, color: COLORS.slateText });

  page.drawText('EXAMINATIONS', { x: col2X, y: y - 39, size: 6.5, font: fontBold, color: COLORS.muted });
  page.drawText(`${reports.length} Diagnostic Test${reports.length === 1 ? '' : 's'}`, {
    x: col2X,
    y: y - 49,
    size: 8.5,
    font: fontRegular,
    color: COLORS.slateText,
  });

  page.drawText('INVOICE / REPORT DATE', { x: col3X, y: y - 39, size: 6.5, font: fontBold, color: COLORS.muted });
  page.drawText(invoiceId ? `${invoiceId} | ${reportDate}` : reportDate, {
    x: col3X,
    y: y - 49,
    size: 8,
    font: fontRegular,
    color: COLORS.slateText,
  });

  if (hasDemographics) {
    page.drawText(sanitizePdfText(`Demographics: ${demographicParts.join(' | ')}`), {
      x: col1X,
      y: y - 62,
      size: 7.5,
      font: fontRegular,
      color: COLORS.muted,
    });
  }

  y -= patientBoxHeight + 16;

  // Render Each Test Report Section
  const colParamW = 205;
  const colValW = 135;
  const colRefW = CONTENT_WIDTH - colParamW - colValW;

  const drawTableHeader = () => {
    const headerH = 20;
    page.drawRectangle({
      x: MARGIN_X,
      y: y - headerH,
      width: CONTENT_WIDTH,
      height: headerH,
      color: COLORS.tableHeaderBg,
      borderColor: COLORS.border,
      borderWidth: 0.75,
    });
    page.drawText('PARAMETER', { x: MARGIN_X + 8, y: y - 13, size: 7.5, font: fontBold, color: COLORS.slateText });
    page.drawText('OBSERVED RESULT', { x: MARGIN_X + colParamW + 8, y: y - 13, size: 7.5, font: fontBold, color: COLORS.slateText });
    page.drawText('NORMAL REFERENCE RANGE', { x: MARGIN_X + colParamW + colValW + 8, y: y - 13, size: 7.5, font: fontBold, color: COLORS.slateText });
    y -= headerH;
  };

  for (let idx = 0; idx < reports.length; idx++) {
    const entry = reports[idx];

    // Ensure banner + at least header space before starting a new test section
    ensureSpace(88);

    const testTitleLines = wrapLines(entry.testName, fontBold, 10.5, CONTENT_WIDTH - 135);
    const headerH = 26 + (testTitleLines.length - 1) * 13;

    page.drawRectangle({
      x: MARGIN_X,
      y: y - headerH,
      width: CONTENT_WIDTH,
      height: headerH,
      color: COLORS.softBlueBg,
      borderColor: COLORS.border,
      borderWidth: 0.75,
    });
    page.drawRectangle({
      x: MARGIN_X,
      y: y - headerH,
      width: 4,
      height: headerH,
      color: entry.criticalAlert ? COLORS.rose : COLORS.primary,
    });

    testTitleLines.forEach((line, lineIdx) => {
      page.drawText(line, {
        x: MARGIN_X + 12,
        y: y - 13 - lineIdx * 13,
        size: 10.5,
        font: fontBold,
        color: COLORS.navy,
      });
    });

    const metaSubY = y - 13 - (testTitleLines.length - 1) * 13 - 11;
    page.drawText(
      sanitizePdfText(`Specimen: ${entry.specimenType} | Verified By: ${entry.processedBy}`),
      {
        x: MARGIN_X + 12,
        y: metaSubY,
        size: 7.5,
        font: fontRegular,
        color: COLORS.muted,
      }
    );

    drawRightAlignedText(page, entry.orderId, PAGE_WIDTH - MARGIN_X - 10, y - 13, fontMono, 9, COLORS.primary);
    if (entry.date) {
      drawRightAlignedText(page, entry.date, PAGE_WIDTH - MARGIN_X - 10, metaSubY, fontRegular, 7.5, COLORS.muted);
    }

    y -= headerH + 6;

    if (entry.criticalAlert) {
      ensureSpace(26);
      const alertH = 20;
      page.drawRectangle({
        x: MARGIN_X,
        y: y - alertH,
        width: CONTENT_WIDTH,
        height: alertH,
        color: COLORS.roseBg,
        borderColor: COLORS.roseBorder,
        borderWidth: 0.75,
      });
      page.drawText('CRITICAL CLINICAL ALERT: Immediate physician review and clinical correlation recommended.', {
        x: MARGIN_X + 10,
        y: y - 13,
        size: 8,
        font: fontBold,
        color: COLORS.rose,
      });
      y -= alertH + 6;
    }

    if (entry.metricRows.length > 0) {
      ensureSpace(44);
      drawTableHeader();

      for (let rIdx = 0; rIdx < entry.metricRows.length; rIdx++) {
        const row = entry.metricRows[rIdx];
        const paramLines = wrapLines(row.name || '-', fontBold, 8.5, colParamW - 14);
        const valLines = wrapLines(row.value || '-', fontBold, 8.5, colValW - 14);
        const refLines = wrapLines(row.referenceRange || '-', fontRegular, 8, colRefW - 14);
        const maxLines = Math.max(paramLines.length, valLines.length, refLines.length);
        const rowH = Math.max(19, maxLines * 11 + 8);

        if (ensureSpace(rowH + 4)) {
          drawTableHeader();
        }

        page.drawRectangle({
          x: MARGIN_X,
          y: y - rowH,
          width: CONTENT_WIDTH,
          height: rowH,
          color: rIdx % 2 === 1 ? COLORS.altRowBg : COLORS.white,
          borderColor: COLORS.border,
          borderWidth: 0.5,
        });

        paramLines.forEach((line, lIdx) => {
          page.drawText(line, {
            x: MARGIN_X + 8,
            y: y - 12 - lIdx * 11,
            size: 8.5,
            font: fontBold,
            color: COLORS.navy,
          });
        });

        valLines.forEach((line, lIdx) => {
          page.drawText(line, {
            x: MARGIN_X + colParamW + 8,
            y: y - 12 - lIdx * 11,
            size: 8.5,
            font: fontBold,
            color: entry.criticalAlert ? COLORS.rose : COLORS.accentBlue,
          });
        });

        refLines.forEach((line, lIdx) => {
          page.drawText(line, {
            x: MARGIN_X + colParamW + colValW + 8,
            y: y - 12 - lIdx * 11,
            size: 8,
            font: fontRegular,
            color: COLORS.muted,
          });
        });

        y -= rowH;
      }

      y -= 8;
    }

    const findingsText = sanitizePdfText(
      entry.findings ||
        'Pathological evaluation completed and verified within standard laboratory protocol.'
    );
    const findingsLines = wrapLines(findingsText, fontRegular, 8.5, CONTENT_WIDTH - 20);
    const findingsH = 22 + findingsLines.length * 11.5;

    ensureSpace(findingsH + 10);
    page.drawRectangle({
      x: MARGIN_X,
      y: y - findingsH,
      width: CONTENT_WIDTH,
      height: findingsH,
      color: COLORS.lightBg,
      borderColor: COLORS.border,
      borderWidth: 0.75,
    });
    page.drawText('PATHOLOGICAL FINDINGS & CLINICAL IMPRESSION', {
      x: MARGIN_X + 10,
      y: y - 12,
      size: 7,
      font: fontBold,
      color: COLORS.muted,
    });

    findingsLines.forEach((line, lIdx) => {
      page.drawText(line, {
        x: MARGIN_X + 10,
        y: y - 24 - lIdx * 11.5,
        size: 8.5,
        font: fontRegular,
        color: COLORS.slateText,
      });
    });

    y -= findingsH + (idx < reports.length - 1 ? 14 : 18);
  }

  // Sign-off & QC Seal Block
  ensureSpace(64);
  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: PAGE_WIDTH - MARGIN_X, y },
    thickness: 0.75,
    color: COLORS.border,
  });
  y -= 14;

  const signerName = sanitizePdfText(
    data.processedBy || reports[0]?.processedBy || 'Laboratory Technologist'
  );
  page.drawText('DIGITALLY VERIFIED & RELEASED BY', {
    x: MARGIN_X,
    y,
    size: 7,
    font: fontBold,
    color: COLORS.muted,
  });
  page.drawText(signerName, {
    x: MARGIN_X,
    y: y - 12,
    size: 9.5,
    font: fontBold,
    color: COLORS.navy,
  });
  page.drawText('Department of Pathology & Clinical Laboratories - RoleMed Healthcare System', {
    x: MARGIN_X,
    y: y - 23,
    size: 7.5,
    font: fontRegular,
    color: COLORS.muted,
  });

  const sealW = 175;
  const sealH = 34;
  const sealX = PAGE_WIDTH - MARGIN_X - sealW;
  const sealY = y - 24;
  page.drawRectangle({
    x: sealX,
    y: sealY,
    width: sealW,
    height: sealH,
    color: COLORS.emeraldBg,
    borderColor: COLORS.emeraldBorder,
    borderWidth: 0.9,
  });
  page.drawText('QC APPROVED | OFFICIAL REPORT', {
    x: sealX + 12,
    y: sealY + 19,
    size: 8,
    font: fontBold,
    color: COLORS.emerald,
  });
  page.drawText('Authenticated Electronic Laboratory Record', {
    x: sealX + 12,
    y: sealY + 8,
    size: 7,
    font: fontRegular,
    color: COLORS.muted,
  });

  // Footer with page numbers on every page
  const totalPages = pages.length;
  for (let pIdx = 0; pIdx < totalPages; pIdx++) {
    const targetPage = pages[pIdx];
    targetPage.drawLine({
      start: { x: MARGIN_X, y: 42 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: 42 },
      thickness: 0.5,
      color: COLORS.border,
    });
    targetPage.drawText(
      'RoleMed RB-HMS | Electronically generated diagnostic report. Correlate clinically with attending physician.',
      {
        x: MARGIN_X,
        y: 30,
        size: 7,
        font: fontRegular,
        color: COLORS.muted,
      }
    );
    drawRightAlignedText(
      targetPage,
      `Page ${pIdx + 1} of ${totalPages}`,
      PAGE_WIDTH - MARGIN_X,
      30,
      fontBold,
      7.5,
      COLORS.muted
    );
  }

  const pdfBytes = await pdfDoc.save();
  return {
    buffer: Buffer.from(pdfBytes),
    filename: buildLabReportPdfFilename(data),
    contentType: 'application/pdf',
  };
}
