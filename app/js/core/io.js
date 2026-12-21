// Some Helper functions (maybe put in utils.js)
// --- BUSY / LOADING UI ---
// Two layers:
//  1) Full-screen dim+spinner (showLoading) — multi-file combine, export, etc.
//  2) Soft doc gate (beginDocGate) — large single-PDF page render: viewing stays
//     free, but save/export/print are blocked until endDocGate.
// isAppBusy() is true for either. Doc gate is refcounted + safety-timeout so a
// failed render cannot permanently lock save/print.

window._gaOverlayBusy = false;
window._gaDocGateDepth = 0;
window._gaDocGateSafetyTimer = null;
/** Max time a doc-gate can stay open without endDocGate (force clear). */
const GA_DOC_GATE_SAFETY_MS = 30 * 60 * 1000;

window.isAppBusy = function() {
    return !!window._gaOverlayBusy || (window._gaDocGateDepth > 0);
};

/** Non-blocking status chip (does not capture clicks / does not dim the page). */
window.setDocLoadStatus = function(message) {
    let el = document.getElementById("ga-doc-load-status");
    if (!message) {
        if (el && el.parentNode) el.parentNode.removeChild(el);
        return;
    }
    if (!el) {
        el = document.createElement("div");
        el.id = "ga-doc-load-status";
        el.setAttribute("role", "status");
        el.setAttribute("aria-live", "polite");
        el.style.cssText = [
            "position:fixed", "bottom:14px", "left:50%", "transform:translateX(-50%)",
            "z-index:99990", "pointer-events:none",
            "background:rgba(20,20,20,0.9)", "color:#eee",
            "padding:8px 16px", "border-radius:8px",
            "font:13px/1.3 system-ui,sans-serif", "font-weight:600",
            "box-shadow:0 4px 16px rgba(0,0,0,0.4)",
            "border:1px solid rgba(0,170,255,0.45)",
            "max-width:90vw", "text-align:center"
        ].join(";");
        document.body.appendChild(el);
    }
    el.textContent = message;
};

window.beginDocGate = function(/* reason */) {
    window._gaDocGateDepth = (window._gaDocGateDepth || 0) + 1;
    if (window._gaDocGateDepth === 1) {
        if (window._gaDocGateSafetyTimer) {
            clearTimeout(window._gaDocGateSafetyTimer);
        }
        window._gaDocGateSafetyTimer = setTimeout(() => {
            if (window._gaDocGateDepth > 0) {
                console.warn(
                    "[busy] doc gate safety clear after timeout; depth was",
                    window._gaDocGateDepth
                );
                window._gaDocGateDepth = 0;
                window.setDocLoadStatus(null);
            }
            window._gaDocGateSafetyTimer = null;
        }, GA_DOC_GATE_SAFETY_MS);
    }
};

window.endDocGate = function() {
    window._gaDocGateDepth = Math.max(0, (window._gaDocGateDepth || 0) - 1);
    if (window._gaDocGateDepth === 0) {
        if (window._gaDocGateSafetyTimer) {
            clearTimeout(window._gaDocGateSafetyTimer);
            window._gaDocGateSafetyTimer = null;
        }
        window.setDocLoadStatus(null);
    }
};

/** Emergency unlock (also used if anything leaves gate stuck). */
window.forceClearAppBusy = function() {
    window._gaDocGateDepth = 0;
    if (window._gaDocGateSafetyTimer) {
        clearTimeout(window._gaDocGateSafetyTimer);
        window._gaDocGateSafetyTimer = null;
    }
    window.setDocLoadStatus(null);
    window.hideLoading();
};

window.showLoading = function(message) {
    let loader = document.getElementById("ga-export-loader");
    if (!loader) {
        loader = document.createElement("div");
        loader.id = "ga-export-loader";
        // Below save/modals (1_000_000) but above app chrome
        loader.style.cssText = "position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.8); color:white; display:flex; flex-direction:column; align-items:center; justify-content:center; z-index:99999; font-family:sans-serif; font-size:18px; font-weight:bold;";
        loader.innerHTML = `
            <style>@keyframes ga-spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }</style>
            <div style="margin-bottom:20px; border:5px solid rgba(255,255,255,0.2); border-top:5px solid #0af; border-radius:50%; width:50px; height:50px; animation:ga-spin 1s linear infinite;"></div>
            <div id="ga-export-text"></div>
        `;
        document.body.appendChild(loader);
    }
    const textEl = document.getElementById("ga-export-text");
    if (textEl) textEl.innerText = message || "Working…";
    loader.style.display = "flex";
    loader.setAttribute("aria-busy", "true");
    loader.setAttribute("role", "alert");
    window._gaOverlayBusy = true;
};

window.hideLoading = function() {
    const loader = document.getElementById("ga-export-loader");
    if (loader) {
        loader.style.display = "none";
        loader.removeAttribute("aria-busy");
    }
    window._gaOverlayBusy = false;
    // Do not clear doc gate here — large PDF renders may still be gating save/print
};

// Helper to let the browser breathe so the UI can actually update
const yieldToMain = () => new Promise(resolve => setTimeout(resolve, 15));

const stripPdfBaseName = (name) =>
    String(name || "document").replace(/(?:\.(?:pdf|gapdf)|\s*\(\d+\)\s*)+$/ig, "").trim() || "document";

const ensureExtension = (name, ext) => {
    const clean = String(name || "").trim();
    if (!clean) return `document${ext}`;
    return clean.toLowerCase().endsWith(ext.toLowerCase()) ? clean : `${clean}${ext}`;
};

/**
 * Snapshot overlays + page metadata for GAProject embedding
 * (Save Project / Export PDF). Does not copy PDF pages — only reads the live DOM.
 * @param {ParentNode[]|NodeList} wrappers
 * @param {{ pdfName?: string, purpose?: string }} [opts]
 * @returns {Promise<object>}
 */
window.collectProjectSchemaFromWrappers = async function(wrappers, opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const list = wrappers && wrappers.length != null ? Array.from(wrappers) : [];
    const schema = {
        version: (window.GaProjectState && window.GaProjectState.SCHEMA_VERSION) || "4.0",
        pdfName: options.pdfName || (stripPdfBaseName(window.currentPdfName) + ".pdf"),
        purpose: options.purpose || "project",
        pages: [],
        audit: []
    };

    for (let i = 0; i < list.length; i++) {
        const wrapper = list[i];
        if (!wrapper) continue;
        const pageData = {
            pageIndex: i,
            pageName: wrapper.dataset.pageName,
            pageId: wrapper.dataset.pageId || null,
            originalPageNum: wrapper.dataset.originalPageNum
                ? parseInt(wrapper.dataset.originalPageNum, 10)
                : null,
            overlays: []
        };
        wrapper.querySelectorAll(".overlayImg, .textOverlay, .shapeOverlay, .formFieldOverlay").forEach((overlay) => {
            const x = parseFloat(overlay.style.left);
            const y = parseFloat(overlay.style.top);
            const w = overlay.style.width === "max-content" ? "max-content" : parseFloat(overlay.style.width);
            const h = overlay.style.height === "auto" ? "auto" : parseFloat(overlay.style.height);
            const zParsed = parseInt(overlay.style.zIndex, 10);

            let objData = {
                x, y, w, h,
                id: overlay.id || crypto.randomUUID(),
                zIndex: Number.isFinite(zParsed) ? zParsed : null
            };

            if (overlay.classList.contains("formFieldOverlay")) {
                const snap = typeof window.serializeFormFieldElement === "function"
                    ? window.serializeFormFieldElement(overlay)
                    : null;
                if (snap) {
                    objData = Object.assign(objData, snap);
                    if (overlay.id) objData.id = overlay.id;
                } else {
                    objData.type = "formField";
                    objData.fieldType = overlay.dataset.fieldType || "text";
                    objData.fieldName = overlay.dataset.fieldName || "";
                    objData.required = overlay.dataset.required === "1";
                    objData.multiline = overlay.dataset.multiline === "1";
                    objData.defaultValue = overlay.dataset.defaultValue || "";
                    objData.fontSize = parseFloat(overlay.dataset.fontSize) || 12;
                    if (overlay.dataset.nativeId) objData.nativeId = overlay.dataset.nativeId;
                    if (overlay.dataset.importedNative) objData.importedNative = "1";
                    if (objData.fieldType === "radio") {
                        objData.optionValue = overlay.dataset.optionValue || "";
                    }
                    if (objData.fieldType === "dropdown") {
                        try { objData.options = JSON.parse(overlay.dataset.options || "[]"); }
                        catch (_) { objData.options = []; }
                    }
                }
            } else if (overlay.classList.contains("textOverlay")) {
                objData.type = "text";
                const textContent = overlay.querySelector(".textContent");
                objData.content = textContent ? textContent.innerHTML : overlay.innerHTML;
                objData.styles = {
                    fontFamily: overlay.style.fontFamily,
                    fontSize: parseFloat(overlay.style.fontSize),
                    color: overlay.style.color,
                    fontWeight: overlay.style.fontWeight,
                    lineHeight: overlay.style.lineHeight,
                    backgroundColor: overlay.style.backgroundColor,
                    border: overlay.style.border,
                    transform: overlay.style.transform,
                    minWidth: overlay.style.minWidth,
                    minHeight: overlay.style.minHeight,
                    boxSizing: overlay.style.boxSizing,
                    display: overlay.style.display,
                    paddingRight: overlay.style.paddingRight,
                    textAlign: textContent ? textContent.style.textAlign : overlay.style.textAlign,
                    textAlignLast: textContent ? textContent.style.textAlignLast : overlay.style.textAlignLast,
                    whiteSpace: textContent ? textContent.style.whiteSpace : overlay.style.whiteSpace,
                    overflowWrap: textContent ? textContent.style.overflowWrap : overlay.style.overflowWrap
                };
                if (overlay.dataset && overlay.dataset.pageDecoration) {
                    objData.dataset = { pageDecoration: overlay.dataset.pageDecoration };
                }
            } else if (overlay.classList.contains("overlayImg")) {
                objData.type = "image";
                const img = overlay.querySelector("img");
                if (img) objData.src = img.src;
                if (overlay.style.transform) {
                    objData.styles = { transform: overlay.style.transform };
                }
                if (overlay.dataset && overlay.dataset.pageDecoration) {
                    objData.dataset = { pageDecoration: overlay.dataset.pageDecoration };
                }
            } else if (overlay.classList.contains("shape-table")) {
                objData.type = "table";
                objData.dataset = { ...overlay.dataset };
                if (overlay.style.transform) {
                    objData.styles = { transform: overlay.style.transform };
                }
            } else if (overlay.classList.contains("shapeOverlay")) {
                objData.type = "shape";
                objData.shapeClass = overlay.className.includes("shape-circle") ? "circle"
                    : overlay.className.includes("shape-rect") ? "rect"
                    : overlay.className.includes("shape-arrow") ? "arrow"
                    : overlay.className.includes("shape-ink") ? "ink"
                    : "line";
                if (overlay.dataset && (overlay.dataset.highlight === "1" || overlay.dataset.redact === "1" || overlay.dataset.erase === "1" || objData.shapeClass === "arrow" || objData.shapeClass === "ink")) {
                    objData.dataset = { ...overlay.dataset };
                }
                objData.styles = {
                    backgroundColor: overlay.style.backgroundColor,
                    border: overlay.style.border,
                    borderRadius: overlay.style.borderRadius,
                    mixBlendMode: overlay.style.mixBlendMode || "",
                    transform: overlay.style.transform,
                    transformOrigin: overlay.style.transformOrigin
                };
            }
            pageData.overlays.push(objData);
        });
        if (typeof window.collectOcrSpansFromContainer === "function") {
            const ocrHost = wrapper.querySelector(".pageContainer") || wrapper;
            const ocrSpans = window.collectOcrSpansFromContainer(ocrHost);
            if (ocrSpans.length) pageData.ocrSpans = ocrSpans;
        }
        schema.pages.push(pageData);
    }

    if (typeof window.getProjectAuditForSave === "function") {
        try {
            schema.audit = await window.getProjectAuditForSave();
        } catch (_) {
            schema.audit = [];
        }
    }

    // Mark form designer ownership when shells exist
    const formCount = schema.pages.reduce(
        (n, p) => n + (p.overlays || []).filter((o) => o && o.type === "formField").length,
        0
    );
    if (formCount > 0) schema.formFieldsManaged = true;

    return schema;
};

const canvasToPngBytes = (canvas) => new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
        if (!blob) return reject(new Error("canvas.toBlob returned null"));
        try {
            resolve(new Uint8Array(await blob.arrayBuffer()));
        } catch (e) {
            reject(e);
        }
    }, "image/png");
});

/**
 * Acquire a save destination WHILE user activation is still fresh.
 * Call this before long async work (html2canvas, pdf-lib save, etc).
 * @returns {null|object} null if cancelled
 */
window.acquireSaveDestination = async function({
    defaultFileName,
    description,
    accept,
    extension,
    filterName,
    filterExtensions,
    modalTitle
}) {
    const ext = extension.startsWith(".") ? extension : `.${extension}`;

    // 1) Tauri native dialog
    if (window.__TAURI__?.dialog?.save) {
        try {
            const filePath = await window.__TAURI__.dialog.save({
                defaultPath: defaultFileName,
                filters: [{
                    name: filterName || description,
                    extensions: filterExtensions || [ext.replace(".", "")]
                }]
            });
            if (!filePath) return null; // user cancelled
            return { kind: "tauri", filePath };
        } catch (e) {
            console.warn("Tauri save dialog failed, falling back to web:", e);
        }
    }

    // 2) Chromium File System Access API (must run under user gesture)
    if (typeof window.showSaveFilePicker === "function") {
        try {
            const fileHandle = await window.showSaveFilePicker({
                suggestedName: defaultFileName,
                types: [{ description, accept }]
            });
            return { kind: "handle", fileHandle };
        } catch (err) {
            if (err && err.name === "AbortError") return null;
            // NotAllowedError after long work, unsupported options, insecure context, etc.
            console.warn("showSaveFilePicker failed, using download modal:", err);
        }
    }

    // 3) Firefox / Safari / fallback: custom name modal + <a download>
    window.hideLoading();
    const userName = await window.promptSaveAsName(
        defaultFileName,
        modalTitle || "💾 Save File As"
    );
    if (!userName) return null;
    return { kind: "download", fileName: ensureExtension(userName, ext) };
};

/**
 * Write a Blob to a previously acquired destination.
 */
window.writeSaveDestination = async function(dest, blob) {
    if (!dest) return false;

    if (dest.kind === "tauri") {
        const fsApi = window.__TAURI__.fs;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (typeof fsApi?.writeBinaryFile === "function") {
            await fsApi.writeBinaryFile(dest.filePath, bytes);
        } else if (typeof fsApi?.writeFile === "function") {
            await fsApi.writeFile(dest.filePath, bytes);
        } else {
            throw new Error("Tauri fs write API not available");
        }
        return true;
    }

    if (dest.kind === "handle") {
        const writable = await dest.fileHandle.createWritable();
        try {
            await writable.write(blob);
        } finally {
            await writable.close();
        }
        return true;
    }

    if (dest.kind === "download") {
        const link = document.createElement("a");
        const objectUrl = URL.createObjectURL(blob);
        link.href = objectUrl;
        link.download = dest.fileName;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
        return true;
    }

    return false;
};

function pdfMagicOk(buf) {
    if (!buf || buf.byteLength < 8) return false;
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    return u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46; // %PDF
}

/**
 * Confirm bytes look like the project we just wrote (before wiping the tab).
 */
window.peekSavedProjectBytes = async function (arrayBuffer) {
    if (!pdfMagicOk(arrayBuffer)) {
        return { ok: false, reason: "not a PDF" };
    }
    if (window.GaProjectState && typeof window.GaProjectState.extractProjectStateFromBytes === "function") {
        try {
            const extracted = await window.GaProjectState.extractProjectStateFromBytes(arrayBuffer.slice(0));
            if (extracted && extracted.abort) {
                return { ok: false, reason: "integrity" };
            }
            if (!extracted || !extracted.schema) {
                return { ok: false, reason: "missing project state" };
            }
        } catch (e) {
            return { ok: false, reason: (e && e.message) || "unreadable" };
        }
    }
    return { ok: true };
};

/**
 * After Save Project: load the written file and replace the active tab with it.
 *
 *   handle   — Chromium / installed PWA / WebView2 File System Access (read back from disk)
 *   download — Firefox / no picker (PWA fallback): reload the blob we handed to <a download>
 *
 * Never wipes the working tab unless the peek succeeds.
 * @returns {{ ok: boolean, skipped?: boolean, name?: string, reason?: string }}
 */
