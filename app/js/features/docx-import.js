// ==========================================
// docx-import.js: HYBRID DOCX -> PDF CONVERTER
// 1) WebView2 desktop shell: native Microsoft Word COM (or LibreOffice)
// 2) Offline browser / fallback: docx-preview + html2canvas + pdf-lib
// ==========================================

(function () {
    const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    window.isDocxFile = function (file) {
        if (!file) return false;
        const lower = String(file.name || "").toLowerCase();
        return lower.endsWith(".docx") || file.type === DOCX_MIME;
    };

    window.isSupportedImportFile = function (file) {
        if (!file) return false;
        const lower = String(file.name || "").toLowerCase();
        return file.type === "application/pdf"
            || lower.endsWith(".pdf")
            || lower.endsWith(".gapdf")
            || window.isDocxFile(file)
            || (typeof window.isExcelFile === "function" && window.isExcelFile(file));
    };

    function toPdfFilename(name) {
        const raw = String(name || "document.docx");
        if (/\.docx$/i.test(raw)) return raw.replace(/\.docx$/i, ".pdf");
        return raw + ".pdf";
    }

    function sanitizeWinAnsi(text) {
        // pdf-lib StandardFonts (WinAnsi) throws on unsupported Unicode chars
        return String(text || "")
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/[\u201C\u201D]/g, '"')
            .replace(/[\u2013\u2014]/g, "-")
            .replace(/\u2026/g, "...")
            .replace(/\u00A0/g, " ")
            .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ");
    }

    async function waitForImages(root) {
        const imgs = Array.from(root.querySelectorAll("img"));
        if (!imgs.length) return;
        await Promise.all(imgs.map((img) => {
            if (img.complete && img.naturalWidth > 0) return Promise.resolve();
            return new Promise((resolve) => {
                const done = () => resolve();
                img.addEventListener("load", done, { once: true });
                img.addEventListener("error", done, { once: true });
                setTimeout(done, 4000);
            });
        }));
    }

    /**
     * Overlay invisible selectable/searchable text onto a pdf-lib page from a rendered DOM section.
     * Best-effort: never fails conversion if a glyph or range throws.
     */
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

            const fontSizePx = parseFloat(cs.fontSize) || 12;
            const fontSizePt = Math.max(4, Math.min(72, fontSizePx * scaleY));

            // Emit word-by-word so line wraps and spacing stay accurate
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
                    // Baseline near bottom of the bounding box
                    const y = pageHpt - ((rect.bottom - sRect.top) * scaleY) + (fontSizePt * 0.15);
                    if (x < -10 || x > pageWpt + 10 || y < -10 || y > pageHpt + 10) continue;

                    pdfPage.drawText(word, {
                        x,
                        y,
                        size: fontSizePt,
                        font,
                        opacity: 0
                    });
                } catch (_) { /* skip unencodable glyph */ }
            }
        }
    }

    /**
     * Pure in-browser offline conversion via docx-preview + html2canvas + pdf-lib.
     */
    async function convertDocxInBrowser(file, onProgress) {
        if (!window.docx || typeof window.docx.renderAsync !== "function") {
            throw new Error("Offline DOCX renderer (docx-preview) is not loaded.");
        }
        if (typeof window.html2canvas !== "function") {
            throw new Error("html2canvas is not loaded.");
        }
        if (!window.PDFLib || !window.PDFLib.PDFDocument) {
            throw new Error("pdf-lib is not loaded.");
        }

        const arrayBuffer = await file.arrayBuffer();

        const host = document.createElement("div");
        host.className = "ga-docx-render-host";
        host.style.position = "fixed";
        host.style.left = "-20000px";
        host.style.top = "0";
        host.style.zIndex = "-1";
        host.style.pointerEvents = "none";
        host.style.background = "#ffffff";

        const styleHost = document.createElement("div");
        const bodyHost = document.createElement("div");
        host.appendChild(styleHost);
        host.appendChild(bodyHost);
        document.body.appendChild(host);

        try {
            if (onProgress) onProgress(`Rendering ${file.name}…`);

            await window.docx.renderAsync(arrayBuffer, bodyHost, styleHost, {
                className: "ga-docx",
                inWrapper: true,
                hideWrapperOnPrint: false,
                ignoreWidth: false,
                ignoreHeight: false,
                ignoreFonts: false,
                breakPages: true,
                ignoreLastRenderedPageBreak: false,
                experimental: false,
                trimXmlDeclaration: true,
                useBase64URL: true,
                renderHeaders: true,
                renderFooters: true,
                renderFootnotes: true,
                renderEndnotes: true
            });

            await waitForImages(bodyHost);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            let sections = Array.from(bodyHost.querySelectorAll("section.ga-docx"));
            if (!sections.length) {
                sections = Array.from(bodyHost.querySelectorAll("section"));
            }
            if (!sections.length) {
                sections = [bodyHost];
            }

            const pdfDoc = await window.PDFLib.PDFDocument.create();
            let hiddenFont = null;
            try {
                hiddenFont = await pdfDoc.embedFont(window.PDFLib.StandardFonts.Helvetica);
            } catch (_) { hiddenFont = null; }

            for (let i = 0; i < sections.length; i++) {
                if (onProgress) {
                    onProgress(`Converting ${file.name} (page ${i + 1} of ${sections.length})…`);
                }
                const sec = sections[i];
                // Clean up docx-preview wrapper shadow/margin so rasterized page is pure edge-to-edge
                sec.style.boxShadow = "none";
                sec.style.margin = "0";
                if (!sec.style.background && !sec.style.backgroundColor) {
                    sec.style.backgroundColor = "#ffffff";
                }

                const wPx = sec.offsetWidth || 816;
                const hPx = sec.offsetHeight || 1056;
                // CSS px (96 dpi) -> PDF points (72 pt/in)
                const pageWpt = Math.max(72, wPx * 0.75);
                const pageHpt = Math.max(72, hPx * 0.75);

                const canvas = await window.html2canvas(sec, {
                    scale: 2,
                    backgroundColor: "#ffffff",
                    useCORS: true,
                    logging: false,
                    width: wPx,
                    height: hPx,
                    windowWidth: wPx,
                    windowHeight: hPx
                });

                const [pngBlob, jpgBlob] = await Promise.all([
                    new Promise((resolve) => canvas.toBlob(resolve, "image/png")),
                    new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85))
                ]);
                if (!pngBlob && !jpgBlob) throw new Error(`Failed to rasterize page ${i + 1} of ${file.name}.`);

                const useJpg = !!(jpgBlob && (!pngBlob || jpgBlob.size < pngBlob.size));
                const chosenBlob = useJpg ? jpgBlob : pngBlob;
                const imgBytes = new Uint8Array(await chosenBlob.arrayBuffer());
                const pdfImage = useJpg
                    ? await pdfDoc.embedJpg(imgBytes)
                    : await pdfDoc.embedPng(imgBytes);

                const pdfPage = pdfDoc.addPage([pageWpt, pageHpt]);
                pdfPage.drawImage(pdfImage, {
                    x: 0,
                    y: 0,
                    width: pageWpt,
                    height: pageHpt
                });

                if (hiddenFont) {
                    embedInvisibleSectionText(sec, pdfPage, pageWpt, pageHpt, hiddenFont);
                }
            }

            const pdfBytes = await pdfDoc.save();
            return { bytes: pdfBytes, engine: "docx-preview" };
        } finally {
            host.remove();
        }
    }

    /**
     * Convert a single .docx File into a real PDF File.
     * Uses native Microsoft Word / LibreOffice in WebView2 when available,
     * falling back seamlessly to offline in-browser docx-preview conversion.
     */
    window.convertDocxToPdfFile = async function (file, opts = {}) {
        if (!window.isDocxFile(file)) return file;
        const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
        const pdfName = toPdfFilename(file.name);

        let converted = null;

        // 1. Try native host conversion (Microsoft Word COM / LibreOffice) in WebView2 desktop shell
        if (window.__GA_SHELL__ === "webview2" && typeof window.convertDocxViaHost === "function") {
            if (onProgress) onProgress(`Converting ${file.name} via Word…`);
            try {
                converted = await window.convertDocxViaHost(file);
            } catch (err) {
                console.warn("[docx-import] host conversion error, falling back to browser:", err);
                converted = null;
            }
        }

        // 2. Offline in-browser fallback
        if (!converted || !converted.bytes) {
            converted = await convertDocxInBrowser(file, onProgress);
        }

        const pdfFile = new File([converted.bytes], pdfName, { type: "application/pdf" });
        try {
            pdfFile._convertedFromDocx = true;
            pdfFile._originalDocxName = file.name;
            pdfFile._conversionEngine = converted.engine || "unknown";
        } catch (_) { /* ignore */ }

        console.log(`[docx-import] converted "${file.name}" -> "${pdfName}" via ${converted.engine}`);
        return pdfFile;
    };

    /**
     * Prepare a mixed list of PDF / .gapdf / .docx Files for loading or combining.
     * Preserves file order, converts .docx files to real PDFs, and clears FileSystemFileHandles
     * on converted .docx entries so saving never overwrites the original .docx file.
     */
    window.prepareImportFiles = async function (files, handles = [], opts = {}) {
        const list = Array.from(files || []);
        const handleList = Array.isArray(handles) ? handles : [];
        const hasConvertible = list.some((f) =>
            window.isDocxFile(f) || (typeof window.isExcelFile === "function" && window.isExcelFile(f))
        );
        if (!hasConvertible) {
            return { files: list, handles: handleList.slice() };
        }

        const manageLoading = opts.manageLoading !== false && typeof window.showLoading === "function";
        const outFiles = [];
        const outHandles = [];

        try {
            for (let i = 0; i < list.length; i++) {
                const file = list[i];
                const handle = handleList[i] || null;

                if (window.isDocxFile(file)) {
                    const pdfFile = await window.convertDocxToPdfFile(file, {
                        onProgress: (msg) => {
                            if (typeof window.showLoading === "function") {
                                window.showLoading(msg);
                            }
                        }
                    });
                    outFiles.push(pdfFile);
                    // Never bind a .docx FileSystemFileHandle to a converted PDF
                    outHandles.push(null);
                } else if (typeof window.isExcelFile === "function" && window.isExcelFile(file) && typeof window.convertExcelToPdfFile === "function") {
                    const pdfFile = await window.convertExcelToPdfFile(file, {
                        onProgress: (msg) => {
                            if (typeof window.showLoading === "function") {
                                window.showLoading(msg);
                            }
                        }
                    });
                    outFiles.push(pdfFile);
                    // Never bind an Excel FileSystemFileHandle to a converted PDF
                    outHandles.push(null);
                } else {
                    outFiles.push(file);
                    outHandles.push(handle);
                }
            }
        } finally {
            if (manageLoading && typeof window.hideLoading === "function") {
                window.hideLoading();
            }
        }

        return { files: outFiles, handles: outHandles };
    };
})();
