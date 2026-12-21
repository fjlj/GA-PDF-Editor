// ==========================================
// excel-import.js: HYBRID EXCEL / CSV -> PDF CONVERTER
// 1) WebView2 desktop shell: native Microsoft Excel COM (or LibreOffice)
// 2) Offline browser / fallback: JSZip + XML/CSV parser + html2canvas + pdf-lib
// ==========================================

(function () {
    const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const XLSM_MIME = "application/vnd.ms-excel.sheet.macroEnabled.12";
    const XLS_MIME = "application/vnd.ms-excel";
    const CSV_MIME = "text/csv";

    window.isExcelFile = function (file) {
        if (!file) return false;
        const lower = String(file.name || "").toLowerCase();
        return lower.endsWith(".xlsx")
            || lower.endsWith(".xls")
            || lower.endsWith(".xlsm")
            || lower.endsWith(".csv")
            || file.type === XLSX_MIME
            || file.type === XLSM_MIME
            || file.type === XLS_MIME
            || file.type === CSV_MIME;
    };

    window.needsPdfConversion = function (file) {
        return (typeof window.isDocxFile === "function" && window.isDocxFile(file))
            || window.isExcelFile(file);
    };

    function toPdfFilename(name) {
        const raw = String(name || "spreadsheet.xlsx");
        if (/\.(?:xlsx|xlsm|xls|csv)$/i.test(raw)) {
            return raw.replace(/\.(?:xlsx|xlsm|xls|csv)$/i, ".pdf");
        }
        return raw + ".pdf";
    }

    function sanitizeWinAnsi(text) {
        return String(text || "")
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/[\u201C\u201D]/g, '"')
            .replace(/[\u2013\u2014]/g, "-")
            .replace(/\u2026/g, "...")
            .replace(/\u00A0/g, " ")
            .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ");
    }

    /**
     * Parse RFC-4180 CSV text into a 2D array of strings.
     */
    function parseCsvText(text) {
        const rows = [];
        let row = [];
        let cur = "";
        let inQuotes = false;
        const src = String(text || "").replace(/^\uFEFF/, "");

        for (let i = 0; i < src.length; i++) {
            const ch = src[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (src[i + 1] === '"') {
                        cur += '"';
                        i++;
                    } else {
                        inQuotes = false;
                    }
                } else {
                    cur += ch;
                }
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === ",") {
                row.push(cur);
                cur = "";
            } else if (ch === "\r") {
                if (src[i + 1] === "\n") i++;
                row.push(cur);
                rows.push(row);
                row = [];
                cur = "";
            } else if (ch === "\n") {
                row.push(cur);
                rows.push(row);
                row = [];
                cur = "";
            } else {
                cur += ch;
            }
        }
        if (cur.length > 0 || row.length > 0) {
            row.push(cur);
            rows.push(row);
        }
        while (rows.length && rows[rows.length - 1].every((c) => c === "")) {
            rows.pop();
        }
        return rows;
    }

    /**
     * Convert Excel column letters ("A", "Z", "AA") to 0-based index.
     */
    function colLettersToIndex(letters) {
        let idx = 0;
        const s = String(letters || "").toUpperCase();
        for (let i = 0; i < s.length; i++) {
            const code = s.charCodeAt(i);
            if (code >= 65 && code <= 90) {
                idx = idx * 26 + (code - 64);
            }
        }
        return Math.max(0, idx - 1);
    }

    /**
     * Parse an A1-style cell reference ("B12") into 0-based { row, col }.
     */
    function parseCellRef(ref) {
        const m = /^([A-Za-z]+)(\d+)$/.exec(String(ref || "").trim());
        if (!m) return null;
        return {
            col: colLettersToIndex(m[1]),
            row: Math.max(0, parseInt(m[2], 10) - 1)
        };
    }

    function formatExcelSerialDate(serial) {
        if (!Number.isFinite(serial)) return String(serial);
        // Excel epoch 1899-12-30 (accounting for 1900 leap-year bug)
        const utcMs = Math.round((serial - 25569) * 86400 * 1000);
        const d = new Date(utcMs);
        if (isNaN(d.getTime())) return String(serial);
        const yyyy = d.getUTCFullYear();
        const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
        const dd = String(d.getUTCDate()).padStart(2, "0");
        return `${yyyy}-${mm}-${dd}`;
    }

    function isBuiltInDateNumFmt(numFmtId) {
        return (numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 45 && numFmtId <= 47);
    }

    function parseXml(xmlText) {
        return new DOMParser().parseFromString(xmlText, "application/xml");
    }

    function getElementsByLocalName(parent, localName) {
        const out = [];
        const nodes = parent.getElementsByTagName("*");
        for (let i = 0; i < nodes.length; i++) {
            if (nodes[i].localName === localName) out.push(nodes[i]);
        }
        return out;
    }

    function normalizeZipPath(target) {
        const clean = String(target || "").replace(/^\/+/, "");
        if (clean.startsWith("xl/")) return clean;
        return "xl/" + clean.replace(/^\.\//, "");
    }

    async function parseXlsxWorkbook(arrayBuffer) {
        if (!window.JSZip) {
            throw new Error("JSZip is not loaded.");
        }
        const zip = await window.JSZip.loadAsync(arrayBuffer);

        // 1. Shared strings
        const sharedStrings = [];
        const ssEntry = zip.file("xl/sharedStrings.xml");
        if (ssEntry) {
            const ssDoc = parseXml(await ssEntry.async("string"));
            const siNodes = getElementsByLocalName(ssDoc, "si");
            for (const si of siNodes) {
                const tNodes = getElementsByLocalName(si, "t");
                let text = "";
                for (const t of tNodes) text += t.textContent || "";
                sharedStrings.push(text);
            }
        }

        // 2. Styles (bold font indices + date numFmtIds)
        const boldXf = new Set();
        const dateXf = new Set();
        const stylesEntry = zip.file("xl/styles.xml");
        if (stylesEntry) {
            const stDoc = parseXml(await stylesEntry.async("string"));
            const customDateFmts = new Set();
            for (const nf of getElementsByLocalName(stDoc, "numFmt")) {
                const id = parseInt(nf.getAttribute("numFmtId") || "", 10);
                const code = (nf.getAttribute("formatCode") || "").toLowerCase();
                if (Number.isFinite(id) && /[ymdhs]/.test(code) && !/\[h\]/.test(code) && !/"[^"]*[ymd][^"]*"/.test(code)) {
                    customDateFmts.add(id);
                }
            }
            const boldFonts = new Set();
            const fontsEl = getElementsByLocalName(stDoc, "fonts")[0];
            if (fontsEl) {
                const fontNodes = getElementsByLocalName(fontsEl, "font");
                fontNodes.forEach((fNode, idx) => {
                    if (getElementsByLocalName(fNode, "b").length > 0) boldFonts.add(idx);
                });
            }
            const cellXfsEl = getElementsByLocalName(stDoc, "cellXfs")[0];
            if (cellXfsEl) {
                const xfNodes = getElementsByLocalName(cellXfsEl, "xf");
                xfNodes.forEach((xf, idx) => {
                    const fId = parseInt(xf.getAttribute("fontId") || "-1", 10);
                    const nId = parseInt(xf.getAttribute("numFmtId") || "-1", 10);
                    if (boldFonts.has(fId)) boldXf.add(idx);
                    if (isBuiltInDateNumFmt(nId) || customDateFmts.has(nId)) dateXf.add(idx);
                });
            }
        }

        // 3. Workbook + relationships -> ordered sheet list
        const wbEntry = zip.file("xl/workbook.xml");
        if (!wbEntry) throw new Error("Invalid .xlsx file: missing xl/workbook.xml");
        const wbDoc = parseXml(await wbEntry.async("string"));

        const relMap = new Map();
        const relsEntry = zip.file("xl/_rels/workbook.xml.rels");
        if (relsEntry) {
            const relsDoc = parseXml(await relsEntry.async("string"));
            for (const rel of getElementsByLocalName(relsDoc, "Relationship")) {
                const id = rel.getAttribute("Id");
                const target = rel.getAttribute("Target");
                if (id && target) relMap.set(id, normalizeZipPath(target));
            }
        }

        const sheets = [];
        const sheetNodes = getElementsByLocalName(wbDoc, "sheet");
        for (let sIdx = 0; sIdx < sheetNodes.length; sIdx++) {
            const sNode = sheetNodes[sIdx];
            const sheetName = sNode.getAttribute("name") || `Sheet ${sIdx + 1}`;
            const rId = sNode.getAttribute("r:id") || sNode.getAttribute("id");
            const sheetPath = (rId && relMap.get(rId)) || `xl/worksheets/sheet${sIdx + 1}.xml`;
            const sheetEntry = zip.file(sheetPath);
            if (!sheetEntry) continue;

            const sheetDoc = parseXml(await sheetEntry.async("string"));

            // Merges
            const mergeMap = new Map();
            const skipSet = new Set();
            for (const mc of getElementsByLocalName(sheetDoc, "mergeCell")) {
                const ref = mc.getAttribute("ref") || "";
                const parts = ref.split(":");
                if (parts.length !== 2) continue;
                const start = parseCellRef(parts[0]);
                const end = parseCellRef(parts[1]);
                if (!start || !end) continue;
                const rowSpan = end.row - start.row + 1;
                const colSpan = end.col - start.col + 1;
                mergeMap.set(`${start.row}:${start.col}`, { rowSpan, colSpan });
                for (let r = start.row; r <= end.row; r++) {
                    for (let c = start.col; c <= end.col; c++) {
                        if (r !== start.row || c !== start.col) skipSet.add(`${r}:${c}`);
                    }
                }
            }

            // Cells
            const rowsMap = new Map();
            let maxRow = -1;
            let maxCol = -1;

            for (const rowEl of getElementsByLocalName(sheetDoc, "row")) {
                const rowAttr = parseInt(rowEl.getAttribute("r") || "", 10);
                let rowIdx = Number.isFinite(rowAttr) ? rowAttr - 1 : (maxRow + 1);
                let fallbackCol = 0;

                for (const cEl of getElementsByLocalName(rowEl, "c")) {
                    const ref = cEl.getAttribute("r");
                    const pos = ref ? parseCellRef(ref) : { row: rowIdx, col: fallbackCol };
                    const r = pos.row;
                    const c = pos.col;
                    fallbackCol = c + 1;

                    const t = cEl.getAttribute("t") || "";
                    const sAttr = parseInt(cEl.getAttribute("s") || "-1", 10);
                    let value = "";

                    if (t === "inlineStr") {
                        const tNodes = getElementsByLocalName(cEl, "t");
                        for (const tn of tNodes) value += tn.textContent || "";
                    } else {
                        const vNode = getElementsByLocalName(cEl, "v")[0];
                        const rawV = vNode ? (vNode.textContent || "") : "";
                        if (t === "s") {
                            const ssIdx = parseInt(rawV, 10);
                            value = (Number.isFinite(ssIdx) && sharedStrings[ssIdx] != null) ? sharedStrings[ssIdx] : "";
                        } else if (t === "b") {
                            value = rawV === "1" ? "TRUE" : "FALSE";
                        } else if (t === "str" || t === "e") {
                            value = rawV;
                        } else if (rawV !== "") {
                            const num = Number(rawV);
                            if (Number.isFinite(num) && dateXf.has(sAttr) && num > 59 && num < 100000) {
                                value = formatExcelSerialDate(num);
                            } else {
                                value = rawV;
                            }
                        }
                    }

                    const isBold = boldXf.has(sAttr);
                    if (value !== "" || mergeMap.has(`${r}:${c}`)) {
                        if (!rowsMap.has(r)) rowsMap.set(r, new Map());
                        rowsMap.get(r).set(c, { value, bold: isBold });
                        if (r > maxRow) maxRow = r;
                        if (c > maxCol) maxCol = c;
                    }
                }
            }

            if (maxRow < 0 || maxCol < 0) continue;

            // Cap extreme empty trailing columns/rows defensively
            const colCount = Math.min(maxCol + 1, 60);
            const rowCount = Math.min(maxRow + 1, 2000);
            const rows = [];
            for (let r = 0; r < rowCount; r++) {
                const rMap = rowsMap.get(r);
                const rowCells = [];
                for (let c = 0; c < colCount; c++) {
                    if (skipSet.has(`${r}:${c}`)) {
                        rowCells.push({ skip: true });
                        continue;
                    }
                    const cell = rMap ? rMap.get(c) : null;
                    const merge = mergeMap.get(`${r}:${c}`) || null;
                    rowCells.push({
                        value: cell ? cell.value : "",
                        bold: cell ? cell.bold : false,
                        rowSpan: merge ? merge.rowSpan : 1,
                        colSpan: merge ? merge.colSpan : 1
                    });
                }
                rows.push(rowCells);
            }
            sheets.push({ name: sheetName, colCount, rows });
        }

        return sheets;
    }

    function embedInvisibleSectionText(section, pdfPage, pageWpt, pageHpt, font) {
        if (!section || !pdfPage || !font) return;
        const sRect = section.getBoundingClientRect();
        if (!sRect || sRect.width <= 0 || sRect.height <= 0) return;

        const scaleX = pageWpt / sRect.width;
        const scaleY = pageHpt / sRect.height;
        const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT, null);
        const range = document.createRange();
        let node;
        while ((node = walker.nextNode())) {
            const raw = node.nodeValue;
            if (!raw || !raw.trim()) continue;
            const parent = node.parentElement;
            if (!parent) continue;
            const cs = window.getComputedStyle(parent);
            if (cs.display === "none" || cs.visibility === "hidden") continue;

            const fontSizePx = parseFloat(cs.fontSize) || 11;
            const fontSizePt = Math.max(4, Math.min(48, fontSizePx * scaleY));
            const re = /\S+/g;
            let m;
            while ((m = re.exec(raw)) !== null) {
                const word = sanitizeWinAnsi(m[0]).trim();
                if (!word) continue;
                try {
                    range.setStart(node, m.index);
                    range.setEnd(node, m.index + m[0].length);
                    const rect = range.getBoundingClientRect();
                    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
                    const x = (rect.left - sRect.left) * scaleX;
                    const y = pageHpt - ((rect.bottom - sRect.top) * scaleY) + (fontSizePt * 0.15);
                    if (x < -10 || x > pageWpt + 10 || y < -10 || y > pageHpt + 10) continue;
                    pdfPage.drawText(word, { x, y, size: fontSizePt, font, opacity: 0 });
                } catch (_) { /* skip unencodable glyph */ }
            }
        }
    }

    function buildTableElement(sheet, rowSlice, includeHeader) {
        const table = document.createElement("table");
        table.style.cssText = "border-collapse:collapse; width:100%; font-family:Arial,sans-serif; font-size:11px; color:#111; background:#fff;";
        const tbody = document.createElement("tbody");

        const renderRow = (rowCells, isHeaderRow, rowIdx) => {
            const tr = document.createElement("tr");
            if (isHeaderRow) {
                tr.style.background = "#e2e8f0";
                tr.style.fontWeight = "700";
            } else if (rowIdx % 2 === 1) {
                tr.style.background = "#f8fafc";
            }
            for (const cell of rowCells) {
                if (cell.skip) continue;
                const td = document.createElement(isHeaderRow ? "th" : "td");
                td.textContent = cell.value != null ? String(cell.value) : "";
                td.style.cssText = "border:1px solid #cbd5e1; padding:4px 6px; text-align:left; vertical-align:top; word-break:break-word;";
                if (cell.bold) td.style.fontWeight = "700";
                if (cell.rowSpan > 1) td.rowSpan = cell.rowSpan;
                if (cell.colSpan > 1) td.colSpan = cell.colSpan;
                tr.appendChild(td);
            }
            tbody.appendChild(tr);
        };

        if (includeHeader && sheet.rows.length > 0) {
            renderRow(sheet.rows[0], true, 0);
        }
        rowSlice.forEach((r, idx) => renderRow(r, !includeHeader && idx === 0, idx));
        table.appendChild(tbody);
        return table;
    }

    async function convertExcelInBrowser(file, onProgress) {
        const lower = String(file.name || "").toLowerCase();
        if (lower.endsWith(".xls") && !lower.endsWith(".xlsx")) {
            throw new Error(
                "Legacy binary .xls files require Microsoft Excel or LibreOffice in the desktop app. " +
                "Please save the file as .xlsx or .csv and try again."
            );
        }
        if (typeof window.html2canvas !== "function") {
            throw new Error("html2canvas is not loaded.");
        }
        if (!window.PDFLib || !window.PDFLib.PDFDocument) {
            throw new Error("pdf-lib is not loaded.");
        }

        let sheets = [];
        if (lower.endsWith(".csv")) {
            const text = await file.text();
            const rawRows = parseCsvText(text);
            if (rawRows.length) {
                const colCount = Math.max(...rawRows.map((r) => r.length));
                const rows = rawRows.map((r) => {
                    const out = [];
                    for (let c = 0; c < colCount; c++) {
                        out.push({ value: r[c] != null ? r[c] : "", bold: false, rowSpan: 1, colSpan: 1 });
                    }
                    return out;
                });
                sheets = [{ name: file.name.replace(/\.csv$/i, ""), colCount, rows }];
            }
        } else {
            const ab = await file.arrayBuffer();
            sheets = await parseXlsxWorkbook(ab);
        }

        if (!sheets.length) {
            throw new Error(`No non-empty worksheets found in "${file.name}".`);
        }

        const host = document.createElement("div");
        host.style.cssText = "position:fixed; left:-20000px; top:0; z-index:-1; pointer-events:none; background:#fff;";
        document.body.appendChild(host);

        try {
            const pdfDoc = await window.PDFLib.PDFDocument.create();
            let hiddenFont = null;
            try {
                hiddenFont = await pdfDoc.embedFont(window.PDFLib.StandardFonts.Helvetica);
            } catch (_) { hiddenFont = null; }

            let totalPagesBuilt = 0;
            for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
                const sheet = sheets[sIdx];
                const isLandscape = sheet.colCount > 6;
                const pageW = isLandscape ? 1056 : 816;
                const pageH = isLandscape ? 816 : 1056;
                const pad = 28;
                const contentW = pageW - pad * 2;
                const maxBodyH = pageH - pad * 2 - 34;

                // Paginate rows dynamically by measuring actual rendered table height
                const pagesOfRows = [];
                let cursor = 0;
                const totalRows = sheet.rows.length;
                const approxPerPage = isLandscape ? 24 : 34;

                while (cursor < totalRows) {
                    const isFirst = cursor === 0;
                    const take = Math.min(approxPerPage, totalRows - cursor);
                    let end = cursor + take;

                    // Binary/shrink adjust if rendered height overflows page
                    const probe = document.createElement("div");
                    probe.style.cssText = `width:${contentW}px; background:#fff;`;
                    host.innerHTML = "";
                    host.appendChild(probe);

                    let slice = sheet.rows.slice(cursor, end);
                    let tbl = buildTableElement(sheet, slice, !isFirst);
                    probe.appendChild(tbl);

                    // Shrink-to-fit width if wider than contentW
                    const naturalW = tbl.scrollWidth || contentW;
                    const fitScale = naturalW > contentW ? (contentW / naturalW) : 1;
                    if (fitScale < 1) {
                        tbl.style.width = naturalW + "px";
                        tbl.style.transformOrigin = "top left";
                        tbl.style.transform = `scale(${fitScale})`;
                    }

                    while (slice.length > 1 && (tbl.offsetHeight * fitScale) > maxBodyH) {
                        slice.pop();
                        end--;
                        probe.innerHTML = "";
                        tbl = buildTableElement(sheet, slice, !isFirst);
                        probe.appendChild(tbl);
                        if (fitScale < 1) {
                            tbl.style.width = naturalW + "px";
                            tbl.style.transformOrigin = "top left";
                            tbl.style.transform = `scale(${fitScale})`;
                        }
                    }

                    pagesOfRows.push({ slice, isFirst, fitScale, naturalW });
                    cursor = end;
                }

                for (let pIdx = 0; pIdx < pagesOfRows.length; pIdx++) {
                    totalPagesBuilt++;
                    if (onProgress) {
                        onProgress(`Converting ${file.name} (${sheet.name}, page ${pIdx + 1}/${pagesOfRows.length})…`);
                    }

                    const { slice, isFirst, fitScale, naturalW } = pagesOfRows[pIdx];
                    const pageSec = document.createElement("section");
                    pageSec.style.cssText = `width:${pageW}px; height:${pageH}px; padding:${pad}px; box-sizing:border-box; background:#ffffff; overflow:hidden; font-family:Arial,sans-serif;`;

                    const titleBar = document.createElement("div");
                    titleBar.style.cssText = "font-size:13px; font-weight:700; color:#1e293b; margin-bottom:10px; border-bottom:1px solid #cbd5e1; padding-bottom:4px; display:flex; justify-content:space-between;";
                    const titleLeft = document.createElement("span");
                    titleLeft.textContent = sheet.name || file.name;
                    const titleRight = document.createElement("span");
                    titleRight.style.color = "#64748b";
                    titleRight.style.fontWeight = "400";
                    titleRight.textContent = pagesOfRows.length > 1 ? `Page ${pIdx + 1} of ${pagesOfRows.length}` : "";
                    titleBar.append(titleLeft, titleRight);
                    pageSec.appendChild(titleBar);

                    const tbl = buildTableElement(sheet, slice, !isFirst);
                    if (fitScale < 1) {
                        tbl.style.width = naturalW + "px";
                        tbl.style.transformOrigin = "top left";
                        tbl.style.transform = `scale(${fitScale})`;
                    }
                    pageSec.appendChild(tbl);

                    host.innerHTML = "";
                    host.appendChild(pageSec);

                    const canvas = await window.html2canvas(pageSec, {
                        scale: 2,
                        backgroundColor: "#ffffff",
                        useCORS: true,
                        logging: false,
                        width: pageW,
                        height: pageH,
                        windowWidth: pageW,
                        windowHeight: pageH
                    });

                    const jpgBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.90));
                    if (!jpgBlob) throw new Error(`Failed to rasterize ${sheet.name} page ${pIdx + 1}.`);
                    const imgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
                    const pdfImage = await pdfDoc.embedJpg(imgBytes);

                    const pageWpt = pageW * 0.75;
                    const pageHpt = pageH * 0.75;
                    const pdfPage = pdfDoc.addPage([pageWpt, pageHpt]);
                    pdfPage.drawImage(pdfImage, { x: 0, y: 0, width: pageWpt, height: pageHpt });

                    if (hiddenFont) {
                        embedInvisibleSectionText(pageSec, pdfPage, pageWpt, pageHpt, hiddenFont);
                    }
                }
            }

            if (totalPagesBuilt === 0) {
                throw new Error(`No pages generated from "${file.name}".`);
            }
            const pdfBytes = await pdfDoc.save();
            return { bytes: pdfBytes, engine: "xlsx-browser" };
        } finally {
            host.remove();
        }
    }

    window.convertExcelToPdfFile = async function (file, opts = {}) {
        if (!window.isExcelFile(file)) return file;
        const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
        const pdfName = toPdfFilename(file.name);

        let converted = null;

        // 1. Try native host conversion (Microsoft Excel COM / LibreOffice) in WebView2 desktop shell
        if (window.__GA_SHELL__ === "webview2" && typeof window.convertExcelViaHost === "function") {
            if (onProgress) onProgress(`Converting ${file.name} via Excel…`);
            try {
                converted = await window.convertExcelViaHost(file);
            } catch (err) {
                console.warn("[excel-import] host conversion error, falling back to browser:", err);
                converted = null;
            }
        }

        // 2. Offline in-browser fallback
        if (!converted || !converted.bytes) {
            converted = await convertExcelInBrowser(file, onProgress);
        }

        const pdfFile = new File([converted.bytes], pdfName, { type: "application/pdf" });
        try {
            pdfFile._convertedFromExcel = true;
            pdfFile._originalExcelName = file.name;
            pdfFile._conversionEngine = converted.engine || "unknown";
        } catch (_) { /* ignore */ }

        console.log(`[excel-import] converted "${file.name}" -> "${pdfName}" via ${converted.engine}`);
        return pdfFile;
    };

    window.__gaExcelHelpers = {
        parseCsvText,
        colLettersToIndex,
        parseCellRef,
        formatExcelSerialDate
    };
})();