window.rebindTabToSavedProject = async function (dest, writtenBlob, fallbackName) {
    if (!dest) return { ok: false, skipped: true };

    let file = null;
    let handle = null;

    if (dest.kind === "handle" && dest.fileHandle && typeof dest.fileHandle.getFile === "function") {
        handle = dest.fileHandle;
        try {
            file = await handle.getFile();
            if (file && file.size < 64) {
                await new Promise((r) => setTimeout(r, 80));
                file = await handle.getFile();
            }
        } catch (e) {
            console.warn("[save-project] handle.getFile failed", e);
            return { ok: false, reason: "could not read saved file" };
        }
    } else if (dest.kind === "download" && writtenBlob) {
        // PWA / Firefox: no path back from Downloads — use the bytes we just emitted.
        const name = dest.fileName || fallbackName || "project.gapdf";
        file = new File([writtenBlob], name, { type: "application/octet-stream" });
    } else {
        return { ok: false, skipped: true };
    }

    if (!file || file.size < 64) {
        return { ok: false, reason: "saved file is empty" };
    }

    let buf;
    try {
        buf = await file.arrayBuffer();
    } catch (e) {
        return { ok: false, reason: "could not read saved bytes" };
    }

    const peek = await window.peekSavedProjectBytes(buf);
    if (!peek.ok) return peek;

    const name = file.name || fallbackName || "project.gapdf";
    const reloadFile = new File([buf], name, { type: file.type || "application/octet-stream" });

    try {
        if (window.GaWorkspace && typeof window.GaWorkspace.openFilesAsTabs === "function") {
            await window.GaWorkspace.openFilesAsTabs(
                [{ file: reloadFile, handle: handle }],
                { replaceActive: true }
            );
        } else if (typeof window.renderPDF === "function") {
            await window.renderPDF(buf, false);
            if (window.GaWorkspace && typeof window.GaWorkspace.setActiveTitle === "function") {
                window.GaWorkspace.setActiveTitle(name, handle);
            } else {
                window.currentPdfName = name;
            }
        } else {
            return { ok: false, reason: "open path not ready" };
        }
    } catch (e) {
        console.error("[save-project] reopen failed", e);
        return { ok: false, reason: (e && e.message) || "reopen failed" };
    }

    if (window.historyEngine) {
        window.historyEngine.savePoint = window.historyEngine.undoStack.length;
    }
    try { window.currentPdfName = name; } catch (_) { /* ignore */ }
    if (window.GaWorkspace && typeof window.GaWorkspace.persistSession === "function") {
        window.GaWorkspace.persistSession().catch(() => {});
    }
    return { ok: true, name: name };
};

// ==========================================
// io.js: JSON SERIALIZATION & DESERIALIZATION
// ==========================================

window.pendingProjectData = null;

/**
 * Build a .gapdf project package byte array from the given viewer without
 * prompting for a save destination or mutating save-point / active-tab state.
 * @param {HTMLElement|null} [viewerArg]
 * @param {{ pdfName?: string, logSaveAudit?: boolean, onProgress?: (msg: string) => void }} [opts]
 * @returns {Promise<Uint8Array>}
 */
