/** Client-side PDF table/CSV extractor powered by pdfjs-dist. */

import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export async function extractLinesFromPdfBuffer(arrayBuffer) {
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;
  const allLines = [];

  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const rowsByY = new Map();

    for (const item of content.items) {
      if (!item.str || !item.str.trim()) continue;
      const x = item.transform[4];
      const y = Math.round(item.transform[5] * 2) / 2;
      if (!rowsByY.has(y)) rowsByY.set(y, []);
      rowsByY.get(y).push({ x, str: item.str });
    }

    const sortedYs = [...rowsByY.keys()].sort((a, b) => b - a);
    for (const y of sortedYs) {
      const cells = rowsByY.get(y).sort((a, b) => a.x - b.x);
      // Merge horizontally adjacent text tokens on the same visual line
      let line = "";
      let prevRight = null;
      for (const c of cells) {
        if (prevRight !== null && c.x - prevRight > 2.5 && !line.endsWith(" ") && !c.str.startsWith(" ")) {
          line += " ";
        }
        line += c.str;
        prevRight = c.x + (c.width || c.str.length * 3.5);
      }
      const trimmed = line.trim();
      if (!trimmed || /^Page\s+\d+$/i.test(trimmed)) continue;
      allLines.push(trimmed);
    }
  }

  return allLines;
}

const SECTION_HEADERS = [
  { tag: "[ERP_ORDERS]", prefix: "erp_ref,order_id", key: "erpCsv" },
  { tag: "[RAZORPAY_RECON]", prefix: "entity_id,txn_type", key: "reconCsv" },
  { tag: "[BANK_STATEMENT]", prefix: "bank_txn_id,value_date", key: "bankCsv" },
  { tag: "[GST_INVOICES]", prefix: "tax_invoice_id,settlement_id", key: "gstCsv" },
];

function matchSectionHeader(line) {
  const upper = line.toUpperCase();
  for (const h of SECTION_HEADERS) {
    if (upper === h.tag) return { key: h.key, isTag: true };
    if (line.startsWith(h.prefix)) return { key: h.key, isTag: false };
  }
  return null;
}

export async function parseFinanceBatchPdf(arrayBuffer) {
  const lines = await extractLinesFromPdfBuffer(arrayBuffer);
  const sections = {
    erpCsv: [],
    reconCsv: [],
    bankCsv: [],
    gstCsv: [],
  };

  let current = null;
  for (const line of lines) {
    const matched = matchSectionHeader(line);
    if (matched) {
      current = matched.key;
      if (matched.isTag) continue;
    }

    if (current && line.includes(",")) {
      sections[current].push(line);
    }
  }

  return {
    erpCsv: sections.erpCsv.join("\n"),
    reconCsv: sections.reconCsv.join("\n"),
    bankCsv: sections.bankCsv.join("\n"),
    gstCsv: sections.gstCsv.join("\n"),
    counts: {
      erp: Math.max(0, sections.erpCsv.length - 1),
      recon: Math.max(0, sections.reconCsv.length - 1),
      bank: Math.max(0, sections.bankCsv.length - 1),
      gst: Math.max(0, sections.gstCsv.length - 1),
    },
  };
}

export async function extractSingleTableCsvFromPdf(arrayBuffer) {
  const lines = await extractLinesFromPdfBuffer(arrayBuffer);
  // Start at the first recognized CSV schema header, or fall back to the first wide CSV row (>= 4 columns)
  let startIdx = lines.findIndex((l) => {
    const m = matchSectionHeader(l);
    return m && !m.isTag;
  });
  if (startIdx === -1) {
    startIdx = lines.findIndex((l) => !/^\[.*\]$/.test(l) && l.split(",").length >= 4);
  }
  if (startIdx === -1) return "";

  const startSection = matchSectionHeader(lines[startIdx]);
  const out = [];
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\[.*\]$/.test(line)) {
      if (out.length > 0) break;
      continue;
    }
    if (i > startIdx && startSection) {
      const m = matchSectionHeader(line);
      if (m && m.key !== startSection.key) break;
    }
    if (line.includes(",")) {
      out.push(line);
    }
  }
  return out.join("\n");
}
