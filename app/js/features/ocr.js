// ==========================================
// ocr.js: TESSERACT TEXT EXTRACTION
// ==========================================

/** Decode base64 → Uint8Array (for file:// embeds). */
window.b64ToUint8Array = function(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
};

/** Decode base64 → UTF-8 text (worker / core JS sources). */
window.b64ToUtf8 = function(b64) {
    return new TextDecoder("utf-8").decode(window.b64ToUint8Array(b64));
};

/**
 * On file:// Firefox (and some others) refuse:
 *   new Worker("file:///…/tes.worker.min.js")
 * and also refuse blob workers that importScripts("file:///…").
 *
 * Fix: load worker + core *source* via <script> embeds (allowed), then
 * run a single blob: worker that already contains the core. That avoids:
 *  - Worker(file://…) security error
 *  - importScripts(file://…) from a blob worker
 *  - corePath not ending in "js" (Tesseract only treats paths ending in "js"
 *    as full script URLs; blob:uuid does not, so it would append /tesseract-core-…)
 *
 * Core already has WASM inlined as base64 → no separate .wasm fetch.
 */
window.resolveOcrWorkerOptions = async function() {
    const defaults = {
        workerPath: "./lib/tesseract/tes.worker.min.js",
        corePath: "./lib/tesseract/tesseract-core-simd-lstm.wasm.js",
        langPath: "./lib/tesseract/",
        workerBlobURL: true
    };

    if (window.location.protocol !== "file:") return defaults;

    const load = window.loadScriptOnce;
    if (typeof load !== "function") {
        throw new Error("loadScriptOnce missing — io.js must load before ocr.js");
    }

    await load("./lib/tesseract/tes.worker.embed.js");
    await load("./lib/tesseract/tesseract-core.embed.js");
    // traineddata embed also needed; resolveOcrLangArg may load it too (loadScriptOnce dedupes)
    await load("./lib/tesseract/eng.traineddata.embed.js");

    if (!window.__TESS_WORKER_B64 || !window.__TESS_CORE_B64) {
        throw new Error(
            "OCR file:// embeds missing (tes.worker.embed.js / tesseract-core.embed.js). " +
            "Serve over http(s) or restore the embed assets."
        );
    }

    // One blob: core first (defines global TesseractCore), then worker.
    // When the worker handles "load", TesseractCore is already present → skips importScripts.
    if (!window._tessCombinedWorkerBlobUrl) {
        const coreSrc = window.b64ToUtf8(window.__TESS_CORE_B64);
        const workerSrc = window.b64ToUtf8(window.__TESS_WORKER_B64);
        const combined =
            coreSrc +
            "\n;\n// --- tesseract worker (file:// offline bootstrap) ---\n" +
            workerSrc;
        window._tessCombinedWorkerBlobUrl = URL.createObjectURL(
            new Blob([combined], { type: "application/javascript" })
        );
    }

    return {
        // Full combined source in blob — do NOT wrap with importScripts(file)
        workerPath: window._tessCombinedWorkerBlobUrl,
        // Unused if core pre-inlined; still must look like a .js path for Tesseract's resolver
        corePath: "./lib/tesseract/tesseract-core-simd-lstm.wasm.js",
        langPath: "./lib/tesseract/",
        workerBlobURL: false
    };
};

/**
 * Seed Tesseract's IndexedDB language cache (idb-keyval defaults:
 * DB "keyval-store", store "keyval", key "./eng.traineddata").
 *
 * Why not postMessage { code, data }?
 *  - Bare object → worker throws "x.map is not a function" (needs string or array)
 *  - Array of { code, data } → loadLanguage works, but postMessage structured-clone
 *    strips methods; initialize does String(l.data) and expects language *name*
 *    (upstream uses l.data instead of l.code) → broken Init string
 *
 * Cache seed + plain "eng" string: loadLanguage hits IDB, no file:// fetch.
 */