window.buildProjectPackageBytes = async function(viewerArg, opts = {}) {
    const viewer = viewerArg || (APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
    const wrappers = viewer ? viewer.querySelectorAll(".pageWrapper") : document.querySelectorAll(".pageWrapper");
    if (wrappers.length === 0) throw new Error("No PDF pages found.");

    const report = typeof opts.onProgress === "function" ? opts.onProgress : () => {};
    const defaultFileName = opts.pdfName || `${stripPdfBaseName(window.currentPdfName)}.gapdf`;
    const logSaveAudit = opts.logSaveAudit !== false;

    const { PDFDocument } = window.PDFLib || PDFLib;
    const mergedPdf = await PDFDocument.create();
    const loadedSourceDocs = {};

    const schema = {
        // 4.0 = catalog-embedded GAProject (+ optional dual trailer)
        version: (window.GaProjectState && window.GaProjectState.SCHEMA_VERSION) || "4.0",
        pdfName: defaultFileName,
        pages: [],
        // Rolling change insight (not a legal e-sign trail; see project-audit.js)
        audit: []
    };

    for (let i = 0; i < wrappers.length; i++) {
        if (i % 5 === 0) {
            report(`Packing page ${i + 1} of ${wrappers.length}...`);
            await yieldToMain();
        }

        const wrapper = wrappers[i];
        const fingerprint = wrapper.dataset.pdfFingerprint;
        const origPageNum = parseInt(wrapper.dataset.pageId.split("_page_").pop(), 10) - 1;

        if (!loadedSourceDocs[fingerprint]) {
            const rawBytes = window.sourcePdfBuffers[fingerprint];
            if (rawBytes) {
                try {
                    loadedSourceDocs[fingerprint] = typeof window.loadSourcePdfDocForExport === "function"
                        ? await window.loadSourcePdfDocForExport(rawBytes, fingerprint)
                        : await PDFDocument.load(rawBytes, { ignoreEncryption: true });
                } catch (e) {
                    console.warn("Could not load source document:", e);
                }
            }
        }

        try {
            if (loadedSourceDocs[fingerprint]) {
                const [copiedPage] = await mergedPdf.copyPages(loadedSourceDocs[fingerprint], [origPageNum]);
                const desiredRot = parseInt(wrapper.dataset.pageRotate, 10);
                if (Number.isFinite(desiredRot) && typeof copiedPage.setRotation === "function" && window.PDFLib && window.PDFLib.degrees) {
                    copiedPage.setRotation(window.PDFLib.degrees(((desiredRot % 360) + 360) % 360));
                }
                mergedPdf.addPage(copiedPage);
            } else {
                throw new Error("Missing source doc");
            }
        } catch (e) {
            console.warn(`Error copying page ${origPageNum}. Inserting blank fallback.`, e);
            mergedPdf.addPage([
                parseFloat(wrapper.dataset.baseWidth) || 600,
                parseFloat(wrapper.dataset.baseHeight) || 800
            ]);
        }

        const pageData = {
            pageIndex: i,
            pageName: wrapper.dataset.pageName,
            pageId: wrapper.dataset.pageId || null,
            originalPageNum: wrapper.dataset.originalPageNum
                ? parseInt(wrapper.dataset.originalPageNum, 10)
                : null,
            overlays: []
        };
        const overlays = wrapper.querySelectorAll(".overlayImg, .textOverlay, .shapeOverlay, .formFieldOverlay");

        overlays.forEach(overlay => {
            const x = parseFloat(overlay.style.left);
            const y = parseFloat(overlay.style.top);
            const w = overlay.style.width === "max-content" ? "max-content" : parseFloat(overlay.style.width);
            const h = overlay.style.height === "auto" ? "auto" : parseFloat(overlay.style.height);
            const zParsed = parseInt(overlay.style.zIndex, 10);

            let objData = {
                x, y, w, h,
                id: overlay.id || crypto.randomUUID(),
                zIndex: Number.isFinite(zParsed) ? zParsed : null
            };

            if (overlay.classList.contains("formFieldOverlay")) {
                const snap = typeof window.serializeFormFieldElement === "function"
                    ? window.serializeFormFieldElement(overlay)
                    : null;
                if (snap) {
                    objData = Object.assign(objData, snap);
                    // geometry already on snap; keep id from overlay when present
                    if (overlay.id) objData.id = overlay.id;
                } else {
                    objData.type = "formField";
                    objData.fieldType = overlay.dataset.fieldType || "text";
                    objData.fieldName = overlay.dataset.fieldName || "";
                    objData.required = overlay.dataset.required === "1";
                    objData.multiline = overlay.dataset.multiline === "1";
                    objData.defaultValue = overlay.dataset.defaultValue || "";
                    objData.fontSize = parseFloat(overlay.dataset.fontSize) || 12;
                    if (overlay.dataset.nativeId) objData.nativeId = overlay.dataset.nativeId;
                    if (overlay.dataset.importedNative) objData.importedNative = "1";
                    if (objData.fieldType === "radio") {
                        objData.optionValue = overlay.dataset.optionValue || "";
                    }
                    if (objData.fieldType === "dropdown") {
                        try { objData.options = JSON.parse(overlay.dataset.options || "[]"); }
                        catch (_) { objData.options = []; }
                    }
                }
            } else if (overlay.classList.contains("textOverlay")) {
                objData.type = "text";
                const textContent = overlay.querySelector(".textContent");
                objData.content = textContent ? textContent.innerHTML : overlay.innerHTML;
                objData.styles = {
                    fontFamily: overlay.style.fontFamily,
                    fontSize: parseFloat(overlay.style.fontSize),
                    color: overlay.style.color,
                    fontWeight: overlay.style.fontWeight,
                    lineHeight: overlay.style.lineHeight,
                    backgroundColor: overlay.style.backgroundColor,
                    border: overlay.style.border,
                    transform: overlay.style.transform,
                    minWidth: overlay.style.minWidth,
                    minHeight: overlay.style.minHeight,
                    boxSizing: overlay.style.boxSizing,
                    display: overlay.style.display,
                    paddingRight: overlay.style.paddingRight,
                    textAlign: textContent ? textContent.style.textAlign : overlay.style.textAlign,
                    textAlignLast: textContent ? textContent.style.textAlignLast : overlay.style.textAlignLast,
                    whiteSpace: textContent ? textContent.style.whiteSpace : overlay.style.whiteSpace,
                    overflowWrap: textContent ? textContent.style.overflowWrap : overlay.style.overflowWrap
                };
                if (overlay.dataset && overlay.dataset.pageDecoration) {
                    objData.dataset = { pageDecoration: overlay.dataset.pageDecoration };
                }
            } else if (overlay.classList.contains("overlayImg")) {
                objData.type = "image";
                const img = overlay.querySelector("img");
                if (img) objData.src = img.src;
                if (overlay.style.transform) {
                    objData.styles = { transform: overlay.style.transform };
                }
                if (overlay.dataset && overlay.dataset.pageDecoration) {
                    objData.dataset = { pageDecoration: overlay.dataset.pageDecoration };
                }
            } else if (overlay.classList.contains("shape-table")) {
                objData.type = "table";
                objData.dataset = { ...overlay.dataset };
                if (overlay.style.transform) {
                    objData.styles = { transform: overlay.style.transform };
                }
            } else if (overlay.classList.contains("shapeOverlay")) {
                objData.type = "shape";
                objData.shapeClass = overlay.className.includes("shape-circle") ? "circle"
                    : overlay.className.includes("shape-rect") ? "rect"
                    : overlay.className.includes("shape-arrow") ? "arrow"
                    : overlay.className.includes("shape-ink") ? "ink"
                    : "line";
                if (overlay.dataset && (overlay.dataset.highlight === "1" || overlay.dataset.redact === "1" || overlay.dataset.erase === "1" || objData.shapeClass === "arrow" || objData.shapeClass === "ink")) {
                    objData.dataset = { ...overlay.dataset };
                }
                objData.styles = {
                    backgroundColor: overlay.style.backgroundColor,
                    border: overlay.style.border,
                    borderRadius: overlay.style.borderRadius,
                    mixBlendMode: overlay.style.mixBlendMode || "",
                    transform: overlay.style.transform,
                    transformOrigin: overlay.style.transformOrigin
                };
            }
            pageData.overlays.push(objData);
        });

        // Always record the page so restore page-matching stays stable,
        // even when all overlays were deleted.
        schema.pages.push(pageData);
    }

    // Forms: copyPages alone does not produce a reloadable AcroForm — always re-embed
    // when designer shells (or native widgets) are present.
    const wrapperListProj = Array.from(wrappers);
    const viewerProj = viewer || (APP.DOM && APP.DOM.viewer) || document;
    if (typeof window.syncDesignerFormValuesFromNatives === "function") {
        try { window.syncDesignerFormValuesFromNatives(viewerProj); } catch (_) { /* ignore */ }
    }
    let formJobsProj = typeof window.collectDesignerFormFieldsFromWrappers === "function"
        ? window.collectDesignerFormFieldsFromWrappers(wrapperListProj)
        : [];
    let designerCountProj = formJobsProj.reduce((n, j) => n + (j.fields ? j.fields.length : 0), 0);
    if (designerCountProj === 0 && typeof window.collectNativeFormFieldsFromWrappers === "function") {
        formJobsProj = window.collectNativeFormFieldsFromWrappers(wrapperListProj) || [];
        designerCountProj = formJobsProj.reduce((n, j) => n + (j.fields ? j.fields.length : 0), 0);
    }

    const domShellsProj = viewerProj.querySelectorAll
        ? viewerProj.querySelectorAll(".formFieldOverlay").length
        : 0;
    console.log("[buildProjectPackageBytes] form snapshot=", designerCountProj, "domShells=", domShellsProj);

    if (designerCountProj > 0) {
        schema.formFieldsManaged = true;
        report(`Writing ${designerCountProj} form field(s) into project...`);
        await yieldToMain();

        if (window.embedAllFormFields) {
            let formFont = null;
            try {
                const { StandardFonts } = window.PDFLib || PDFLib;
                formFont = await mergedPdf.embedFont(StandardFonts.Helvetica);
            } catch (_) { /* optional */ }
            // Project: do not burn signed signatures — keep schema re-editable
            const embedded = await window.embedAllFormFields(
                mergedPdf, wrapperListProj, formFont, formJobsProj,
                { burnSignedSignatures: false }
            );
            const widgets = (embedded && typeof embedded === "object")
                ? (embedded.widgets || 0)
                : (Number(embedded) || 0);
            console.log("[buildProjectPackageBytes] embedded widgets=", widgets, embedded);
            if (widgets === 0 && designerCountProj > 0) {
                console.error("[buildProjectPackageBytes] DOM had", designerCountProj, "fields but embed wrote 0");
            }
        }
    } else if (domShellsProj > 0) {
        console.error("[buildProjectPackageBytes] CRITICAL: dom shells but snapshot 0");
    }

    report("Compressing project state...");
    await yieldToMain();

    if (typeof window.getProjectAuditForSave === "function") {
        schema.audit = await window.getProjectAuditForSave();
    }
    if (logSaveAudit && typeof window.logProjectAudit === "function") {
        window.logProjectAudit("SAVE_PROJECT", {
            pages: wrappers.length,
            auditEntries: Array.isArray(schema.audit) ? schema.audit.length : 0
        });
        // Include this save in the next open; re-snapshot after log
        if (typeof window.getProjectAuditForSave === "function") {
            schema.audit = await window.getProjectAuditForSave();
        }
    }

    report("Embedding project state into PDF…");
    await yieldToMain();

    // Catalog /GAProject only (no trailing ---GA-SAVE-STATE--- append)
    if (window.GaProjectState && typeof window.GaProjectState.savePdfWithProjectState === "function") {
        return window.GaProjectState.savePdfWithProjectState(mergedPdf, schema, {
            dualWriteTrailer: false
        });
    }
    if (window.GaProjectState && typeof window.GaProjectState.embedProjectStateInPdfDoc === "function") {
        await window.GaProjectState.embedProjectStateInPdfDoc(mergedPdf, schema);
        return mergedPdf.save();
    }
    console.warn("[buildProjectPackageBytes] GaProjectState missing — saving PDF without embedded schema");
    return mergedPdf.save();
};

// --- STEP 1: THE SERIALIZER & BINARY APPENDER ---
window.exportProject = async function() {
    if (window.isAppBusy && window.isAppBusy()) {
        return window.customAlert(
            "Please wait for the current operation to finish before saving.",
            "⏳ Still working"
        );
    }
    const viewer = (APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
    const wrappers = viewer ? viewer.querySelectorAll(".pageWrapper") : document.querySelectorAll(".pageWrapper");
    if (wrappers.length === 0) return window.customAlert("No PDF pages found.");

    const baseName = stripPdfBaseName(window.currentPdfName);
    const defaultFileName = `${baseName}.gapdf`;

    // Acquire destination first (user gesture still valid)
    // .gapdf = GA project package (valid PDF bytes + /GAProject schema).
    // Other readers only show base pages + AcroForm — not overlay edits. Open in GA PDF Editor to restore.
    const dest = await window.acquireSaveDestination({
        defaultFileName,
        description: "GA PDF Project (re-editable in GA PDF Editor)",
        accept: {
            "application/octet-stream": [".gapdf"],
            "application/pdf": [".gapdf"]
        },
        extension: ".gapdf",
        filterName: "GA PDF Project",
        filterExtensions: ["gapdf"],
        modalTitle: "💾 Save Project As (.gapdf)"
    });
    if (!dest) return;

    try {
        window.showLoading("Building project file...");
        await yieldToMain();

        const finalBytes = await window.buildProjectPackageBytes(viewer, {
            pdfName: defaultFileName,
            logSaveAudit: true,
            onProgress: window.showLoading
        });

        // octet-stream so OS/file pickers prefer .gapdf association, not "open as PDF"
        const finalBlob = new Blob([finalBytes], { type: "application/octet-stream" });

        window.showLoading("Writing project…");
        await yieldToMain();
        await window.writeSaveDestination(dest, finalBlob);

        window.historyEngine.savePoint = window.historyEngine.undoStack.length;
        try {
            window.currentPdfName = (dest.kind === "download" && dest.fileName)
                ? dest.fileName
                : defaultFileName;
        } catch (_) { /* ignore */ }

        // PWA / Chromium: read the handle back. Download fallback: reopen our blob.
        // Only replace the tab if the written bytes actually open as a project.
        window.showLoading("Opening saved project…");
        await yieldToMain();
        const rebound = await window.rebindTabToSavedProject(dest, finalBlob, defaultFileName);
        if (!rebound.ok && !rebound.skipped) {
            window.hideLoading();
            await window.customAlert(
                "The project file was written, but it could not be re-opened to confirm the save"
                    + (rebound.reason ? " (" + rebound.reason + ")" : "")
                    + ".\n\nThis tab is still your working copy. "
                    + "Use File → Open on the new .gapdf if it appears on disk.",
                "⚠ Save not confirmed"
            );
            return;
        }
    } catch (err) {
        console.error("exportProject failed:", err);
        window.hideLoading();
        await window.customAlert("An error occurred while saving the project file.");
        return;
    }

    window.hideLoading();
};

/**
 * Load a script once (works on file:// — script tags are not subject to wasm CORS).
 * Used to pull base64-embedded binaries without fetch/XHR.
 */
window.loadScriptOnce = function(src) {
    window._loadedScripts = window._loadedScripts || {};
    if (window._loadedScripts[src]) return window._loadedScripts[src];
    window._loadedScripts[src] = new Promise((resolve, reject) => {
        const existing = document.querySelector('script[src="' + src + '"]');
        if (existing) {
            if (existing.dataset.loaded === "1") return resolve();
            existing.addEventListener("load", () => resolve(), { once: true });
            existing.addEventListener("error", () => reject(new Error("Failed to load " + src)), { once: true });
            return;
        }
        const s = document.createElement("script");
        s.src = src;
        s.async = true;
        s.onload = () => { s.dataset.loaded = "1"; resolve(); };
        s.onerror = () => reject(new Error("Failed to load " + src));
        document.head.appendChild(s);
    });
    return window._loadedScripts[src];
};

/**
 * Build a blob: URL for qpdf.wasm from the base64 embed (file:// safe).
 * Emscripten can fetch/instantiate blob URLs; raw file:// .wasm is CORS-blocked.
 */
window.resolveQpdfWasmUrl = function() {
    if (window._qpdfWasmBlobUrl) return window._qpdfWasmBlobUrl;

    if (typeof window.__QPDF_WASM_B64 === "string" && window.__QPDF_WASM_B64.length > 0) {
        const decode = window.b64ToUint8Array || function(b64) {
            const bin = atob(b64);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
        };
        const bytes = decode(window.__QPDF_WASM_B64);
        const blob = new Blob([bytes], { type: "application/wasm" });
        window._qpdfWasmBlobUrl = URL.createObjectURL(blob);
        return window._qpdfWasmBlobUrl;
    }

    const scriptEl = document.querySelector('script[src*="qpdf.js"]');
    const scriptSrc = scriptEl ? scriptEl.src : "";
    if (scriptSrc) {
        return scriptSrc.replace(/qpdf\.js(\?.*)?$/i, "qpdf.wasm$1");
    }
    return new URL("lib/qpdf/qpdf.wasm", window.location.href).href;
};

/**
 * Lazy-init QPDF (WASM). Content-preserving encryption — keeps AcroForm fields.
 */
window.getQpdfInstance = async function() {
    if (window._qpdfInstance) return window._qpdfInstance;

    const factory = window.QpdfModule || window.Module;
    if (typeof factory !== "function") {
        throw new Error("qpdf WASM module is not loaded.");
    }

    // file:// cannot fetch .wasm — pull the base64 embed via <script> first
    if (window.location.protocol === "file:" && !window.__QPDF_WASM_B64) {
        try {
            await window.loadScriptOnce("./lib/qpdf/qpdf.wasm.embed.js");
        } catch (e) {
            console.error(e);
            throw new Error(
                "PDF encryption needs lib/qpdf/qpdf.wasm.embed.js when opening via file:// " +
                "(browsers block loading .wasm from file URLs). Serve over http(s), use Tauri, " +
                "or restore the embed asset."
            );
        }
    }

    if (window.location.protocol === "file:" && !window.__QPDF_WASM_B64) {
        throw new Error(
            "PDF encryption embed loaded but window.__QPDF_WASM_B64 is empty. " +
            "Regenerate lib/qpdf/qpdf.wasm.embed.js from lib/qpdf/qpdf.wasm."
        );
    }

    const wasmUrl = window.resolveQpdfWasmUrl();

    window._qpdfInstance = await factory({
        locateFile: (file) => (String(file).endsWith(".wasm") ? wasmUrl : file),
        noInitialRun: true
    });
    return window._qpdfInstance;
};

/**
 * Decrypt password-protected PDF bytes with QPDF (client-side).
 * Used so export/project save can copyPages real content — pdf-lib's
 * ignoreEncryption loads structure but leaves page content blank.
 *
 * @param {Uint8Array|ArrayBuffer} pdfBytes
 * @param {string} userPassword
 * @returns {Promise<Uint8Array>}
 */
window.decryptPdfBytes = async function(pdfBytes, userPassword) {
    const password = String(userPassword || "");
    if (!password) throw new Error("Password is required for decryption.");

    const qpdf = await window.getQpdfInstance();
    const inPath = "/ga_decrypt_in.pdf";
    const outPath = "/ga_decrypt_out.pdf";
    const bytes = pdfBytes instanceof Uint8Array
        ? pdfBytes
        : new Uint8Array(pdfBytes instanceof ArrayBuffer ? pdfBytes : pdfBytes);

    try { qpdf.FS.unlink(inPath); } catch (_) { /* ok */ }
    try { qpdf.FS.unlink(outPath); } catch (_) { /* ok */ }

    qpdf.FS.writeFile(inPath, bytes);

    const args = [
        "--password=" + password,
        "--decrypt",
        inPath,
        outPath
    ];

    let code;
    try {
        code = qpdf.callMain(args);
    } catch (e) {
        console.error("qpdf decrypt threw", e);
        throw new Error("PDF decryption failed.");
    }

    if (code !== 0 && code !== undefined && code !== null && Number(code) !== 0) {
        throw new Error("PDF decryption failed (qpdf exit " + code + ").");
    }

    let out;
    try {
        out = qpdf.FS.readFile(outPath);
    } catch (e) {
        throw new Error("PDF decryption failed: no output file produced.");
    }

    try { qpdf.FS.unlink(inPath); } catch (_) { /* ok */ }
    try { qpdf.FS.unlink(outPath); } catch (_) { /* ok */ }

    return out instanceof Uint8Array ? out : new Uint8Array(out);
};

/**
 * Load source PDF bytes for page copy on export/project save.
 * Prefers cleartext; decrypts only with a password stored for THIS fingerprint
 * (never a sticky global password from another document).
 *
 * @param {ArrayBuffer|Uint8Array} rawBytes
 * @param {string} [fingerprint]
 * @returns {Promise<*>} pdf-lib PDFDocument
 */
window.loadSourcePdfDocForExport = async function(rawBytes, fingerprint) {
    const PDFLibNS = window.PDFLib || PDFLib;
    const { PDFDocument } = PDFLibNS;
    if (!rawBytes) throw new Error("Missing source PDF bytes");

    const toU8 = (b) => {
        if (b instanceof Uint8Array) return b;
        if (b instanceof ArrayBuffer) return new Uint8Array(b);
        if (b && b.buffer) return new Uint8Array(b.buffer, b.byteOffset || 0, b.byteLength);
        return new Uint8Array(b);
    };

    const tryLoad = async (bytes, opts) => PDFDocument.load(bytes, opts || {});

    // 1) Normal load (cleartext / already-decrypted buffers)
    try {
        return await tryLoad(rawBytes);
    } catch (e1) {
        console.log("[loadSourcePdfDocForExport] cleartext load failed:", e1 && e1.message);
    }

    // 2) Decrypt only if we know THIS fingerprint was unlocked with a password
    const pwMap = window._gaPdfPasswordByFingerprint || {};
    const pw = (fingerprint && pwMap[fingerprint]) || null;
    if (pw && typeof window.decryptPdfBytes === "function") {
        try {
            const dec = await window.decryptPdfBytes(toU8(rawBytes), pw);
            if (fingerprint && window.sourcePdfBuffers) {
                const ab = dec.buffer.slice(dec.byteOffset, dec.byteOffset + dec.byteLength);
                window.sourcePdfBuffers[fingerprint] = ab;
            }
            return await tryLoad(dec);
        } catch (e2) {
            console.warn("[loadSourcePdfDocForExport] decrypt failed", e2);
        }
    }

    // 3) Last resort — structure only (often blank page content if still encrypted)
    console.warn("[loadSourcePdfDocForExport] falling back to ignoreEncryption (pages may be blank)");
    return tryLoad(rawBytes, { ignoreEncryption: true });
};

/**
 * Password-protect finished PDF bytes using QPDF (client-side, offline).
 * Preserves structure including fillable AcroForm fields.
 *
 * @param {Uint8Array} pdfBytes  Unencrypted PDF
 * @param {string} userPassword
 * @returns {Promise<Uint8Array>}
 */
window.encryptPdfBytes = async function(pdfBytes, userPassword) {
    const password = String(userPassword || "");
    if (!password) throw new Error("Password is required for encryption.");

    const qpdf = await window.getQpdfInstance();
    const inPath = "/ga_encrypt_in.pdf";
    const outPath = "/ga_encrypt_out.pdf";
    const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);

    try { qpdf.FS.unlink(inPath); } catch (_) { /* ok */ }
    try { qpdf.FS.unlink(outPath); } catch (_) { /* ok */ }

    qpdf.FS.writeFile(inPath, bytes);

    // AES-256; keep AcroForm fillable after open.
    // Use --modify=all (not annotate-only): some readers treat annotate as
    // "comments only" and refuse interactive form fill even when widgets exist.
    // See: qpdf --encrypt user owner keylen [restrictions] -- in out
    const args = [
        "--encrypt", password, password, "256",
        "--print=full",
        "--modify=all",
        "--extract=y",
        "--accessibility=y",
        "--",
        inPath,
        outPath
    ];

    let code;
    try {
        code = qpdf.callMain(args);
    } catch (e) {
        console.error("qpdf.callMain threw", e);
        throw new Error("PDF encryption failed. Try again or export without a password.");
    }

    if (code !== 0 && code !== undefined && code !== null) {
        // Some builds return undefined on success; non-zero is failure
        if (Number(code) !== 0) {
            throw new Error("PDF encryption failed (qpdf exit " + code + ").");
        }
    }

    let out;
    try {
        out = qpdf.FS.readFile(outPath);
    } catch (e) {
        throw new Error("PDF encryption failed: no output file produced.");
    }

    try { qpdf.FS.unlink(inPath); } catch (_) { /* ok */ }
    try { qpdf.FS.unlink(outPath); } catch (_) { /* ok */ }

    return out instanceof Uint8Array ? out : new Uint8Array(out);
};

/**
 * Ensure a page has an /Annots array pdf-lib can push widgets onto.
 * After stripping widgets we used to `node.delete(Annots)`, which leaves
 * normalizedEntries().Annots === undefined and makes addToPage throw:
 *   can't access property "push", this.normalizedEntries().Annots is undefined
 *
 * @param {*} pdfDoc
 * @param {*} page pdf-lib PDFPage
 * @returns {boolean}
 */
window.ensurePdfPageAnnotsArray = function(pdfDoc, page) {
    if (!pdfDoc || !page || !page.node) return false;
    const PDFLibNS = window.PDFLib || (typeof PDFLib !== "undefined" ? PDFLib : null);
    const PDFName = PDFLibNS && PDFLibNS.PDFName;
    const PDFArray = PDFLibNS && PDFLibNS.PDFArray;
    if (!PDFName || !pdfDoc.context) return false;

    const node = page.node;
    const key = PDFName.of("Annots");

    try {
        // Already a usable array?
        let annots = null;
        try {
            if (typeof node.Annots === "function") annots = node.Annots();
        } catch (_) { /* ignore */ }
        if (!annots && typeof node.lookupMaybe === "function" && PDFArray) {
            try { annots = node.lookupMaybe(key, PDFArray); } catch (_) { /* ignore */ }
        }
        if (annots && typeof annots.push === "function") return true;
        if (annots && typeof annots.size === "function") return true;
    } catch (_) { /* recreate below */ }

    try {
        const empty = pdfDoc.context.obj([]);
        if (typeof node.set === "function") {
            node.set(key, empty);
            return true;
        }
    } catch (e) {
        console.warn("[ensurePdfPageAnnotsArray]", e);
    }
    return false;
};

/**
 * Ensure every page in the document has a pushable /Annots array.
 * Call after strip, before any addToPage / addOptionToPage.
 */
window.ensureAllPdfPagesAnnotsArrays = function(pdfDoc) {
    if (!pdfDoc || typeof pdfDoc.getPages !== "function") return 0;
    let n = 0;
    try {
        pdfDoc.getPages().forEach((page) => {
            if (window.ensurePdfPageAnnotsArray(pdfDoc, page)) n++;
        });
    } catch (e) {
        console.warn("[ensureAllPdfPagesAnnotsArrays]", e);
    }
    return n;
};

/**
 * Drop pdf-lib's cached PDFForm so the next getForm() rebuilds against the
 * live catalog. Required only after /AcroForm was removed from the catalog.
 *
 * @param {*} pdfDoc pdf-lib PDFDocument
 */
window.invalidatePdfFormCache = function(pdfDoc) {
    if (!pdfDoc) return;
    try {
        // formCache is private in TS but present at runtime on pdf-lib builds we ship.
        if (pdfDoc.formCache && typeof pdfDoc.formCache.invalidate === "function") {
            pdfDoc.formCache.invalidate();
        }
    } catch (e) {
        console.warn("[invalidatePdfFormCache]", e);
    }
};

/** True if the document catalog currently has an /AcroForm entry. */
window.pdfDocHasCatalogAcroForm = function(pdfDoc) {
    if (!pdfDoc || !pdfDoc.catalog) return false;
    try {
        const PDFLibNS = window.PDFLib || (typeof PDFLib !== "undefined" ? PDFLib : null);
        const PDFName = PDFLibNS && PDFLibNS.PDFName;
        if (!PDFName) return false;
        const key = PDFName.of("AcroForm");
        if (typeof pdfDoc.catalog.has === "function" && pdfDoc.catalog.has(key)) return true;
        if (typeof pdfDoc.catalog.get === "function" && pdfDoc.catalog.get(key)) return true;
        if (typeof pdfDoc.catalog.lookup === "function" && pdfDoc.catalog.lookup(key)) return true;
        if (typeof pdfDoc.catalog.AcroForm === "function" && pdfDoc.catalog.AcroForm()) return true;
    } catch (_) { /* ignore */ }
    return false;
};

/**
 * Return a PDFForm that is attached to the catalog (safe for create* + save).
 * Fixes the orphan-form case: formCache still holds a PDFForm after /AcroForm
 * was deleted, so createTextField would write into a dict that never saves.
 *
 * @param {*} pdfDoc
 * @returns {*} PDFForm
 */
window.getLivePdfForm = function(pdfDoc) {
    if (!pdfDoc) return null;
    try {
        const cached = pdfDoc.formCache && typeof pdfDoc.formCache.getValue === "function"
            ? pdfDoc.formCache.getValue()
            : null;
        const catalogHas = window.pdfDocHasCatalogAcroForm(pdfDoc);
        // Orphan: cache points at a form but catalog no longer has AcroForm
        if (cached && !catalogHas) {
            window.invalidatePdfFormCache(pdfDoc);
        }
        // No form yet / after full strip — getForm creates a fresh catalog AcroForm
        return pdfDoc.getForm();
    } catch (e) {
        console.warn("[getLivePdfForm]", e);
        try {
            window.invalidatePdfFormCache(pdfDoc);
            return pdfDoc.getForm();
        } catch (e2) {
            console.warn("[getLivePdfForm] retry failed", e2);
            return null;
        }
    }
};

/**
 * Remove interactive form fields / widgets from a pdf-lib document.
 *
 * copyPages keeps page Widget annotations even when getForm() shows 0 fields.
 * form.removeField() alone is not enough.
 *
 * @param {*} pdfDoc pdf-lib PDFDocument
 * @param {{ prepareForReembed?: boolean }} [opts]
 *   prepareForReembed: true  → clear fields/widgets but KEEP a live catalog
 *   AcroForm so createTextField/etc. write into the document that will be saved.
 *   prepareForReembed: false → also drop /AcroForm (delete-all / gapdf strip-only).
 * @returns {{ fields: number, widgets: number }}
 */
window.stripAcroFormFieldsFromPdfDoc = function(pdfDoc, opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const prepareForReembed = !!options.prepareForReembed;
    const result = { fields: 0, widgets: 0 };
    if (!pdfDoc) return result;

    const PDFLibNS = window.PDFLib || (typeof PDFLib !== "undefined" ? PDFLib : null);
    const PDFName = PDFLibNS && PDFLibNS.PDFName;
    const PDFArray = PDFLibNS && PDFLibNS.PDFArray;
    const nameOf = (n) => (PDFName ? PDFName.of(n) : null);

    // --- Pass 1: high-level form API ---
    let formRef = null;
    try {
        // Prefer live form; if catalog has no AcroForm yet, getForm creates one
        // (empty). That is fine — we will clear it and either keep or delete it.
        formRef = pdfDoc.getForm();
        const fields = formRef.getFields().slice();
        for (let i = 0; i < fields.length; i++) {
            try {
                formRef.removeField(fields[i]);
                result.fields++;
            } catch (e) {
                console.warn("[stripAcroForm] removeField failed", e);
            }
        }
        try {
            formRef.getFields().slice().forEach((f) => {
                try { formRef.removeField(f); result.fields++; } catch (_) { /* ignore */ }
            });
        } catch (_) { /* ignore */ }

        // Empty /Fields so leftover names cannot block re-create
        try {
            const acro = formRef.acroForm;
            if (acro && acro.dict && PDFName) {
                acro.dict.set(nameOf("Fields"), pdfDoc.context.obj([]));
                if (typeof acro.dict.delete === "function") {
                    try { acro.dict.delete(nameOf("XFA")); } catch (_) { /* ignore */ }
                }
            }
        } catch (e) {
            console.warn("[stripAcroForm] clear Fields failed", e);
        }
    } catch (e) {
        console.warn("[stripAcroForm] getForm failed", e);
    }

    // --- Pass 2: page-level Widget annotations ---
    try {
        const pages = pdfDoc.getPages();

        for (let p = 0; p < pages.length; p++) {
            const page = pages[p];
            const node = page.node;
            if (!node) continue;

            let annots = null;
            try {
                if (typeof node.Annots === "function") annots = node.Annots();
            } catch (_) { /* ignore */ }

            if (!annots && PDFName && typeof node.lookupMaybe === "function") {
                try {
                    annots = node.lookupMaybe(nameOf("Annots"), PDFArray);
                } catch (_) { /* ignore */ }
            }

            if (!annots) continue;

            const widgetRefs = [];
            const size = typeof annots.size === "function" ? annots.size() : 0;
            for (let i = 0; i < size; i++) {
                let ref;
                try { ref = annots.get(i); } catch (_) { continue; }
                if (!ref) continue;

                let dict = null;
                try {
                    dict = pdfDoc.context.lookup(ref);
                } catch (_) {
                    try { dict = ref; } catch (__) { /* ignore */ }
                }
                if (!dict || typeof dict.get !== "function") continue;

                let subtype = null;
                try {
                    subtype = dict.get(nameOf("Subtype"));
                } catch (_) { /* ignore */ }

                let subStr = "";
                try {
                    if (subtype && typeof subtype.toString === "function") subStr = subtype.toString();
                    else if (subtype && typeof subtype.encodedName === "string") subStr = subtype.encodedName;
                    else if (subtype != null) subStr = String(subtype);
                } catch (_) { subStr = ""; }

                if (/Widget/i.test(subStr)) {
                    widgetRefs.push(ref);
                }
            }

            for (let w = widgetRefs.length - 1; w >= 0; w--) {
                const ref = widgetRefs[w];
                try {
                    if (typeof node.removeAnnot === "function") {
                        node.removeAnnot(ref);
                        result.widgets++;
                    } else if (typeof annots.indexOf === "function" && typeof annots.remove === "function") {
                        const idx = annots.indexOf(ref);
                        if (idx !== undefined && idx !== -1 && idx >= 0) {
                            annots.remove(idx);
                            result.widgets++;
                        }
                    }
                } catch (e) {
                    console.warn("[stripAcroForm] removeAnnot failed", e);
                }
            }

            // Do NOT delete /Annots when empty. pdf-lib addToPage does
            //   this.normalizedEntries().Annots.push(...)
            // and throws if Annots is undefined after a full delete.
            // Leave an empty Annots array (or recreate one) so re-embed works.
            try {
                if (typeof window.ensurePdfPageAnnotsArray === "function") {
                    window.ensurePdfPageAnnotsArray(pdfDoc, page);
                }
            } catch (_) { /* ignore */ }
        }
    } catch (e) {
        console.warn("[stripAcroForm] page Annots pass failed", e);
    }

    // --- Pass 3: catalog cleanup depends on whether we will re-embed ---
    if (prepareForReembed) {
        // KEEP catalog /AcroForm and formCache so subsequent create* writes
        // into a form that save() will actually serialize.
        // Ensure AcroForm exists (getForm creates it if strip pass1 never ran).
        try {
            if (!window.pdfDocHasCatalogAcroForm(pdfDoc)) {
                window.invalidatePdfFormCache(pdfDoc);
                pdfDoc.getForm();
            }
        } catch (e) {
            console.warn("[stripAcroForm] ensure AcroForm for re-embed", e);
        }
    } else {
        // Full wipe: drop /AcroForm and drop stale form cache (project delete-all).
        try {
            if (PDFName && pdfDoc.catalog && typeof pdfDoc.catalog.delete === "function") {
                try { pdfDoc.catalog.delete(nameOf("AcroForm")); } catch (_) { /* ignore */ }
            }
        } catch (e) {
            console.warn("[stripAcroForm] catalog cleanup", e);
        }
        window.invalidatePdfFormCache(pdfDoc);
    }

    console.log(
        "[stripAcroForm] removed fields=", result.fields,
        "widgets=", result.widgets,
        "prepareForReembed=", prepareForReembed
    );
    return result.fields + result.widgets;
};

// --- EXPORT TO PDF (FLATTEN DECORATIVE OVERLAYS + REAL ACROFORM FIELDS) ---
/**
 * html2canvas captures the PDF.js *visual* page (upright after /Rotate).
 * Page content in the file lives in MediaBox space; /Rotate only affects viewers.
 * Re-orient the capture so drawImage(0,0,mediaW,mediaH) lines up with page content
 * (otherwise signatures/text go sideways on rotated pages — print was fine because
 * print uses the visual DOM).
 *
 * @param {HTMLCanvasElement} visualCanvas
 * @param {number} pageRotate degrees clockwise (0|90|180|270), from page /Rotate
 * @returns {HTMLCanvasElement}
 */
window.reorientVisualCanvasToPdfMedia = function(visualCanvas, pageRotate) {
    const r = ((Number(pageRotate) || 0) % 360 + 360) % 360;
    if (!visualCanvas || r === 0) return visualCanvas;

    const sw = visualCanvas.width;
    const sh = visualCanvas.height;
    const out = document.createElement("canvas");
    const ctx = out.getContext("2d");
    if (!ctx) return visualCanvas;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    // Canvas positive rotate is clockwise (Y-down).
    // Display applies /Rotate CW to media → media = inverse(display) of visual.
    if (r === 90) {
        // media = visual rotated 90° CCW
        out.width = sh;
        out.height = sw;
        ctx.translate(0, out.height);
        ctx.rotate(-Math.PI / 2);
        ctx.drawImage(visualCanvas, 0, 0);
    } else if (r === 180) {
        out.width = sw;
        out.height = sh;
        ctx.translate(out.width, out.height);
        ctx.rotate(Math.PI);
        ctx.drawImage(visualCanvas, 0, 0);
    } else if (r === 270) {
        // media = visual rotated 90° CW (Canon lease PDFs, etc.)
        out.width = sh;
        out.height = sw;
        ctx.translate(out.width, 0);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(visualCanvas, 0, 0);
    } else {
        return visualCanvas;
    }
    return out;
};

/**
 * PDF.js PageViewport transform (lib/pdf.local.js). Maps PDF user space → CSS.
 * viewBox is page.view (CropBox ∩ MediaBox), rotation is page /Rotate, scale
 * is CSS pixels per user-space unit along the visual width.
 */
window.buildPdfJsViewportTransform = function(viewBox, rotation, scale) {
    const vb = viewBox;
    const sc = scale > 0 ? scale : 1;
    let rot = ((Number(rotation) || 0) % 360 + 360) % 360;
    rot = (Math.round(rot / 90) * 90) % 360;
    const centerX = (vb[2] + vb[0]) / 2;
    const centerY = (vb[3] + vb[1]) / 2;
    let rotateA, rotateB, rotateC, rotateD;
    switch (rot) {
        case 180: rotateA = -1; rotateB = 0; rotateC = 0; rotateD = 1; break;
        case 90: rotateA = 0; rotateB = 1; rotateC = 1; rotateD = 0; break;
        case 270: rotateA = 0; rotateB = -1; rotateC = -1; rotateD = 0; break;
        default: rotateA = 1; rotateB = 0; rotateC = 0; rotateD = -1; break;
    }
    let offsetCanvasX, offsetCanvasY;
    if (rotateA === 0) {
        offsetCanvasX = Math.abs(centerY - vb[1]) * sc;
        offsetCanvasY = Math.abs(centerX - vb[0]) * sc;
    } else {
        offsetCanvasX = Math.abs(centerX - vb[0]) * sc;
        offsetCanvasY = Math.abs(centerY - vb[1]) * sc;
    }
    return [
        rotateA * sc,
        rotateB * sc,
        rotateC * sc,
        rotateD * sc,
        offsetCanvasX - rotateA * sc * centerX - rotateC * sc * centerY,
        offsetCanvasY - rotateB * sc * centerX - rotateD * sc * centerY
    ];
};

/** Inverse of buildPdfJsViewportTransform. CSS top-left → PDF user space. */
window.invertPdfViewportPoint = function(transform, vx, vy) {
    const a = transform[0], b = transform[1], c = transform[2];
    const d = transform[3], e = transform[4], f = transform[5];
    const det = a * d - b * c;
    if (!det) return { x: Number(vx) || 0, y: Number(vy) || 0 };
    const x0 = (Number(vx) || 0) - e;
    const y0 = (Number(vy) || 0) - f;
    return {
        x: (d * x0 - c * y0) / det,
        y: (-b * x0 + a * y0) / det
    };
};

/**
 * Unrotated user-space view rectangle the CSS page was drawn from.
 * Prefer the stored PDF.js page.view. Otherwise assume origin 0 and the
 * visual size (pdf-lib getSize() swaps width/height when /Rotate is 90/270,
 * so it is not the view box).
 */
window.pageViewBoxForCss = function(opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const raw = options.viewBox;
    if (raw && raw.length >= 4) {
        const box = [Number(raw[0]), Number(raw[1]), Number(raw[2]), Number(raw[3])];
        if (box.every((n) => Number.isFinite(n)) && box[2] > box[0] && box[3] > box[1]) {
            return box;
        }
    }
    const rot = ((Number(options.rotation) || 0) % 360 + 360) % 360;
    const visualW = Number(options.visualW) || 0;
    const visualH = Number(options.visualH) || 0;
    const mediaW = Number(options.mediaW) || Number(options.pdfW) || 0;
    const mediaH = Number(options.mediaH) || Number(options.pdfH) || 0;
    if (rot === 90 || rot === 270) {
        const w = visualH > 1 ? visualH : (mediaH > 1 ? mediaH : 792);
        const h = visualW > 1 ? visualW : (mediaW > 1 ? mediaW : 612);
        return [0, 0, w, h];
    }
    const w = visualW > 1 ? visualW : (mediaW > 1 ? mediaW : 612);
    const h = visualH > 1 ? visualH : (mediaH > 1 ? mediaH : 792);
    return [0, 0, w, h];
};

/**
 * Map a point from visual CSS (top-left, y-down on the PDF.js viewport)
 * into PDF user space (the space widget /Rect lives in).
 * @param {number[]|undefined} [viewBox] page.view [xMin,yMin,xMax,yMax]
 */
window.visualCssPointToPdfMedia = function(xCss, yCss, visualW, visualH, mediaW, mediaH, pageRotate, viewBox) {
    const view = window.pageViewBoxForCss({
        viewBox,
        rotation: pageRotate,
        visualW,
        visualH,
        mediaW,
        mediaH
    });
    const rot = ((Number(pageRotate) || 0) % 360 + 360) % 360;
    const swap = rot === 90 || rot === 270;
    const rawW = swap ? (view[3] - view[1]) : (view[2] - view[0]);
    const vw = Number(visualW) || 0;
    const scale = (vw > 1 && rawW > 1) ? (vw / rawW) : 1;
    const transform = window.buildPdfJsViewportTransform(view, rot, scale);
    return window.invertPdfViewportPoint(transform, xCss, yCss);
};

/**
 * Bleed RGB from opaque/translucent edge pixels into adjacent alpha=0 pixels (alpha stays 0).
 * Prevents PDF viewers' bilinear interpolation from blending white (255,255,255,255)
 * with transparent-black (0,0,0,0) into a 1px gray border halo around whiteout boxes.
 */
function defringeTransparentCanvas(canvas) {
    if (!canvas || !canvas.width || !canvas.height) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    let imgData;
    try {
        imgData = ctx.getImageData(0, 0, w, h);
    } catch (_) { return; }
    const data = imgData.data;

    for (let pass = 0; pass < 2; pass++) {
        const src = new Uint8ClampedArray(data);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const idx = (y * w + x) * 4;
                if (src[idx + 3] !== 0) continue;
                let rSum = 0, gSum = 0, bSum = 0, count = 0;
                for (let dy = -1; dy <= 1; dy++) {
                    const ny = y + dy;
                    if (ny < 0 || ny >= h) continue;
                    for (let dx = -1; dx <= 1; dx++) {
                        if (dx === 0 && dy === 0) continue;
                        const nx = x + dx;
                        if (nx < 0 || nx >= w) continue;
                        const nIdx = (ny * w + nx) * 4;
                        if (src[nIdx + 3] > 0) {
                            rSum += src[nIdx];
                            gSum += src[nIdx + 1];
                            bSum += src[nIdx + 2];
                            count++;
                        }
                    }
                }
                if (count > 0) {
                    data[idx] = Math.round(rSum / count);
                    data[idx + 1] = Math.round(gSum / count);
                    data[idx + 2] = Math.round(bSum / count);
                }
            }
        }
    }
    ctx.putImageData(imgData, 0, 0);
}

