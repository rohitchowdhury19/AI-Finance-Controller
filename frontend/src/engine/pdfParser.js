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
    const upper = line.toUpperCase();
    if (upper === "[ERP_ORDERS]" || line.startsWith("erp_ref,order_id")) {
      current = "erpCsv";
      if (upper === "[ERP_ORDERS]") continue;
    } else if (upper === "[RAZORPAY_RECON]" || line.startsWith("entity_id,txn_type")) {
      current = "reconCsv";
      if (upper === "[RAZORPAY_RECON]") continue;
    } else if (upper === "[BANK_STATEMENT]" || line.startsWith("bank_txn_id,value_date")) {
      current = "bankCsv";
      if (upper === "[BANK_STATEMENT]") continue;
    } else if (upper === "[GST_INVOICES]" || line.startsWith("tax_invoice_id,settlement_id")) {
      current = "gstCsv";
      if (upper === "[GST_INVOICES]") continue;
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
  return lines.filter((l) => l.includes(",")).join("\n");
}