window.seedTessLangCache = function(code, bytes) {
    const key = "./" + code + ".traineddata";
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

    return new Promise((resolve, reject) => {
        if (!window.indexedDB) {
            reject(new Error("IndexedDB unavailable (needed for file:// OCR language cache)"));
            return;
        }

        const openAndPut = (db) => {
            try {
                const tx = db.transaction("keyval", "readwrite");
                tx.objectStore("keyval").put(data, key);
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = () => { db.close(); reject(tx.error || new Error("IDB put failed")); };
            } catch (e) {
                try { db.close(); } catch (_) { /* ok */ }
                reject(e);
            }
        };

        const req = indexedDB.open("keyval-store", 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("keyval")) {
                db.createObjectStore("keyval");
            }
        };
        req.onerror = () => reject(req.error || new Error("IDB open failed"));
        req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("keyval")) {
                const nextVer = (db.version || 1) + 1;
                db.close();
                const req2 = indexedDB.open("keyval-store", nextVer);
                req2.onupgradeneeded = () => {
                    if (!req2.result.objectStoreNames.contains("keyval")) {
                        req2.result.createObjectStore("keyval");
                    }
                };
                req2.onerror = () => reject(req2.error || new Error("IDB re-open failed"));
                req2.onsuccess = () => openAndPut(req2.result);
                return;
            }
            openAndPut(db);
        };
    });
};

window.resolveOcrLangArg = async function() {
    if (window.location.protocol !== "file:") return "eng";

    if (!window.__ENG_TRAINEDDATA_GZ_B64 && typeof window.loadScriptOnce === "function") {
        try {
            await window.loadScriptOnce("./lib/tesseract/eng.traineddata.embed.js");
        } catch (err) {
            console.warn("OCR language embed missing; OCR may fail on file://", err);
            return "eng";
        }
    }

    if (typeof window.__ENG_TRAINEDDATA_GZ_B64 === "string" && window.__ENG_TRAINEDDATA_GZ_B64.length > 0) {
        try {
            const bytes = window.b64ToUint8Array(window.__ENG_TRAINEDDATA_GZ_B64);
            await window.seedTessLangCache("eng", bytes);
            console.log("OCR: seeded eng.traineddata into IndexedDB for file:// mode");
        } catch (err) {
            console.error("OCR: failed to seed language cache", err);
            throw new Error(
                "Could not cache OCR language data for file:// (" + (err && err.message ? err.message : err) + "). " +
                "IndexedDB is required for offline OCR, or open the app over http(s)."
            );
        }
    }
    // Plain string — worker loadLanguage reads IDB cache, initialize gets "eng"
    return "eng";
};

/** Restore OCR button dual labels (full / short for responsive header). */
window.resetOcrButtonLabel = function(btn) {
    if (!btn) return;
    btn.innerHTML = '<span class="label-full">Scan OCR</span><span class="label-short" aria-hidden="true">OCR</span>';
};

/**
 * Build a transparent text-layer span from OCR (or restored project) geometry.
 * Positions are CSS px in the 1× pageContainer / textLayer space.
 * Tagged with data-ga-ocr so export can embed them without duplicating native PDF text.
 */
window.buildOcrTextSpan = function(spec) {
    if (!spec) return null;
    const textStr = spec.text != null ? String(spec.text) : "";
    if (!textStr.trim()) return null;
    const x0 = Number(spec.x);
    const y0 = Number(spec.y);
    if (!Number.isFinite(x0) || !Number.isFinite(y0)) return null;
    const width = Number(spec.w);
    const height = Number(spec.h);
    const finalFontSize = Math.max(8, Math.round(Number(spec.fontSize) || height || 8));
    const span = document.createElement("span");
    span.textContent = textStr;
    span.dataset.gaOcr = "1";
    span.style.position = "absolute";
    span.style.left = x0 + "px";
    span.style.top = y0 + "px";
    span.style.width = (Number.isFinite(width) && width > 0 ? width : 10) + "px";
    span.style.height = finalFontSize + "px";
    span.style.fontSize = finalFontSize + "px";
    span.style.lineHeight = "1";
    span.style.fontFamily = "sans-serif";
    span.style.textAlign = "justify";
    span.style.textAlignLast = "justify";
    span.style.display = "inline-block";
    span.style.whiteSpace = "nowrap";
    span.style.overflow = "hidden";
    span.style.color = "transparent";
    return span;
};