function isOpaqueCssColor(bg) {
    if (!bg) return false;
    const s = String(bg).trim().toLowerCase();
    if (!s || s === "transparent") return false;
    const m = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/.exec(s);
    if (m) return parseFloat(m[1]) >= 0.9;
    return true;
}

function getOpaqueCoverRects(container) {
    const rects = [];
    if (!container) return rects;
    const cRect = container.getBoundingClientRect();
    if (!cRect || cRect.width <= 0 || cRect.height <= 0) return rects;
    const zoom = window.currentZoom || 1;

    container.querySelectorAll(".shapeOverlay, .textOverlay").forEach((el) => {
        if (el.classList.contains("shape-line") || el.classList.contains("shape-table") || el.classList.contains("shape-arrow") || el.classList.contains("shape-ink")) return;
        const cs = window.getComputedStyle(el);
        if (!isOpaqueCssColor(cs.backgroundColor)) return;
        const r = el.getBoundingClientRect();
        if (!r || r.width <= 0 || r.height <= 0) return;
        rects.push({
            left: (r.left - cRect.left) / zoom,
            top: (r.top - cRect.top) / zoom,
            right: (r.right - cRect.left) / zoom,
            bottom: (r.bottom - cRect.top) / zoom
        });
    });
    return rects;
}

function isRectCoveredByAny(r, coverRects) {
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const area = Math.max(1, (r.right - r.left) * (r.bottom - r.top));
    for (let i = 0; i < coverRects.length; i++) {
        const c = coverRects[i];
        if (cx >= c.left && cx <= c.right && cy >= c.top && cy <= c.bottom) return true;
        const ix = Math.max(0, Math.min(r.right, c.right) - Math.max(r.left, c.left));
        const iy = Math.max(0, Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top));
        if ((ix * iy) / area >= 0.4) return true;
    }
    return false;
}

function sanitizeExportWinAnsi(text) {
    return String(text || "")
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[\u2013\u2014]/g, "-")
        .replace(/\u2026/g, "...")
        .replace(/\u00A0/g, " ")
        .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ");
}