/** Collect OCR-tagged spans from a page (1× CSS geometry). */
window.collectOcrSpansFromContainer = function(container) {
    if (!container) return [];
    const layer = container.querySelector(".textLayer");
    if (!layer) return [];
    const out = [];
    layer.querySelectorAll("span[data-ga-ocr]").forEach((span) => {
        const text = (span.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) return;
        const x = parseFloat(span.style.left);
        const y = parseFloat(span.style.top);
        const w = parseFloat(span.style.width);
        const h = parseFloat(span.style.height) || parseFloat(span.style.fontSize);
        const fontSize = parseFloat(span.style.fontSize) || h;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        out.push({
            text,
            x,
            y,
            w: Number.isFinite(w) && w > 0 ? w : 10,
            h: Number.isFinite(h) && h > 0 ? h : 10,
            fontSize: Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 10
        });
    });
    return out;
};

/**
 * Re-inject stored OCR spans into a page's text layer.
 * @param {{ skipIfTextPresent?: boolean }} [opts]
 *   skipIfTextPresent — flattened exports already have PDF text; don't duplicate.
 */
window.restoreOcrSpansToContainer = function(container, spans, opts) {
    if (!container || !Array.isArray(spans) || !spans.length) return 0;
    const textLayer = container.querySelector(".textLayer");
    if (!textLayer) return 0;
    const options = opts && typeof opts === "object" ? opts : {};
    if (options.skipIfTextPresent) {
        const existing = (textLayer.innerText || "").replace(/\s/g, "").length;
        if (existing >= 20) return 0;
    }
    textLayer.innerHTML = "";
    let count = 0;
    spans.forEach((spec) => {
        const span = window.buildOcrTextSpan(spec);
        if (span) {
            textLayer.appendChild(span);
            count++;
        }
    });
    if (typeof window.sortTextLayerDOM === "function") window.sortTextLayerDOM(textLayer);
    textLayer.dataset.ocrApplied = "1";
    const wrapper = container.closest(".pageWrapper");
    if (wrapper) wrapper.dataset.ocrApplied = "1";
    return count;
};

/** Helvetica / WinAnsi cannot encode every OCR glyph — map or drop extras. */
window.sanitizeOcrTextForPdfFont = function(text, font) {
    let s = String(text || "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const replacements = {
        "\u2018": "'", "\u2019": "'", "\u201A": "'", "\u201B": "'",
        "\u201C": '"', "\u201D": '"', "\u201E": '"',
        "\u2013": "-", "\u2014": "-", "\u2212": "-",
        "\u2022": "*", "\u2023": "*", "\u00B7": "*",
        "\u2026": "...", "\u00A0": " ", "\u200B": "", "\uFEFF": "",
        "\u00AE": "(R)", "\u00A9": "(C)", "\u2122": "(TM)"
    };
    s = s.replace(/[\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u2013\u2014\u2212\u2022\u2023\u00B7\u2026\u00A0\u200B\uFEFF\u00AE\u00A9\u2122]/g,
        (ch) => replacements[ch] || "");
    if (!font || typeof font.encodeText !== "function") return s;
    try {
        font.encodeText(s);
        return s;
    } catch (_) { /* per-character fallback */ }
    let out = "";
    for (const ch of s) {
        try {
            font.encodeText(ch);
            out += ch;
        } catch (_) {
            out += "?";
        }
    }
    return out;
};

/**
 * Write OCR spans onto a pdf-lib page as invisible searchable text (Tr 3).
 * Geometry is mapped from PDF.js visual CSS into MediaBox space (handles /Rotate).
 * Native PDF text is left alone — only data-ga-ocr spans are added.
 * @returns {number} spans written
 */