function embedUncoveredTextSpansOnPdfPage(page, container, wrapper, font, coverRects) {
    if (!page || !container || !font) return 0;
    const textLayer = container.querySelector(".textLayer");
    if (!textLayer) return 0;

    const cRect = container.getBoundingClientRect();
    if (!cRect || cRect.width <= 0 || cRect.height <= 0) return 0;
    const zoom = window.currentZoom || 1;

    let pdfW = 612, pdfH = 792;
    try {
        const sz = page.getSize();
        pdfW = sz.width;
        pdfH = sz.height;
    } catch (_) { /* defaults */ }

    const visualW = (wrapper && parseFloat(wrapper.dataset.baseWidth)) || pdfW;
    const visualH = (wrapper && parseFloat(wrapper.dataset.baseHeight)) || pdfH;
    let rotation = 0;
    try { rotation = page.getRotation ? page.getRotation().angle : 0; } catch (_) { rotation = 0; }
    if (!rotation && wrapper && wrapper.dataset.pageRotate) {
        rotation = parseInt(wrapper.dataset.pageRotate, 10) || 0;
    }
    let viewBox = null;
    if (wrapper && wrapper.dataset && wrapper.dataset.viewBox) {
        const parts = String(wrapper.dataset.viewBox).split(",").map(parseFloat);
        if (parts.length >= 4 && parts.every((n) => Number.isFinite(n))) viewBox = parts;
    }

    let written = 0;
    const spans = textLayer.querySelectorAll("span");
    spans.forEach((span) => {
        if (span.dataset && span.dataset.ocr === "1") return; // handled by embedOcrSpansOnPdfPage
        const raw = span.textContent || "";
        if (!raw.trim()) return;
        const r = span.getBoundingClientRect();
        if (!r || r.width <= 0 || r.height <= 0) return;

        const cssRect = {
            left: (r.left - cRect.left) / zoom,
            top: (r.top - cRect.top) / zoom,
            right: (r.right - cRect.left) / zoom,
            bottom: (r.bottom - cRect.top) / zoom
        };
        if (isRectCoveredByAny(cssRect, coverRects)) return;

        const clean = sanitizeExportWinAnsi(raw).trim();
        if (!clean) return;

        const hCss = Math.max(4, cssRect.bottom - cssRect.top);
        const fontSize = Math.max(4, Math.min(72, hCss * 0.85));
        const pt = (typeof window.visualCssPointToPdfMedia === "function")
            ? window.visualCssPointToPdfMedia(cssRect.left, cssRect.bottom - hCss * 0.15, visualW, visualH, pdfW, pdfH, rotation, viewBox)
            : { x: cssRect.left, y: pdfH - (cssRect.bottom - hCss * 0.15) };

        try {
            page.drawText(clean, {
                x: pt.x,
                y: pt.y,
                size: fontSize,
                font,
                opacity: 0
            });
            written++;
        } catch (_) { /* skip unencodable glyph */ }
    });
    return written;
}

// exportScaleOrOpts: number (legacy) or { exportScale, password, flattenCoveredText, wrappers, ... }
window.exportPdf = async function(exportScaleOrOpts = 2) {
    const opts = (typeof exportScaleOrOpts === "object" && exportScaleOrOpts !== null)
        ? exportScaleOrOpts
        : { exportScale: exportScaleOrOpts };
    const exportScale = parseFloat(opts.exportScale) || 2;
    const exportPassword = opts.password ? String(opts.password) : "";
    const flattenCoveredText = opts.flattenCoveredText !== false;
    const returnBytesOnly = !!opts.returnBytesOnly;
    const skipLoadingUi = !!opts.skipLoadingUi;
    const skipCaptureSafeWrapper = !!opts.skipCaptureSafeWrapper;
    const skipSyncNativeForms = !!opts.skipSyncNativeForms;

    const busy = returnBytesOnly
        ? (window._gaDocGateDepth > 0 && !skipLoadingUi)
        : (window.isAppBusy && window.isAppBusy());
    if (busy) {
        return window.customAlert(
            "Please wait for the current operation to finish before exporting.",
            "⏳ Still working"
        );
    }

    const viewerEl = (APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
    const wrappers = opts.wrappers
        ? Array.from(opts.wrappers).filter(Boolean)
        : Array.from(viewerEl ? viewerEl.querySelectorAll(".pageWrapper") : document.querySelectorAll(".pageWrapper"));
    if (wrappers.length === 0) return window.customAlert("No PDF pages found.");

    const hasAnyDecorative = wrappers.some((w) =>
        w && w.querySelector && w.querySelector(".textOverlay, .shapeOverlay, .overlayImg")
    );

    if (hasAnyDecorative && !window.html2canvas) {
        return window.customAlert("Error: html2canvas is not loaded. Please check your index.html scripts.");
    }

    if (exportPassword && typeof window.QpdfModule !== "function" && typeof window.Module !== "function" && !window._qpdfInstance) {
        return window.customAlert(
            "Password protection is unavailable: the encryption module (qpdf) did not load. Export without a password, or contact IT."
        );
    }

    const baseName = stripPdfBaseName(window.currentPdfName);
    const defaultFileName = opts.defaultFileName || `${baseName}_Final.pdf`;

    // CRITICAL: open save picker / name modal BEFORE long async work.
    // Flattened export for any PDF reader (stamps baked in; form fields interactive)
    const dest = returnBytesOnly
        ? { kind: "memory" }
        : await window.acquireSaveDestination({
            defaultFileName,
            description: "PDF Document (flattened export)",
            accept: { "application/pdf": [".pdf"] },
            extension: ".pdf",
            filterName: "PDF Document",
            filterExtensions: ["pdf"],
            modalTitle: "📤 Export PDF As"
        });
    if (!dest) return;

    // Avoid burning Form-mode dimming (opacity) into flattened annotations
    const runExport = async () => {
        if (!skipLoadingUi) {
            window.showLoading("Initializing PDF export...");
            await yieldToMain();
        }

        // Always build with main PDFLib so AcroForm fields match the known-good path.
        // Password protection is a post-step via PDFLibEncrypt (see encryptPdfBytes).
        const PDFLibNS = window.PDFLib || PDFLib;
        const { PDFDocument, StandardFonts } = PDFLibNS;
        const mergedPdf = await PDFDocument.create();
        const loadedSourceDocs = opts.sharedSourceDocs || {};
        let formFont = null;
        try {
            formFont = await mergedPdf.embedFont(StandardFonts.Helvetica);
        } catch (e) {
            console.warn("Could not embed Helvetica for form appearances:", e);
        }

        if (document.activeElement) document.activeElement.blur();
        if (window.setActiveOverlay) window.setActiveOverlay(null);

        let totalFormFields = 0;
        let totalOcrSpans = 0;

        for (let i = 0; i < wrappers.length; i++) {
            const wrapper = wrappers[i];
            const container = wrapper.querySelector(".pageContainer");
            const fingerprint = wrapper.dataset.pdfFingerprint;
            const origPageNum = parseInt(wrapper.dataset.pageId.split("_page_").pop(), 10) - 1;

            const decorative = container
                ? container.querySelectorAll(".textOverlay, .shapeOverlay, .overlayImg")
                : [];
            const formFields = container
                ? container.querySelectorAll(".formFieldOverlay")
                : [];
            const hasDecorative = decorative.length > 0;
            const hasForms = formFields.length > 0;

            if (!skipLoadingUi) {
                window.showLoading(
                    hasDecorative
                        ? `Flattening page ${i + 1} of ${wrappers.length}...`
                        : hasForms
                            ? `Adding form fields (page ${i + 1} of ${wrappers.length})...`
                            : `Copying page ${i + 1} of ${wrappers.length}...`
                );
                await yieldToMain();
            }

            if (!loadedSourceDocs[fingerprint]) {
                const rawBytes = window.sourcePdfBuffers?.[fingerprint];
                if (rawBytes) {
                    try {
                        loadedSourceDocs[fingerprint] = typeof window.loadSourcePdfDocForExport === "function"
                            ? await window.loadSourcePdfDocForExport(rawBytes, fingerprint)
                            : await PDFDocument.load(rawBytes, { ignoreEncryption: true });
                    } catch (e) {
                        console.warn("Could not load source doc:", e);
                    }
                }
            }

            let coverRects = [];
            let shouldFlattenCoveredPage = false;
            if (flattenCoveredText && hasDecorative && container) {
                coverRects = getOpaqueCoverRects(container);
                if (coverRects.length > 0) {
                    const cRect = container.getBoundingClientRect();
                    const zoom = window.currentZoom || 1;
                    const textSpans = container.querySelectorAll(".textLayer span");
                    for (const sp of textSpans) {
                        if (!sp.textContent || !sp.textContent.trim()) continue;
                        const sr = sp.getBoundingClientRect();
                        if (!sr || sr.width <= 0 || sr.height <= 0) continue;
                        const cssR = {
                            left: (sr.left - cRect.left) / zoom,
                            top: (sr.top - cRect.top) / zoom,
                            right: (sr.right - cRect.left) / zoom,
                            bottom: (sr.bottom - cRect.top) / zoom
                        };
                        if (isRectCoveredByAny(cssR, coverRects)) {
                            shouldFlattenCoveredPage = true;
                            break;
                        }
                    }
                }
            }

            let activePage;
            try {
                if (loadedSourceDocs[fingerprint]) {
                    const [copiedPage] = await mergedPdf.copyPages(loadedSourceDocs[fingerprint], [origPageNum]);
                    const desiredRot = parseInt(wrapper.dataset.pageRotate, 10);
                    if (Number.isFinite(desiredRot) && typeof copiedPage.setRotation === "function" && window.PDFLib && window.PDFLib.degrees) {
                        copiedPage.setRotation(window.PDFLib.degrees(((desiredRot % 360) + 360) % 360));
                    }
                    if (shouldFlattenCoveredPage) {
                        const sz = copiedPage.getSize();
                        activePage = mergedPdf.addPage([sz.width, sz.height]);
                        const rotAngle = copiedPage.getRotation ? copiedPage.getRotation().angle : 0;
                        if (rotAngle && typeof activePage.setRotation === "function" && window.PDFLib && window.PDFLib.degrees) {
                            activePage.setRotation(window.PDFLib.degrees(rotAngle));
                        }
                    } else {
                        activePage = mergedPdf.addPage(copiedPage);
                    }
                } else {
                    throw new Error("Missing doc");
                }
            } catch (e) {
                console.warn(`Error copying page for export (fingerprint=${fingerprint}):`, e);
                activePage = mergedPdf.addPage([
                    parseFloat(wrapper.dataset.baseWidth) || 600,
                    parseFloat(wrapper.dataset.baseHeight) || 800
                ]);
            }

            if (!container) continue;

            // 1) Rasterize decorative overlays only (never burn form designer chrome into the PDF)
            if (hasDecorative) {
                const { width: pdfW, height: pdfH } = activePage.getSize();
                const pdfCanvas = container.querySelector("canvas");
                if (pdfCanvas) pdfCanvas.style.visibility = "hidden";

                // Hide form field widgets so they are not flattened as purple boxes
                formFields.forEach(f => { f.style.visibility = "hidden"; });

                const handles = container.querySelectorAll(
                    ".textControls, .textDragHandle, .rotateHandle, .resizeHandle, .deleteHandle"
                );
                handles.forEach(h => { h.style.display = "none"; });

                // OCR text is transparent but must not be rasterized into the overlay PNG
                const textLayer = container.querySelector(".textLayer");
                const prevTextLayerVis = textLayer ? textLayer.style.visibility : "";
                if (textLayer) textLayer.style.visibility = "hidden";

                const stencils = container.querySelectorAll(".stencil-box, .ga-find-hit, .selection-marquee");
                stencils.forEach(s => { s.style.visibility = "hidden"; });

                const originalOutlines = [];
                const originalMultiSelected = [];
                const originalBorders = new Map();
                const originalBlendModes = new Map();
                const originalBlobSrcs = new Map();

                try {
                    for (const o of decorative) {
                        originalOutlines.push(o.style.outline);
                        originalMultiSelected.push(o.classList.contains("multi-selected"));
                        o.style.outline = "none";
                        o.classList.remove("overlay-active", "multi-selected");
                        if (o.style.mixBlendMode && o.style.mixBlendMode !== "normal") {
                            originalBlendModes.set(o, o.style.mixBlendMode);
                            o.style.mixBlendMode = "normal";
                        }

                        // Prevent html2canvas from rendering phantom / anti-aliased border seams
                        // on borderless shapes or filled shapes whose border matches their fill color
                        if (o.classList.contains("shapeOverlay") && !o.classList.contains("shape-line") && !o.classList.contains("shape-table")) {
                            const cs = window.getComputedStyle(o);
                            const bw = parseFloat(cs.borderTopWidth) || 0;
                            const bs = cs.borderTopStyle || "none";
                            const bg = cs.backgroundColor || "";
                            const bc = cs.borderTopColor || "";
                            const isOpaqueFill = bg && bg !== "transparent" && !/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(bg);
                            if (bs === "none" || bw <= 0 || (isOpaqueFill && bc === bg)) {
                                originalBorders.set(o, o.style.border);
                                o.style.border = "none";
                            }
                        }

                        if (o.classList.contains("overlayImg")) {
                            const img = o.querySelector("img");
                            if (img && img.src.startsWith("blob:")) {
                                originalBlobSrcs.set(img, img.src);
                                try {
                                    const blob = await fetch(img.src).then(r => r.blob());
                                    const base64 = await new Promise((res, rej) => {
                                        const reader = new FileReader();
                                        reader.onloadend = () => res(reader.result);
                                        reader.onerror = rej;
                                        reader.readAsDataURL(blob);
                                    });
                                    img.src = base64;
                                } catch (e) {
                                    console.warn("Failed to convert blob for snapshot", e);
                                }
                            }
                        }
                    }

                    const overlayCanvas = await window.html2canvas(container, {
                        scale: exportScale,
                        backgroundColor: null,
                        useCORS: true,
                        logging: false
                    });

                    try {
                        // Page /Rotate (e.g. 270 on landscape MediaBox leases): re-orient
                        // upright capture into MediaBox space before embed.
                        let pageRotate = 0;
                        try {
                            pageRotate = activePage.getRotation
                                ? activePage.getRotation().angle
                                : 0;
                        } catch (_) { pageRotate = 0; }
                        if (!pageRotate && wrapper.dataset.pageRotate) {
                            pageRotate = parseInt(wrapper.dataset.pageRotate, 10) || 0;
                        }

                        let targetVisualCanvas = overlayCanvas;
                        if (shouldFlattenCoveredPage && pdfCanvas && pdfCanvas.width > 0 && pdfCanvas.height > 0) {
                            const flatCanvas = document.createElement("canvas");
                            flatCanvas.width = pdfCanvas.width;
                            flatCanvas.height = pdfCanvas.height;
                            const fCtx = flatCanvas.getContext("2d", { alpha: false });
                            fCtx.fillStyle = "#ffffff";
                            fCtx.fillRect(0, 0, flatCanvas.width, flatCanvas.height);
                            fCtx.drawImage(pdfCanvas, 0, 0, flatCanvas.width, flatCanvas.height);
                            fCtx.drawImage(overlayCanvas, 0, 0, flatCanvas.width, flatCanvas.height);
                            targetVisualCanvas = flatCanvas;
                        }

                        const mediaCanvas = (typeof window.reorientVisualCanvasToPdfMedia === "function")
                            ? window.reorientVisualCanvasToPdfMedia(targetVisualCanvas, pageRotate)
                            : targetVisualCanvas;

                        if (!shouldFlattenCoveredPage) {
                            defringeTransparentCanvas(mediaCanvas);
                        }

                        if (pageRotate) {
                            console.log(
                                "[exportPdf] page", i + 1,
                                "rotate=", pageRotate,
                                "visualCanvas=", targetVisualCanvas.width, "x", targetVisualCanvas.height,
                                "mediaCanvas=", mediaCanvas.width, "x", mediaCanvas.height,
                                "pageSize=", pdfW, "x", pdfH
                            );
                        }

                        const pngBytes = await canvasToPngBytes(mediaCanvas);
                        const embeddedImg = await mergedPdf.embedPng(pngBytes);
                        activePage.drawImage(embeddedImg, {
                            x: 0,
                            y: 0,
                            width: pdfW,
                            height: pdfH
                        });

                        if (shouldFlattenCoveredPage && formFont) {
                            embedUncoveredTextSpansOnPdfPage(activePage, container, wrapper, formFont, coverRects);
                        }
                    } catch (err) {
                        console.warn("Failed to embed layer on page", i, err);
                    }
                } finally {
                    if (pdfCanvas) pdfCanvas.style.visibility = "";
                    if (textLayer) textLayer.style.visibility = prevTextLayerVis;
                    formFields.forEach(f => { f.style.visibility = ""; });
                    stencils.forEach(s => { s.style.visibility = ""; });
                    handles.forEach(h => { h.style.display = ""; });
                    decorative.forEach((o, idx) => {
                        o.style.outline = originalOutlines[idx] || "";
                        if (originalMultiSelected[idx]) o.classList.add("multi-selected");
                        if (originalBorders.has(o)) o.style.border = originalBorders.get(o);
                        if (originalBlendModes.has(o)) o.style.mixBlendMode = originalBlendModes.get(o);
                        if (o.classList.contains("overlayImg")) {
                            const img = o.querySelector("img");
                            if (img && originalBlobSrcs.has(img)) {
                                img.src = originalBlobSrcs.get(img);
                            }
                        }
                    });
                }
            }

            // Invisible searchable text from Scan OCR (source pages of scans have none)
            if (typeof window.embedOcrSpansOnPdfPage === "function" && formFont) {
                const ocrN = window.embedOcrSpansOnPdfPage(activePage, container, wrapper, formFont);
                if (ocrN > 0) {
                    totalOcrSpans += ocrN;
                    console.log("[exportPdf] page", i + 1, "OCR spans embedded=", ocrN);
                }
            }

        }

        // 2) Form fields — CRITICAL:
        // pdf-lib copyPages leaves page Widget annots but getForm() is empty and
        // save/reload loses fillable fields. Always strip + re-embed from DOM shells.
        const wrapperList = Array.from(wrappers);
        const viewerForForms = viewerEl || document;

        const domShellCount = wrapperList.reduce(
            (n, w) => n + (w && w.querySelectorAll ? w.querySelectorAll(".formFieldOverlay").length : 0),
            0
        );

        if (!skipSyncNativeForms && typeof window.syncDesignerFormValuesFromNatives === "function") {
            try { window.syncDesignerFormValuesFromNatives(viewerForForms); } catch (e) {
                console.warn("[exportPdf] syncDesignerFormValuesFromNatives", e);
            }
        }

        let formJobs = typeof window.collectDesignerFormFieldsFromWrappers === "function"
            ? window.collectDesignerFormFieldsFromWrappers(wrapperList)
            : [];
        let designerCount = formJobs.reduce((n, j) => n + (j.fields ? j.fields.length : 0), 0);

        if (designerCount === 0 && typeof window.collectNativeFormFieldsFromWrappers === "function") {
            formJobs = window.collectNativeFormFieldsFromWrappers(wrapperList) || [];
            designerCount = formJobs.reduce((n, j) => n + (j.fields ? j.fields.length : 0), 0);
            if (designerCount > 0) {
                console.log("[exportPdf] native widget snapshot:", designerCount);
            }
        }

        console.log(
            "[exportPdf] form snapshot=", designerCount,
            "domShells=", domShellCount,
            "pages=", wrapperList.length
        );

        let stampedSignatures = 0;
        let acroEligible = 0;
        if (designerCount > 0 && window.embedAllFormFields) {
            if (!skipLoadingUi) {
                window.showLoading(`Writing form field(s)...`);
                await yieldToMain();
            }
            // burnSignedSignatures: ink+caption on page; signed field is NOT re-importable
            const emb = await window.embedAllFormFields(
                mergedPdf, wrapperList, formFont, formJobs,
                { burnSignedSignatures: true }
            );
            if (emb && typeof emb === "object") {
                totalFormFields = emb.widgets || 0;
                stampedSignatures = emb.stamped || 0;
                acroEligible = emb.acroEligible != null ? emb.acroEligible : totalFormFields;
            } else {
                totalFormFields = Number(emb) || 0;
                acroEligible = totalFormFields;
            }
            console.log(
                "[exportPdf] widgets written:", totalFormFields,
                "stamped signatures:", stampedSignatures,
                "acroEligible:", acroEligible
            );
        } else if (domShellCount > 0) {
            console.error(
                "[exportPdf] CRITICAL: DOM has", domShellCount,
                "formFieldOverlay shell(s) but snapshot count is 0 — collection failed"
            );
        } else {
            console.warn(
                "[exportPdf] no form shells to re-embed; copyPages AcroForm alone is NOT reliable"
            );
        }

        // Embed GA project schema (overlays + audit) so Save PDF still reloads
        // editably in this app — even though decorative layers are flattened.
        if (!returnBytesOnly) {
            try {
                window.showLoading("Embedding project state…");
                await yieldToMain();
                if (typeof window.syncDesignerFormValuesFromNatives === "function") {
                    try { window.syncDesignerFormValuesFromNatives(viewerForForms); } catch (_) { /* ignore */ }
                }
                const exportSchema = typeof window.collectProjectSchemaFromWrappers === "function"
                    ? await window.collectProjectSchemaFromWrappers(wrapperList, {
                        pdfName: defaultFileName,
                        purpose: "export-pdf"
                    })
                    : null;
                if (exportSchema && window.GaProjectState
                    && typeof window.GaProjectState.embedProjectStateInPdfDoc === "function") {
                    if (typeof window.logProjectAudit === "function") {
                        window.logProjectAudit("SAVE_PDF", {
                            pages: wrapperList.length,
                            formFields: totalFormFields,
                            stampedSignatures,
                            ocrSpans: totalOcrSpans,
                            flattened: true
                        });
                        if (typeof window.getProjectAuditForSave === "function") {
                            try {
                                exportSchema.audit = await window.getProjectAuditForSave();
                            } catch (_) { /* keep prior */ }
                        }
                    }
                    exportSchema.flattenedExport = true;
                    // Signed signatures are burned into page pixels — omit fillable shells
                    // so reopen does not stack a form field on top of the ink.
                    if (typeof window.stripBurnedSignedSignaturesFromSchema === "function") {
                        const n = window.stripBurnedSignedSignaturesFromSchema(exportSchema);
                        if (n) console.log("[exportPdf] omitted", n, "signed signature field(s) from schema");
                    }
                    const meta = await window.GaProjectState.embedProjectStateInPdfDoc(
                        mergedPdf,
                        exportSchema
                    );
                    console.log(
                        "[exportPdf] GAProject embedded gzipBytes=",
                        meta && meta.bytes,
                        "hash=", meta && meta.hash && meta.hash.slice(0, 12) + "…"
                    );
                }
            } catch (embErr) {
                console.warn("[exportPdf] project state embed failed (PDF still exported)", embErr);
            }
        }

        if (!skipLoadingUi) {
            window.showLoading("Finalizing PDF...");
            await yieldToMain();
        }

        let mergedBytes = await mergedPdf.save({
            updateFieldAppearances: true
        });

        // Verify AcroForm widgets only when we expected fillable fields (not stamp-only)
        let verifiedFields = -1;
        if (acroEligible > 0 || totalFormFields > 0) {
            try {
                const checkDoc = await PDFDocument.load(mergedBytes);
                verifiedFields = checkDoc.getForm().getFields().length;
                console.log("[exportPdf] verify reload getForm().getFields()=", verifiedFields);
            } catch (ve) {
                console.warn("[exportPdf] verify reload failed", ve);
            }
        }

        let wasEncrypted = false;
        if (exportPassword) {
            if (!skipLoadingUi) {
                window.showLoading("Encrypting PDF (keeping form fields)...");
                await yieldToMain();
            }
            mergedBytes = await window.encryptPdfBytes(mergedBytes, exportPassword);
            wasEncrypted = true;
        }

        if (returnBytesOnly) {
            return mergedBytes;
        }

        const finalBlob = new Blob([mergedBytes], { type: "application/pdf" });

        window.showLoading("Writing file...");
        await yieldToMain();
        await window.writeSaveDestination(dest, finalBlob);

        // Fail only if fillable widgets were expected and none verified.
        // Stamp-only exports (signed signatures, no other fields) are success.
        const embedFailed = acroEligible > 0 && (totalFormFields === 0 || verifiedFields === 0);
        const shouldAlert = totalFormFields > 0 || stampedSignatures > 0
            || wasEncrypted || embedFailed || domShellCount > 0;
        if (shouldAlert) {
            setTimeout(() => {
                let msg = "";
                if (embedFailed) {
                    msg = "Form fields could not be written into the PDF (wrote " +
                        totalFormFields + ", verified " + verifiedFields + ").\n\n" +
                        "Open the browser console (F12) and look for [embedAllFormFields] / [exportPdf] logs.";
                } else {
                    const parts = [];
                    if (totalFormFields > 0) {
                        parts.push(totalFormFields + " fillable form widget(s)");
                    }
                    if (stampedSignatures > 0) {
                        parts.push(stampedSignatures + " signed signature(s) burned into the page");
                    }
                    if (parts.length) {
                        msg = "Saved with " + parts.join(" and ") + ".\n\n";
                        if (totalFormFields > 0) {
                            msg += "Open the PDF in a PDF reader to fill remaining fields, then save a copy.";
                        }
                        if (stampedSignatures > 0) {
                            msg += (totalFormFields > 0 ? "\n\n" : "")
                                + "Signed form signatures are final on this export (not re-signable here). "
                                + "Use Save Project (.gapdf) if you still need to re-sign later.";
                        }
                    } else if (domShellCount > 0 && designerCount === 0) {
                        msg = "Form shells were visible in the editor but none were collected for export.\n\n" +
                            "Open F12 console for [exportPdf] CRITICAL logs.";
                    }
                }
                if (wasEncrypted) {
                    if (msg) msg += "\n\n";
                    msg += "This file is password-protected. A password is required to open it. " +
                        "The password is not stored by GA PDF Editor and cannot be recovered if forgotten.";
                }
                window.customAlert(
                    msg || "PDF saved.",
                    embedFailed ? "⚠ Export problem"
                        : (totalFormFields > 0 || stampedSignatures > 0 || wasEncrypted ? "✅ PDF ready" : "⚠ PDF saved")
                );
            }, 200);
        }
    };

    let resultBytes = null;
    try {
        if (!skipCaptureSafeWrapper && window.withCaptureSafeAppearance) {
            resultBytes = await window.withCaptureSafeAppearance(runExport);
        } else {
            resultBytes = await runExport();
        }
    } catch (err) {
        console.error("exportPdf failed:", err);
        if (!skipLoadingUi) window.hideLoading();
        if (returnBytesOnly) throw err;
        await window.customAlert("An error occurred while exporting the PDF.");
        return;
    }

    if (!returnBytesOnly && !skipLoadingUi) window.hideLoading();
    return returnBytesOnly ? resultBytes : undefined;
};

function sanitizeFilenameSegment(str) {
    return String(str || "")
        .replace(/[\\/:*?"<>|]+/g, "")
        .replace(/\s+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 40);
}

/**
 * Parse a 1-based page range string like "1, 3-5, 8" into sorted 0-based indices.
 */
window.parsePageRangeSpec = function(input, totalPages) {
    const total = Math.max(0, parseInt(totalPages, 10) || 0);
    if (!total || !input) return [];
    const out = new Set();
    String(input).split(",").forEach((part) => {
        const token = part.trim();
        if (!token) return;
        const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
        if (rangeMatch) {
            let a = parseInt(rangeMatch[1], 10);
            let b = parseInt(rangeMatch[2], 10);
            if (!Number.isFinite(a) || !Number.isFinite(b)) return;
            if (a > b) { const t = a; a = b; b = t; }
            a = Math.max(1, Math.min(total, a));
            b = Math.max(1, Math.min(total, b));
            for (let p = a; p <= b; p++) out.add(p - 1);
            return;
        }
        const single = parseInt(token, 10);
        if (Number.isFinite(single) && single >= 1 && single <= total) {
            out.add(single - 1);
        }
    });
    return Array.from(out).sort((a, b) => a - b);
};

/**
 * Format sorted 0-based page indices into a compact 1-based range string.
 */
window.formatPageRangeSpec = function(indices) {
    if (!Array.isArray(indices) || !indices.length) return "";
    const sorted = Array.from(new Set(indices.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n >= 0))).sort((a, b) => a - b);
    if (!sorted.length) return "";
    const ranges = [];
    let start = sorted[0];
    let prev = sorted[0];
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] === prev + 1) {
            prev = sorted[i];
        } else {
            ranges.push(start === prev ? String(start + 1) : `${start + 1}-${prev + 1}`);
            start = sorted[i];
            prev = sorted[i];
        }
    }
    ranges.push(start === prev ? String(start + 1) : `${start + 1}-${prev + 1}`);
    return ranges.join(", ");
};