window.embedOcrSpansOnPdfPage = function(page, container, wrapper, font) {
    const spans = window.collectOcrSpansFromContainer(container);
    if (!spans.length || !page || !font) return 0;

    const PDFLibNS = window.PDFLib || (typeof PDFLib !== "undefined" ? PDFLib : null);
    let pdfW = 612;
    let pdfH = 792;
    try {
        const sz = page.getSize();
        pdfW = sz.width;
        pdfH = sz.height;
    } catch (_) { /* keep defaults */ }

    const visualW = parseFloat(wrapper && wrapper.dataset.baseWidth) || pdfW;
    const visualH = parseFloat(wrapper && wrapper.dataset.baseHeight) || pdfH;
    let rotation = 0;
    try {
        rotation = page.getRotation ? page.getRotation().angle : 0;
    } catch (_) { rotation = 0; }
    if (!rotation && wrapper && wrapper.dataset.pageRotate) {
        rotation = parseInt(wrapper.dataset.pageRotate, 10) || 0;
    }

    let viewBox = null;
    if (wrapper && wrapper.dataset && wrapper.dataset.viewBox) {
        const parts = String(wrapper.dataset.viewBox).split(",").map(parseFloat);
        if (parts.length >= 4 && parts.every((n) => Number.isFinite(n))) viewBox = parts;
    }

    const mapPt = (xCss, yCss) => {
        if (typeof window.visualCssPointToPdfMedia === "function") {
            return window.visualCssPointToPdfMedia(
                xCss, yCss, visualW, visualH, pdfW, pdfH, rotation, viewBox
            );
        }
        return { x: xCss, y: pdfH - yCss };
    };

    // Register font on this page so Tf uses the resource key (F1…), not the font's display name.
    let fontKey = null;
    try {
        if (typeof page.setFont === "function") page.setFont(font);
        fontKey = page.fontKey || null;
    } catch (_) { fontKey = null; }

    const beginText = PDFLibNS && PDFLibNS.beginText;
    const endText = PDFLibNS && PDFLibNS.endText;
    const setFontAndSize = PDFLibNS && PDFLibNS.setFontAndSize;
    const setTextMatrix = PDFLibNS && PDFLibNS.setTextMatrix;
    const showText = PDFLibNS && PDFLibNS.showText;
    let setTr = PDFLibNS && PDFLibNS.setTextRenderingMode;
    if (typeof setTr !== "function" && PDFLibNS && PDFLibNS.PDFOperator && PDFLibNS.PDFNumber) {
        setTr = (mode) => PDFLibNS.PDFOperator.of("Tr", [PDFLibNS.PDFNumber.of(mode)]);
    }
    const canOps = typeof page.pushOperators === "function"
        && typeof beginText === "function"
        && typeof setFontAndSize === "function"
        && typeof setTextMatrix === "function"
        && typeof showText === "function"
        && typeof font.encodeText === "function"
        && !!fontKey;

    let written = 0;
    for (let i = 0; i < spans.length; i++) {
        const spec = spans[i];
        const text = window.sanitizeOcrTextForPdfFont(spec.text, font);
        if (!text) continue;
        const x = spec.x;
        const y = spec.y;
        const w = Math.max(1, spec.w);
        const size = Math.max(4, Math.min(96, spec.fontSize || spec.h || 10));
        const yBase = y + size * 0.8;
        const start = mapPt(x, yBase);
        const end = mapPt(x + w, yBase);
        const top = mapPt(x, y);
        if (!start || !Number.isFinite(start.x) || !Number.isFinite(start.y)) continue;

        const dx = (end && end.x) - start.x;
        const dy = (end && end.y) - start.y;
        const len = Math.hypot(dx, dy);
        const ux = len > 0.01 ? dx / len : 1;
        const uy = len > 0.01 ? dy / len : 0;
        const upx = (top && top.x) - start.x;
        const upy = (top && top.y) - start.y;
        const upLen = Math.hypot(upx, upy);
        let vx = upLen > 0.01 ? upx / upLen : -uy;
        let vy = upLen > 0.01 ? upy / upLen : ux;

        let nativeW = 0;
        try { nativeW = font.widthOfTextAtSize(text, size); } catch (_) { nativeW = 0; }
        const hs = (nativeW > 0.5 && len > 0.5) ? (len / nativeW) : 1;
        const horiz = Math.max(0.2, Math.min(hs, 8));

        try {
            if (canOps) {
                const ops = [beginText()];
                if (typeof setTr === "function") ops.push(setTr(3));
                ops.push(setFontAndSize(fontKey, size));
                ops.push(setTextMatrix(horiz * ux, horiz * uy, vx, vy, start.x, start.y));
                ops.push(showText(font.encodeText(text)));
                ops.push(endText());
                page.pushOperators(...ops);
            } else {
                const drawOpts = { x: start.x, y: start.y, size, font, opacity: 0 };
                if (PDFLibNS && typeof PDFLibNS.degrees === "function") {
                    const angleDeg = Math.atan2(uy, ux) * (180 / Math.PI);
                    if (Math.abs(angleDeg) > 0.5) drawOpts.rotate = PDFLibNS.degrees(angleDeg);
                }
                page.drawText(text, drawOpts);
            }
            written++;
        } catch (err) {
            try {
                page.drawText(text, { x: start.x, y: start.y, size, font, opacity: 0 });
                written++;
            } catch (err2) {
                console.warn("[embedOcr] span failed", err2 && err2.message);
            }
        }
    }
    return written;
};

document.getElementById("ocrBtn").addEventListener("click", async (e) => {
    // Active tab only — never scan every open document
    const viewer = (typeof window.getActiveViewer === "function" && window.getActiveViewer())
        || (window.APP && APP.DOM && APP.DOM.viewer)
        || document.querySelector("#workspaceRoot .doc-viewer.is-active-doc")
        || document.getElementById("viewer")
        || document;
    const pages = viewer.querySelectorAll
        ? viewer.querySelectorAll(".pageContainer")
        : document.querySelectorAll(".pageContainer");
    if (pages.length === 0) return window.customAlert("Please open a PDF first!");

    const forceScan = e.shiftKey; 
    const btn = document.getElementById("ocrBtn"); 
    btn.textContent = "Initializing…"; 
    btn.style.background = "#fd7e14"; 
    btn.disabled = true;

    try {
        // ✨ THE TRACKER: Create a variable the logger can see!
        let currentPageNum = 1;
        let ocrPages = 0; 

        if (window.location.protocol === "file:") {
            btn.textContent = "Loading…";
        }

        const [langArg, pathOpts] = await Promise.all([
            window.resolveOcrLangArg(),
            window.resolveOcrWorkerOptions()
        ]);

        // Initialize the local worker exactly ONCE before the loop
        const worker = await Tesseract.createWorker(langArg, 1, {
            ...pathOpts,
            logger: m => {
                // Keep status short so the header stays compact on narrow screens
                if (m.status === 'recognizing text') btn.textContent = `P${currentPageNum} ${Math.round(m.progress * 100)}%`;
                else if (m.status === 'loading tesseract core' || m.status === 'initializing api' || m.status === 'loading language traineddata') btn.textContent = "Loading…";
            }
        });

        for (let i = 0; i < pages.length; i++) {
            const container = pages[i]; const canvas = container.querySelector(".pageCanvas"); const textLayer = container.querySelector(".textLayer");
            if (!canvas || !textLayer) continue;

            if (!forceScan && textLayer.innerText.replace(/\s/g, '').length > 50) { 
                console.log(`Page ${i + 1} already has readable text. Skipping.`); 
                continue; 
            }
            textLayer.innerHTML = "";

            // ✨ THE UPDATE: Tell the logger which page we are on right before it scans!
            currentPageNum = i + 1; 
            btn.textContent = `Page ${currentPageNum}…`;

            // Feed the canvas directly to our pre-warmed local worker
            const result = await worker.recognize(canvas);

            result.data.lines.forEach(line => {
                if (!line.text.trim()) return;
                let currentChunkWords = [];

                const createSpanFromChunk = (words) => {
                    if (words.length === 0) return;
                    const renderScale = 2;
                    const x0 = Math.min(...words.map(w => w.bbox.x0)) / renderScale; 
                    const y0 = Math.min(...words.map(w => w.bbox.y0)) / renderScale;
                    const x1 = Math.max(...words.map(w => w.bbox.x1)) / renderScale; 
                    const y1 = Math.max(...words.map(w => w.bbox.y1)) / renderScale;

                    const width = x1 - x0; 
                    const height = y1 - y0;
                    const textStr = words.map(w => w.text).join(' ');
                    const charCount = textStr.length;

                    // ✨ GARBAGE FILTER 1: Extreme Box Proportions
                    if (height > 50 && charCount < 15) return; 
                    if (charCount > 0 && (width / charCount) > 40) return; 

                    // ✨ GARBAGE FILTER 2: The Relaxed "Phantom Banner" Detector
                    // Tables have massive horizontal gaps. We only nuke if it's EXTREME 
                    // (e.g., > 400px wide, and less than 15% of it is actual text)
                    const actualWordsWidth = words.reduce((sum, w) => sum + (w.bbox.x1 - w.bbox.x0), 0) / renderScale;
                    
                    if (width > 400 && (actualWordsWidth / width) < 0.15) {
                        console.log("Garbage Filter caught an extreme phantom banner:", textStr);
                        return;
                    }

                    let calculatedFontSize = height; 
                    if (charCount > 3) {
                        const avgCharWidth = width / charCount;
                        const widthBasedFontSize = avgCharWidth / 0.55; 
                        calculatedFontSize = (height * 0.2) + (widthBasedFontSize * 0.8);
                    }

                    // ✨ THE FONT-SIZE CLAMP: Prevents invisible shields!
                    // Never let the font size be insanely larger than the physical bounding box height
                    calculatedFontSize = Math.min(calculatedFontSize, height * 1.2);

                    const finalFontSize = Math.max(8, Math.round(calculatedFontSize));

                    const span = window.buildOcrTextSpan({
                        text: textStr,
                        x: x0,
                        y: y0 + ((height - finalFontSize) / 2),
                        w: width + 2,
                        h: finalFontSize,
                        fontSize: finalFontSize
                    });
                    if (span) textLayer.appendChild(span);
                };

                line.words.forEach((word, index) => {
                    currentChunkWords.push(word); const t = word.text;
                    const endsWithSeparator = /[-—–:|]$/.test(t); const isStandaloneSeparator = /^[-—–:|]$/.test(t);
                    const isListMarker = index === 0 && /^(\d+\.|[a-zA-Z]\.|\([a-zA-Z0-9]\)|•|\*)$/.test(t);
                    if (endsWithSeparator || isStandaloneSeparator || isListMarker) { createSpanFromChunk(currentChunkWords); currentChunkWords = []; }
                });
                if (currentChunkWords.length > 0) createSpanFromChunk(currentChunkWords);
            });
            window.sortTextLayerDOM(textLayer);
            textLayer.dataset.ocrApplied = "1";
            const pageWrap = container.closest(".pageWrapper");
            if (pageWrap) pageWrap.dataset.ocrApplied = "1";
            ocrPages++;
            console.log(`Page ${i + 1} OCR Complete.`);
        }
        
        // ✨ THE UPGRADE: Terminate the worker to release the RAM now that we are done!
        await worker.terminate();

        if (typeof window.logProjectAudit === "function" && ocrPages > 0) {
            window.logProjectAudit("OCR_SCAN", { pages: ocrPages });
        }

        btn.textContent = "Done!";
        btn.style.background = "#28a745";
        setTimeout(() => {
            window.resetOcrButtonLabel(btn);
            btn.style.background = "#6f42c1";
            btn.disabled = false;
        }, 3000);
    } catch (err) {
        console.error("OCR Failed:", err);
        const msg = (err && (err.message || String(err))) || "unknown error";
        const hint = window.location.protocol === "file:"
            ? " Offline OCR needs the embed files under lib/ (*.embed.js). If this persists, open via a local http server."
            : "";
        window.customAlert("OCR Engine encountered an error: " + msg + hint);
        window.resetOcrButtonLabel(btn);
        btn.style.background = "#6f42c1";
        btn.disabled = false;
    }
});