/**
 * Export selected (or all) pages as individual standalone PDF files.
 * Supports folder output (showDirectoryPicker), ZIP archive (JSZip), or single PDF file.
 */
window.exportIndividualPagesPdf = async function(opts = {}) {
    if (window.isAppBusy && window.isAppBusy()) {
        return window.customAlert(
            "Please wait for the current operation to finish before exporting.",
            "⏳ Still working"
        );
    }

    const viewerEl = (APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
    const allWrappers = Array.from(viewerEl ? viewerEl.querySelectorAll(".pageWrapper") : document.querySelectorAll(".pageWrapper"));
    if (!allWrappers.length) return window.customAlert("No PDF pages found.");

    const rawIndices = Array.isArray(opts.indices) && opts.indices.length
        ? opts.indices
        : allWrappers.map((_, idx) => idx);
    const targetIndices = Array.from(new Set(rawIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < allWrappers.length)))
        .sort((a, b) => a - b);
    if (!targetIndices.length) return window.customAlert("Select at least one page to export.");

    const selectedWrappers = targetIndices.map((idx) => allWrappers[idx]);
    const hasAnyDecorative = selectedWrappers.some((w) =>
        w && w.querySelector && w.querySelector(".textOverlay, .shapeOverlay, .overlayImg")
    );
    if (hasAnyDecorative && !window.html2canvas) {
        return window.customAlert("Error: html2canvas is not loaded. Please check your index.html scripts.");
    }

    let outputMode = opts.outputMode || "zip";
    if (outputMode === "single" && targetIndices.length !== 1) outputMode = "zip";
    if (outputMode === "zip" && typeof window.JSZip !== "function") {
        return window.customAlert("ZIP export is unavailable (JSZip did not load).");
    }

    const exportScale = parseFloat(opts.exportScale) || 2;
    const flattenCoveredText = opts.flattenCoveredText !== false;
    const password = opts.password ? String(opts.password) : "";
    if (password && typeof window.QpdfModule !== "function" && typeof window.Module !== "function" && !window._qpdfInstance) {
        return window.customAlert("Password protection is unavailable: the encryption module (qpdf) did not load.");
    }

    const basePrefix = sanitizeFilenameSegment(opts.prefix || stripPdfBaseName(window.currentPdfName)) || "Document";
    if (outputMode === "combine") {
        return window.exportPdf({
            wrappers: selectedWrappers,
            exportScale,
            flattenCoveredText,
            password,
            defaultFileName: `${basePrefix}_extracted.pdf`
        });
    }
    const padWidth = Math.max(2, String(allWrappers.length).length);
    const usedNames = new Set();

    const fileEntries = targetIndices.map((idx) => {
        const wrapper = allWrappers[idx];
        const pageNum = idx + 1;
        let stem = `${basePrefix}_page_${String(pageNum).padStart(padWidth, "0")}`;
        if (wrapper.dataset && wrapper.dataset.customPageName === "1" && wrapper.dataset.pageName) {
            const rawLabel = wrapper.dataset.pageName.trim();
            if (rawLabel && rawLabel.toLowerCase() !== `page ${pageNum}`) {
                const seg = sanitizeFilenameSegment(rawLabel);
                if (seg) stem += `_${seg}`;
            }
        }
        let candidate = `${stem}.pdf`;
        let dup = 2;
        while (usedNames.has(candidate.toLowerCase())) {
            candidate = `${stem}_${dup++}.pdf`;
        }
        usedNames.add(candidate.toLowerCase());
        return { idx, pageNum, wrapper, fileName: candidate };
    });

    // Acquire save destination while user gesture is active
    let dirHandle = null;
    let singleOrZipDest = null;
    if (outputMode === "folder") {
        if (typeof window.showDirectoryPicker !== "function") {
            outputMode = "zip";
        } else {
            try {
                dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
            } catch (err) {
                if (err && err.name === "AbortError") return;
                console.warn("showDirectoryPicker failed, falling back to ZIP:", err);
                outputMode = "zip";
            }
        }
    }

    if (outputMode === "zip") {
        if (typeof window.JSZip !== "function") {
            return window.customAlert("ZIP export is unavailable (JSZip did not load).");
        }
        singleOrZipDest = await window.acquireSaveDestination({
            defaultFileName: `${basePrefix}_pages.zip`,
            description: "ZIP Archive (Individual PDFs)",
            accept: { "application/zip": [".zip"] },
            extension: ".zip",
            filterName: "ZIP Archive",
            filterExtensions: ["zip"],
            modalTitle: "🗜️ Save Individual PDFs (ZIP)"
        });
        if (!singleOrZipDest) return;
    } else if (outputMode === "single") {
        singleOrZipDest = await window.acquireSaveDestination({
            defaultFileName: fileEntries[0].fileName,
            description: "PDF Document",
            accept: { "application/pdf": [".pdf"] },
            extension: ".pdf",
            filterName: "PDF Document",
            filterExtensions: ["pdf"],
            modalTitle: "📄 Save Page as PDF"
        });
        if (!singleOrZipDest) return;
    }

    const runBatch = async () => {
        if (typeof window.syncDesignerFormValuesFromNatives === "function") {
            try { window.syncDesignerFormValuesFromNatives(viewerEl || document); } catch (_) { /* ignore */ }
        }
        const sharedSourceDocs = {};
        const zip = outputMode === "zip" ? new window.JSZip() : null;

        for (let k = 0; k < fileEntries.length; k++) {
            const entry = fileEntries[k];
            window.showLoading(`Exporting page ${k + 1} of ${fileEntries.length} (Page ${entry.pageNum})…`);
            await yieldToMain();

            const bytes = await window.exportPdf({
                wrappers: [entry.wrapper],
                exportScale,
                flattenCoveredText,
                password,
                returnBytesOnly: true,
                skipLoadingUi: true,
                skipCaptureSafeWrapper: true,
                skipSyncNativeForms: true,
                sharedSourceDocs
            });

            if (outputMode === "folder" && dirHandle) {
                const fh = await dirHandle.getFileHandle(entry.fileName, { create: true });
                const writable = await fh.createWritable();
                try {
                    await writable.write(new Blob([bytes], { type: "application/pdf" }));
                } finally {
                    await writable.close();
                }
            } else if (outputMode === "zip" && zip) {
                zip.file(entry.fileName, bytes);
            } else if (outputMode === "single" && singleOrZipDest) {
                await window.writeSaveDestination(singleOrZipDest, new Blob([bytes], { type: "application/pdf" }));
            }
        }

        if (outputMode === "zip" && zip && singleOrZipDest) {
            window.showLoading("Building ZIP archive…");
            await yieldToMain();
            const zipBlob = await zip.generateAsync({ type: "blob", compression: "STORE" });
            await window.writeSaveDestination(singleOrZipDest, zipBlob);
        }
    };

    try {
        if (window.withCaptureSafeAppearance) {
            await window.withCaptureSafeAppearance(runBatch);
        } else {
            await runBatch();
        }
        window.hideLoading();
        const noun = fileEntries.length === 1 ? "1 PDF file" : `${fileEntries.length} individual PDFs`;
        const where = outputMode === "folder"
            ? "to the selected folder"
            : (outputMode === "zip" ? "into the ZIP archive" : "");
        await window.customAlert(`Saved ${noun}${where ? " " + where : ""}.`, "✅ Export Complete");
    } catch (err) {
        window.hideLoading();
        console.error("exportIndividualPagesPdf failed:", err);
        await window.customAlert("An error occurred while exporting individual PDFs.");
    }
};

window.openSplitPagesModal = function(opts = {}) {
    const viewerEl = (APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
    const wrappers = Array.from(viewerEl ? viewerEl.querySelectorAll(".pageWrapper") : document.querySelectorAll(".pageWrapper"));
    if (!wrappers.length) {
        window.customAlert("No PDF pages found.");
        return;
    }

    const modal = document.getElementById("splitPagesModal");
    if (!modal) return;

    const modeAllRadio = document.getElementById("splitModeAll");
    const modeSelRadio = document.getElementById("splitModeSelected");
    const rangeInput = document.getElementById("splitPageRangeInput");
    const selectAllBtn = document.getElementById("splitSelectAllBtn");
    const selectNoneBtn = document.getElementById("splitSelectNoneBtn");
    const listEl = document.getElementById("splitPagesList");
    const prefixInput = document.getElementById("splitPrefixInput");
    const folderRadio = document.getElementById("splitOutputFolder");
    const folderLabel = document.getElementById("splitOutputFolderLabel");
    const zipRadio = document.getElementById("splitOutputZip");
    const combineRadio = document.getElementById("splitOutputCombine");
    const hintEl = document.getElementById("splitOutputHint");
    const flattenChk = document.getElementById("splitFlattenCoveredText");
    const confirmBtn = document.getElementById("splitPagesConfirmBtn");
    const cancelBtn = document.getElementById("splitPagesCancelBtn");

    const selectedSet = new Set();
    const sidebarSel = (window.APP && APP.selectedPages) ? APP.selectedPages : null;
    const preselectedIndices = [];
    wrappers.forEach((w, i) => {
        if (sidebarSel && sidebarSel.has(w)) preselectedIndices.push(i);
    });

    let initialMode = opts.mode;
    if (!initialMode) {
        initialMode = preselectedIndices.length > 0 ? "selected" : "all";
    }
    if (initialMode === "all") {
        wrappers.forEach((_, i) => selectedSet.add(i));
    } else if (preselectedIndices.length > 0) {
        preselectedIndices.forEach((i) => selectedSet.add(i));
    } else {
        wrappers.forEach((_, i) => selectedSet.add(i));
    }

    if (modeAllRadio) modeAllRadio.checked = initialMode === "all";
    if (modeSelRadio) modeSelRadio.checked = initialMode !== "all";
    if (prefixInput) prefixInput.value = stripPdfBaseName(window.currentPdfName);

    const canPickFolder = typeof window.showDirectoryPicker === "function" && window.isSecureContext;
    if (folderRadio) folderRadio.disabled = !canPickFolder;
    if (folderLabel) folderLabel.style.opacity = canPickFolder ? "1" : "0.5";
    if (hintEl) {
        if (!canPickFolder) {
            hintEl.style.display = "block";
            hintEl.textContent = "Folder picker requires a Chromium HTTPS/desktop context; ZIP archive is used here.";
        } else {
            hintEl.style.display = "none";
        }
    }
    if (canPickFolder && folderRadio) folderRadio.checked = true;
    else if (zipRadio) zipRadio.checked = true;

    const syncSidebarFromSet = () => {
        if (!window.APP) return;
        const nextSel = new WeakSet();
        selectedSet.forEach((idx) => {
            if (wrappers[idx]) nextSel.add(wrappers[idx]);
        });
        window.APP.selectedPages = nextSel;
        if (typeof window.updateSelectedPagesUI === "function") {
            window.updateSelectedPagesUI();
        }
    };

    const syncModalControls = (optsSync = {}) => {
        const activeIndices = modeAllRadio && modeAllRadio.checked
            ? wrappers.map((_, i) => i)
            : Array.from(selectedSet).sort((a, b) => a - b);

        if (listEl) {
            listEl.querySelectorAll(".split-page-chip").forEach((chip, i) => {
                const checked = selectedSet.has(i);
                chip.classList.toggle("is-checked", checked);
                const cb = chip.querySelector("input");
                if (cb) cb.checked = checked;
            });
            listEl.style.opacity = (modeAllRadio && modeAllRadio.checked) ? "0.65" : "1";
        }

        if (!optsSync.skipRangeText && rangeInput) {
            rangeInput.value = window.formatPageRangeSpec(Array.from(selectedSet));
        }

        const count = activeIndices.length;
        if (confirmBtn) {
            confirmBtn.disabled = count === 0;
            if (combineRadio && combineRadio.checked) {
                confirmBtn.textContent = count === 1 ? "Save 1 PDF" : `Save Combined PDF (${count} pp.)`;
            } else {
                confirmBtn.textContent = count === 1 ? "Save 1 PDF" : `Save ${count} PDFs`;
            }
        }
    };

    if (listEl) {
        listEl.innerHTML = "";
        wrappers.forEach((w, i) => {
            const chip = document.createElement("label");
            chip.className = "split-page-chip";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = selectedSet.has(i);
            const rawName = (w.dataset && w.dataset.customPageName === "1" && w.dataset.pageName) ? w.dataset.pageName.trim() : "";
            const labelText = rawName && rawName.toLowerCase() !== `page ${i + 1}`
                ? `${i + 1} · ${rawName}`
                : `Page ${i + 1}`;
            const span = document.createElement("span");
            span.textContent = labelText;
            span.title = labelText;
            cb.addEventListener("change", () => {
                if (modeAllRadio && modeAllRadio.checked && modeSelRadio) {
                    modeSelRadio.checked = true;
                }
                if (cb.checked) selectedSet.add(i);
                else selectedSet.delete(i);
                syncSidebarFromSet();
                syncModalControls();
            });
            chip.append(cb, span);
            listEl.appendChild(chip);
        });
    }

    syncModalControls();
    modal.style.left = "";
    modal.style.top = "";
    modal.style.width = "";
    modal.style.transform = "";
    modal.style.display = "flex";

    const cleanup = () => {
        if (modeAllRadio) modeAllRadio.onchange = null;
        if (modeSelRadio) modeSelRadio.onchange = null;
        if (rangeInput) rangeInput.oninput = null;
        if (selectAllBtn) selectAllBtn.onclick = null;
        if (selectNoneBtn) selectNoneBtn.onclick = null;
        if (cancelBtn) cancelBtn.onclick = null;
        if (confirmBtn) confirmBtn.onclick = null;
    };

    if (modeAllRadio) {
        modeAllRadio.onchange = () => {
            if (modeAllRadio.checked) {
                wrappers.forEach((_, i) => selectedSet.add(i));
            }
            syncModalControls();
        };
    }
    if (modeSelRadio) {
        modeSelRadio.onchange = () => syncModalControls();
    }
    if (folderRadio) folderRadio.onchange = () => syncModalControls();
    if (zipRadio) zipRadio.onchange = () => syncModalControls();
    if (combineRadio) combineRadio.onchange = () => syncModalControls();
    if (rangeInput) {
        rangeInput.oninput = () => {
            if (modeAllRadio && modeAllRadio.checked && modeSelRadio) {
                modeSelRadio.checked = true;
            }
            const parsed = window.parsePageRangeSpec(rangeInput.value, wrappers.length);
            selectedSet.clear();
            parsed.forEach((i) => selectedSet.add(i));
            syncSidebarFromSet();
            syncModalControls({ skipRangeText: true });
        };
    }
    if (selectAllBtn) {
        selectAllBtn.onclick = () => {
            wrappers.forEach((_, i) => selectedSet.add(i));
            if (modeSelRadio) modeSelRadio.checked = true;
            syncSidebarFromSet();
            syncModalControls();
        };
    }
    if (selectNoneBtn) {
        selectNoneBtn.onclick = () => {
            selectedSet.clear();
            if (modeSelRadio) modeSelRadio.checked = true;
            syncSidebarFromSet();
            syncModalControls();
        };
    }
    if (cancelBtn) {
        cancelBtn.onclick = () => {
            modal.style.display = "none";
            cleanup();
        };
    }
    if (confirmBtn) {
        confirmBtn.onclick = () => {
            const indices = (modeAllRadio && modeAllRadio.checked)
                ? wrappers.map((_, i) => i)
                : Array.from(selectedSet).sort((a, b) => a - b);
            if (!indices.length) {
                window.customAlert("Select at least one page to export.");
                return;
            }
            const outMode = (combineRadio && combineRadio.checked)
                ? "combine"
                : ((folderRadio && folderRadio.checked && !folderRadio.disabled) ? "folder" : "zip");
            const prefix = prefixInput ? prefixInput.value : "";
            const flattenCoveredText = !flattenChk || flattenChk.checked;

            modal.style.display = "none";
            cleanup();

            window.exportIndividualPagesPdf({
                indices,
                prefix,
                outputMode: outMode,
                flattenCoveredText
            });
        };
    }
};

/**
 * Resolve a schema page entry to a live .pageWrapper (multi-strategy).
 * Avoids false "page missing" when pageId drifted or pageIndex is string/out of sync.
 */
window.resolveProjectPageWrapper = function(pageData, wrappersArr, scopeRoot) {
    if (!pageData || !wrappersArr || !wrappersArr.length) return null;
    const root = scopeRoot || document;

    // 1) pageIndex (0-based; accept numeric strings)
    const idx = pageData.pageIndex;
    if (idx !== undefined && idx !== null && idx !== "") {
        const i = parseInt(idx, 10);
        if (!Number.isNaN(i) && i >= 0 && i < wrappersArr.length) {
            return wrappersArr[i];
        }
    }

    // 2) exact pageId
    if (pageData.pageId) {
        const hit = wrappersArr.find((w) => w.dataset && w.dataset.pageId === String(pageData.pageId));
        if (hit) return hit;
        try {
            const q = root.querySelector(`.pageWrapper[data-page-id="${CSS.escape ? CSS.escape(String(pageData.pageId)) : String(pageData.pageId).replace(/"/g, '\\"')}"]`);
            if (q && wrappersArr.includes(q)) return q;
        } catch (_) { /* ignore */ }
    }

    // 3) original page number
    const orig = pageData.originalPageNum != null
        ? parseInt(pageData.originalPageNum, 10)
        : (pageData.pageId && /_page_(\d+)$/.test(String(pageData.pageId))
            ? parseInt(RegExp.$1, 10)
            : NaN);
    if (!Number.isNaN(orig)) {
        const hit = wrappersArr.find((w) => parseInt(w.dataset.originalPageNum, 10) === orig);
        if (hit) return hit;
    }

    // 4) single-page document: always map to the only wrapper
    if (wrappersArr.length === 1) return wrappersArr[0];

    return null;
};

// --- STEP 2: THE DESERIALIZER ---
window.applyProjectData = function(schema, rootViewer) {
    let totalApplied = 0; let missingPages = 0;
    
    const viewerEl = rootViewer
        || (APP.DOM && APP.DOM.viewer)
        || document.getElementById("viewer");
    const allWrappers = Array.from(
        viewerEl
            ? viewerEl.querySelectorAll(".pageWrapper")
            : document.querySelectorAll(".pageWrapper")
    );

    if (typeof window.loadProjectAudit === "function") {
        window.loadProjectAudit(schema);
    }

    // Project saved after form import/delete — mark managed so further exports strip natives
    if (schema && schema.formFieldsManaged && typeof window.markFormFieldsManaged === "function") {
        window.markFormFieldsManaged(viewerEl || undefined);
    }

    const pages = Array.isArray(schema && schema.pages) ? schema.pages : [];

    pages.forEach((pageData) => {
        if (!pageData) return;

        const targetWrapper = window.resolveProjectPageWrapper(pageData, allWrappers, viewerEl || document);

        // Empty page records with no overlays — never treat as "missing"
        const overlayCount = Array.isArray(pageData.overlays) ? pageData.overlays.length : 0;
        if (!targetWrapper) {
            if (overlayCount > 0) missingPages++;
            return;
        }

        const container = targetWrapper.querySelector(".pageContainer");
        if (!container) {
            if (overlayCount > 0) missingPages++;
            return;
        }

        // Restore optional page labels
        if (pageData.pageName) targetWrapper.dataset.pageName = pageData.pageName;
        if (pageData.hoverTitle) targetWrapper.dataset.hoverTitle = pageData.hoverTitle;

        const skipBurnedDecor = !!(schema && schema.flattenedExport);
        (pageData.overlays || []).forEach(obj => {
            if (!obj) return;

            // Save PDF burns text/shapes/images into page pixels — do not re-spawn them
            // (would double-draw). Remaining form fields stay interactive and are re-applied.
            if (skipBurnedDecor && obj.type !== "formField") return;

            // Signed form signatures were burned on Export PDF and stripped from schema;
            // if an older export still has them, skip so we do not stack over ink.
            if (skipBurnedDecor && obj.type === "formField" && obj.fieldType === "signature"
                && typeof window.isFormSignatureFieldSigned === "function"
                && window.isFormSignatureFieldSigned(obj)) {
                return;
            }

            // Skip only if this id already exists in THIS viewer (not another tab).
            // document.getElementById caused intermittent multi-tab / stale-DOM skips.
            if (obj.id) {
                const esc = (window.CSS && CSS.escape)
                    ? CSS.escape(String(obj.id))
                    : String(obj.id).replace(/(["\\])/g, "\\$1");
                let existsHere = false;
                try {
                    existsHere = !!(viewerEl
                        ? viewerEl.querySelector("#" + esc)
                        : document.getElementById(obj.id));
                } catch (_) {
                    existsHere = !!(viewerEl
                        ? viewerEl.querySelector(`[id="${String(obj.id).replace(/"/g, '\\"')}"]`)
                        : document.getElementById(obj.id));
                }
                if (existsHere) {
                    totalApplied++;
                    return;
                }
            }

            const el = document.createElement("div");
            el.style.left = obj.x + "px"; el.style.top = obj.y + "px";
            el.style.width = obj.w === "max-content" ? "max-content" : obj.w + "px";
            el.style.height = obj.h === "auto" ? "auto" : obj.h + "px";
            el.id = obj.id;
            if (obj.zIndex != null && Number.isFinite(Number(obj.zIndex))) {
                el.style.zIndex = String(Math.round(Number(obj.zIndex)));
            }

            if (obj.type === "formField") {
                if (window.restoreFormFieldOverlay) {
                    window.restoreFormFieldOverlay(container, obj);
                    totalApplied++;
                }
                return;
            }
            else if (obj.type === "text") {
                el.className = "textOverlay";
                el.style.fontFamily = obj.styles.fontFamily;
                el.style.fontSize = obj.styles.fontSize + "px"; 
                el.style.color = obj.styles.color; 
                el.style.fontWeight = obj.styles.fontWeight; 
                el.style.lineHeight = obj.styles.lineHeight;
                el.style.backgroundColor = obj.styles.backgroundColor || "transparent"; 
                el.style.border = obj.styles.border || "none";

                if (obj.styles.transform) el.style.transform = obj.styles.transform;
                if (window.syncOverlayChrome) window.syncOverlayChrome(el);

                if (obj.styles.minWidth) el.style.minWidth = obj.styles.minWidth;
                if (obj.styles.minHeight) el.style.minHeight = obj.styles.minHeight;
                if (obj.styles.boxSizing) el.style.boxSizing = obj.styles.boxSizing;
                if (obj.styles.display) el.style.display = obj.styles.display;
                if (obj.styles.paddingRight) el.style.paddingRight = obj.styles.paddingRight;

                const textContent = document.createElement("div"); 
                textContent.className = "textContent"; 
                textContent.contentEditable = "true";
                textContent.innerHTML = window.sanitizeHTML(obj.content); 
                textContent.style.width = "100%"; 
                textContent.style.outline = "none"; 
                
                textContent.style.textAlign = obj.styles.textAlign || "left";
                if (obj.styles.textAlignLast) textContent.style.textAlignLast = obj.styles.textAlignLast;
                if (obj.styles.whiteSpace) textContent.style.whiteSpace = obj.styles.whiteSpace;
                if (obj.styles.overflowWrap) textContent.style.overflowWrap = obj.styles.overflowWrap;
                
                const controls = document.createElement("div"); 
                controls.className = "textControls"; 
                controls.addEventListener("mousedown", e => e.stopPropagation());
                
                const toolbarObj = window.createRichTextToolbar(textContent, el); 
                controls.appendChild(toolbarObj.element);
                toolbarObj.sync(obj.styles.fontFamily, obj.styles.fontSize, obj.styles.color, obj.styles.fontWeight, obj.styles.lineHeight);

                const dragHandle = document.createElement("div"); 
                dragHandle.className = "textDragHandle"; 
                dragHandle.innerHTML = "⠿";
                
                // ✨ THE FIX: Add the Rotate Handle
                const rotateHandle = document.createElement("div"); 
                rotateHandle.className = "rotateHandle"; 
                rotateHandle.innerHTML = "&#8635;"; 
                rotateHandle.style.cursor = "grab";
                
                const resizeHandle = document.createElement("div"); 
                resizeHandle.className = "resizeHandle";
                
                const deleteHandle = window.createDeleteHandle(el);
                
                // ✨ THE FIX: Append rotateHandle to the text overlay
                if (obj.dataset && obj.dataset.pageDecoration) {
                    el.dataset.pageDecoration = obj.dataset.pageDecoration;
                }
                el.append(controls, dragHandle, rotateHandle, deleteHandle, textContent, resizeHandle);
                window.makeDraggable(el, resizeHandle, dragHandle);
            } 
            else if (obj.type === "image") {
                el.className = "overlayImg";
                if (obj.dataset && obj.dataset.pageDecoration) {
                    el.dataset.pageDecoration = obj.dataset.pageDecoration;
                }
                const img = document.createElement("img"); img.src = obj.src; img.style.width = "100%"; img.style.height = "100%"; img.style.pointerEvents = "none";
                
                if (obj.styles && obj.styles.transform) el.style.transform = obj.styles.transform;
                if (window.syncOverlayChrome) window.syncOverlayChrome(el);

                const dragHandle = document.createElement("div"); dragHandle.className = "textDragHandle"; dragHandle.innerHTML = "⠿";
                
                const rotateHandle = document.createElement("div"); rotateHandle.className = "rotateHandle"; rotateHandle.innerHTML = "&#8635;"; rotateHandle.style.cursor = "grab";
                
                const resizeHandle = document.createElement("div"); resizeHandle.className = "resizeHandle"; const deleteHandle = window.createDeleteHandle(el);
                
                el.append(img, dragHandle, rotateHandle, resizeHandle, deleteHandle); window.makeDraggable(el, resizeHandle, dragHandle);
            } 
            else if (obj.type === "table") {
                el.className = "shapeOverlay shape-table";
                Object.assign(el.dataset, obj.dataset);
                window.renderTableGrid(el);
                window.buildTableControls(el);
                
                if (obj.styles && obj.styles.transform) el.style.transform = obj.styles.transform;
                if (window.syncOverlayChrome) window.syncOverlayChrome(el);

                const dragHandle = document.createElement("div"); dragHandle.className = "textDragHandle"; dragHandle.innerHTML = "⠿";
                
                const rotateHandle = document.createElement("div"); rotateHandle.className = "rotateHandle"; rotateHandle.innerHTML = "&#8635;"; rotateHandle.style.cursor = "grab";
                
                const deleteHandle = window.createDeleteHandle(el);
                
                el.append(dragHandle, rotateHandle, deleteHandle); window.makeDraggable(el, null, dragHandle);
            }
            else if (obj.type === "shape") {
                const shapeKind = obj.shapeClass || "rect";
                el.className = `shapeOverlay shape-${shapeKind}`;
                if (obj.dataset) Object.assign(el.dataset, obj.dataset);
                if (el.dataset.erase === "1") {
                    el.classList.add("shape-erase");
                    el.style.backgroundColor = obj.styles.backgroundColor || "#ffffff";
                    el.style.border = "none";
                    el.style.borderRadius = "0px";
                    el.style.zIndex = "5";
                } else {
                    if (el.dataset.highlight === "1") {
                        el.classList.add("shape-highlight");
                    }
                    el.style.backgroundColor = obj.styles.backgroundColor; el.style.border = obj.styles.border; el.style.borderRadius = obj.styles.borderRadius;
                    if (obj.styles.mixBlendMode) {
                        el.style.mixBlendMode = obj.styles.mixBlendMode;
                    } else if (el.dataset.highlight === "1") {
                        el.style.mixBlendMode = "multiply";
                    }
                    if (shapeKind === "circle") el.style.borderRadius = el.style.borderRadius || "50%";
                    if (obj.styles.transform) el.style.transform = obj.styles.transform;
                    if (obj.styles.transformOrigin) el.style.transformOrigin = obj.styles.transformOrigin;
                    if (window.syncOverlayChrome) window.syncOverlayChrome(el);
                    if (shapeKind === "arrow" && typeof window.renderArrowSvg === "function") {
                        window.renderArrowSvg(el);
                    } else if (shapeKind === "ink" && typeof window.renderInkSvg === "function") {
                        window.renderInkSvg(el);
                    }
                    window.buildShapeControls(el, shapeKind);

                    if (!el.querySelector(".textDragHandle")) {
                        const dragHandle = document.createElement("div"); dragHandle.className = "textDragHandle"; dragHandle.innerHTML = "⠿";
                        el.appendChild(dragHandle);
                    }
                    if (!el.querySelector(".rotateHandle")) {
                        const rotateHandle = document.createElement("div"); rotateHandle.className = "rotateHandle"; rotateHandle.innerHTML = "&#8635;"; rotateHandle.style.cursor = "grab";
                        el.appendChild(rotateHandle);
                    }
                    if (!el.querySelector(".resizeHandle")) {
                        const resizeHandle = document.createElement("div"); resizeHandle.className = "resizeHandle";
                        el.appendChild(resizeHandle);
                    }
                    if (!el.querySelector(".deleteHandle")) {
                        el.appendChild(window.createDeleteHandle(el));
                    }
                    window.makeDraggable(el, el.querySelector(".resizeHandle"), el.querySelector(".textDragHandle"));
                }
            }

            container.appendChild(el);
            // Legacy saves without zIndex: place restored items on top in schema order
            // (no CREATE_NODE tape during bulk restore — use processor stack API directly)
            if ((obj.zIndex == null || !Number.isFinite(Number(obj.zIndex)))
                && !el.classList.contains("shape-erase")
                && window.GaProcessor && typeof window.GaProcessor.assignOverlayZIndex === "function") {
                window.GaProcessor.assignOverlayZIndex(el, container);
            }
            totalApplied++;
        });

        if (Array.isArray(pageData.ocrSpans) && pageData.ocrSpans.length
            && typeof window.restoreOcrSpansToContainer === "function") {
            const restoredOcr = window.restoreOcrSpansToContainer(container, pageData.ocrSpans, {
                skipIfTextPresent: !!(schema && schema.flattenedExport)
            });
            if (restoredOcr) totalApplied += restoredOcr;
        }
    });

    if (totalApplied > 0 && window.GaProcessor) {
        // Snapshot all applied overlay nodes as a compound CREATE tape
        const steps = [];
        schema.pages.forEach((p) => {
            (p.overlays || []).forEach((o) => {
                const target = o.id ? document.getElementById(o.id) : null;
                if (target && target.isConnected) {
                    steps.push(window.GaProcessor.build.createNode(target, "Restore overlay"));
                }
            });
        });
        if (steps.length) {
            window.GaProcessor.commit(
                window.GaProcessor.build.compound(steps, "Loaded Save State")
            );
        }
    }

    // Post-restore: hide native AcroForm widgets that have designer twins
    // (otherwise original PDF positions reappear next to moved shells)
    if (typeof window.scheduleSuppressNativesForDesignerTwins === "function") {
        window.scheduleSuppressNativesForDesignerTwins(viewerEl || undefined);
    } else if (typeof window.suppressNativesForDesignerTwins === "function") {
        window.suppressNativesForDesignerTwins(viewerEl || undefined);
    }

    // Only warn when overlays were expected but their host pages are truly absent
    if (missingPages > 0 && totalApplied === 0 && allWrappers.length === 0) {
        window.customAlert(
            `Could not restore project overlays — no pages are loaded in the viewer.`,
            "⚠️ Restore incomplete"
        );
    } else if (missingPages > 0 && totalApplied > 0) {
        window.customAlert(
            `Loaded ${totalApplied} edit(s), but ${missingPages} page(s) from the save file could not be matched to the current document.`,
            "⚠️ Partial restore"
        );
    } else if (missingPages > 0 && totalApplied === 0 && allWrappers.length > 0) {
        // Pages are on screen; schema page keys just didn't match — quiet skip (no scary false alarm)
        console.info(
            "[applyProjectData] page key mismatch but viewer has",
            allWrappers.length,
            "page(s); restored",
            totalApplied,
            "overlay(s). missingPageRecords=",
            missingPages
        );
    }

    if (typeof window.syncPageThumbnails === "function") window.syncPageThumbnails();
    window.historyEngine.savePoint = window.historyEngine.undoStack.length;
};

const projectInput = document.getElementById("projectInput");
const pendingModal = document.getElementById("pendingProjectModal");
const fileMenuSelect = document.getElementById("fileMenuSelect");

fileMenuSelect.addEventListener("change", async (e) => {
    const val = e.target.value;
    
    if (val === "open") {
        // Prefer showOpenFilePicker so we get FileSystemFileHandles for session restore
        if (typeof window.showOpenFilePicker === "function" && window.isSecureContext) {
            try {
                const handles = await window.showOpenFilePicker({
                    multiple: true,
                    types: [{
                        description: "PDF / Word / Excel / GA Project",
                        accept: {
                            "application/pdf": [".pdf"],
                            "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
                            "application/vnd.ms-excel.sheet.macroEnabled.12": [".xlsm"],
                            "application/vnd.ms-excel": [".xls"],
                            "text/csv": [".csv"],
                            "application/octet-stream": [".gapdf"]
                        }
                    }]
                });
                const items = [];
                for (const handle of handles) {
                    try {
                        const file = await handle.getFile();
                        items.push({ file, handle });
                    } catch (err) {
                        console.warn("open picker getFile failed", err);
                    }
                }
                if (items.length) {
                    // Always go through processPdfFiles so Append vs New Tab is offered
                    // when the active document already has pages (and multi-file choices).
                    await window.processPdfFiles(items.map((i) => i.file), false, {
                        handles: items.map((i) => i.handle)
                    });
                    e.target.value = "default";
                    return;
                }
            } catch (err) {
                if (err && err.name === "AbortError") {
                    e.target.value = "default";
                    return;
                }
                console.warn("showOpenFilePicker failed, falling back to <input>", err);
            }
        }
        document.getElementById("fileInput").click();
    } else if (val === "new_blank") {
        if (typeof window.createNewBlankDocument === "function") await window.createNewBlankDocument();
    } else if (val === "add_blank_page") {
        if (typeof window.addBlankPage === "function") await window.addBlankPage();
    } else if (val === "save_project") {
        window.exportProject(); 
    } else if (val === "save_pdf") {
        // ✨ Show the modal instead of exporting immediately
        document.getElementById("exportQualityModal").style.display = "flex";
    } else if (val === "save_individual_pdfs") {
        if (typeof window.openSplitPagesModal === "function") {
            window.openSplitPagesModal();
        }
    } else if (val === "optimize_pdf") {
        const optModal = document.getElementById("optimizePdfModal");
        if (optModal) optModal.style.display = "flex";
    } else if (val === "find_in_doc") {
        if (typeof window.openFindBar === "function") window.openFindBar();
    } else if (val === "page_decorations") {
        if (typeof window.openPageDecorationModal === "function") window.openPageDecorationModal();
    } else if (val === "load") {
        projectInput.click();
    } else if (val === "print") {
        window.printBtn();
    } else if (val === "close") {
        if (window.GaWorkspace && typeof window.GaWorkspace.closeActiveDocument === "function") {
            await window.GaWorkspace.closeActiveDocument();
        } else if (APP.DOM && APP.DOM.viewer) {
            // Classic single-doc: clear canvas
            const dirty = window.historyEngine
                && (historyEngine.undoStack.length || 0) !== (historyEngine.savePoint || 0);
            if (dirty && typeof window.customConfirm === "function") {
                const ok = await window.customConfirm(
                    "Close this document? Unsaved changes will be lost.",
                    "⚠️ Close"
                );
                if (!ok) {
                    e.target.value = "default";
                    return;
                }
            }
            APP.DOM.viewer.innerHTML = "";
            window.currentPdfName = "Untitled";
            if (window.historyEngine) {
                historyEngine.undoStack = [];
                historyEngine.redoStack = [];
                historyEngine.savePoint = 0;
            }
            if (typeof window.updateHistoryUI === "function") window.updateHistoryUI();
            if (window.GaWorkspace && typeof window.GaWorkspace.appTitleWithVersion === "function") {
                document.title = window.GaWorkspace.appTitleWithVersion();
            } else {
                const base = (window.gaConfig && window.gaConfig("appTitle", "GA PDF Editor")) || "GA PDF Editor";
                const raw = String((window.gaConfig && window.gaConfig("version", "")) || "");
                const m = raw.match(/^(\d+(?:\.\d+)*)/);
                document.title = m ? `${base} ${m[1]}` : base;
            }
        }
    } else if (val === "close_all") {
        if (window.GaWorkspace && typeof window.GaWorkspace.closeAllDocuments === "function") {
            await window.GaWorkspace.closeAllDocuments();
        } else if (window.GaWorkspace && typeof window.GaWorkspace.closeActiveDocument === "function") {
            await window.GaWorkspace.closeActiveDocument();
        }
    }
    
    e.target.value = "default";
});

// launchQueue consumer lives in workspace.js (keeps FileSystemFileHandle + multi-tab).
// combine-mode query is handled there / via processPdfFiles forceAppend.


document.getElementById("pendingProjectCancelBtn").addEventListener("click", () => { window.pendingProjectData = null; pendingModal.style.display = "none"; });
document.getElementById("pendingProjectOpenBtn").addEventListener("click", () => { document.getElementById("fileInput").click(); });
// Password fields show/hide on export modal
(function wireExportPasswordUi() {
    const enable = document.getElementById("exportPasswordEnable");
    const fields = document.getElementById("exportPasswordFields");
    if (!enable || !fields) return;
    enable.addEventListener("change", () => {
        fields.style.display = enable.checked ? "block" : "none";
        if (enable.checked) {
            const inp = document.getElementById("exportPasswordInput");
            if (inp) setTimeout(() => inp.focus(), 0);
        } else {
            const a = document.getElementById("exportPasswordInput");
            const b = document.getElementById("exportPasswordConfirm");
            if (a) a.value = "";
            if (b) b.value = "";
        }
    });
})();

document.getElementById("exportQualityCancelBtn").addEventListener("click", () => {
    document.getElementById("exportQualityModal").style.display = "none";
    const enable = document.getElementById("exportPasswordEnable");
    const a = document.getElementById("exportPasswordInput");
    const b = document.getElementById("exportPasswordConfirm");
    if (enable) enable.checked = false;
    if (a) a.value = "";
    if (b) b.value = "";
    const fields = document.getElementById("exportPasswordFields");
    if (fields) fields.style.display = "none";
});

document.getElementById("exportQualityConfirmBtn").addEventListener("click", () => {
    const qEl = document.getElementById("exportQualitySelect");
    const selectedScale = (qEl && parseFloat(qEl.value)) || 2;
    const flattenEl = document.getElementById("exportFlattenCoveredText");
    const flattenCoveredText = !flattenEl || flattenEl.checked;
    const enablePw = document.getElementById("exportPasswordEnable");
    const pwInput = document.getElementById("exportPasswordInput");
    const pwConfirm = document.getElementById("exportPasswordConfirm");

    let password = "";
    if (enablePw && enablePw.checked) {
        const p1 = (pwInput && pwInput.value) || "";
        const p2 = (pwConfirm && pwConfirm.value) || "";
        if (!p1) {
            window.customAlert("Enter a password, or uncheck password protection.");
            if (pwInput) pwInput.focus();
            return;
        }
        if (p1.length < 4) {
            window.customAlert("Use a password of at least 4 characters.");
            if (pwInput) pwInput.focus();
            return;
        }
        if (p1 !== p2) {
            window.customAlert("Passwords do not match.");
            if (pwConfirm) pwConfirm.focus();
            return;
        }
        password = p1;
    }

    document.getElementById("exportQualityModal").style.display = "none";
    // Clear password fields from the modal immediately (not stored elsewhere)
    if (pwInput) pwInput.value = "";
    if (pwConfirm) pwConfirm.value = "";
    if (enablePw) enablePw.checked = false;
    const fields = document.getElementById("exportPasswordFields");
    if (fields) fields.style.display = "none";

    // Fire immediately so showSaveFilePicker still has user activation
    window.exportPdf({ exportScale: selectedScale, password, flattenCoveredText });
});
