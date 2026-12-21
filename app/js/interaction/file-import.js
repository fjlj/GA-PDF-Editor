// ==========================================
// file-import.js: PDF LOADING & MODALS
// ==========================================

// --- Unified File Import Engine ---
window.pendingImportFiles = [];
/** Optional FileSystemFileHandle parallel to pendingImportFiles (same index). */
window.pendingImportHandles = [];
/**
 * Why the drop-choice modal is open:
 *  - "append"     → active doc has pages; choose Append vs New tab(s)
 *  - "empty-multi"→ empty canvas + multiple files; choose Combine vs each as tab
 */
window.pendingImportIntent = null;

/** OS path when the host/Tauri/Electron actually gave us one. Browsers never do for File → Open. */
window.fileSourcePath = function(file, explicit) {
    const ok = (v) => {
        const s = v == null ? "" : String(v);
        return (s.length > 2 && (s.indexOf("\\") !== -1 || s.indexOf("/") !== -1)) ? s : "";
    };
    return ok(explicit) || ok(file && file.path) || ok(file && file._sourcePath) || "";
};
window.stampFileSourcePath = function(file, path) {
    const p = window.fileSourcePath(null, path);
    if (file && p) {
        try { file._sourcePath = p; } catch (_) { /* File may be sealed */ }
    }
    return file;
};

function activePageCount() {
    if (window.GaWorkspace && typeof window.GaWorkspace.activePageCount === "function") {
        return window.GaWorkspace.activePageCount();
    }
    const viewer = (window.APP && APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
    return viewer ? viewer.querySelectorAll(".pageWrapper").length : 0;
}

function tabbedMode() {
    return !!(window.GaWorkspace && window.GaWorkspace.tabbed && window.GaWorkspace.tabbed());
}

function workspaceApi() {
    return window.GaWorkspace || null;
}

/**
 * Load one or more PDFs into the *active* tab (first replaces/fills empty, rest append).
 * @param {File[]} pdfFiles
 * @param {Array} handles
 */
async function loadFilesIntoActiveTab(pdfFiles, handles) {
    if (!pdfFiles || !pdfFiles.length) return;
    const ws = workspaceApi();
    const hasDocx = pdfFiles.some((f) =>
        (typeof window.needsPdfConversion === "function" && window.needsPdfConversion(f))
        || (typeof window.isDocxFile === "function" && window.isDocxFile(f))
    );
    const total = pdfFiles.length;
    // Multi-file combine or DOCX conversion can take a while; dim UI so users don't save mid-load.
    const showBusy = (total > 1 || hasDocx) && typeof window.showLoading === "function";

    try {
        if (hasDocx && typeof window.prepareImportFiles === "function") {
            const prepared = await window.prepareImportFiles(pdfFiles, handles, { manageLoading: false });
            pdfFiles = prepared.files;
            handles = prepared.handles;
        }
        if (showBusy) {
            window.showLoading(total > 1 ? `Loading file 1 of ${total}…` : `Loading ${pdfFiles[0].name}…`);
        }

        // Pin the active tab's viewer so a concurrent restore/tab switch
        // cannot dump pages into the wrong document.
        const targetDoc = ws && typeof ws.activeDoc === "function" ? ws.activeDoc() : null;
        const targetViewer = (targetDoc && targetDoc.viewer)
            || (APP.DOM && APP.DOM.viewer)
            || document.getElementById("viewer");

        window.currentPdfName = pdfFiles[0].name;
        const srcPath = window.fileSourcePath(pdfFiles[0]) || undefined;
        if (ws && ws.setDocTitle && targetDoc) {
            ws.setDocTitle(targetDoc, pdfFiles[0].name, handles[0] || null, srcPath);
        } else if (ws && ws.setActiveTitle) {
            ws.setActiveTitle(pdfFiles[0].name, handles[0] || null, srcPath);
        } else if (ws && ws.setActiveFileHandle && handles[0]) {
            ws.setActiveFileHandle(handles[0]);
        }
        await window.renderPDF(await pdfFiles[0].arrayBuffer(), false, { viewer: targetViewer });
        for (let i = 1; i < pdfFiles.length; i++) {
            if (showBusy) {
                window.showLoading(`Appending PDF ${i + 1} of ${total}…`);
            }
            await window.renderPDF(await pdfFiles[i].arrayBuffer(), true, { viewer: targetViewer });
        }
        // Re-assert title after load (stash/restore must not leave a stale name)
        if (ws && ws.setDocTitle && targetDoc) {
            ws.setDocTitle(targetDoc, pdfFiles[0].name, handles[0] || null, window.fileSourcePath(pdfFiles[0]) || undefined);
        }

        if (window.pendingProjectData) {
            const modal = document.getElementById("pendingProjectModal");
            if (modal) modal.style.display = "none";
            const schema = window.pendingProjectData;
            window.pendingProjectData = null;
            try {
                const root = (window.APP && APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
                if (root) {
                    root._gaProjectSchema = schema;
                    const expectedForms = (Array.isArray(schema.pages) ? schema.pages : [])
                        .reduce((n, p) => n + ((p.overlays || []).filter((o) => o && o.type === "formField").length), 0);
                    if (expectedForms > 0) root.dataset.expectedFormFields = String(expectedForms);
                }
                window.applyProjectData(schema);
                if (typeof window.scheduleSuppressNativesForDesignerTwins === "function") {
                    window.scheduleSuppressNativesForDesignerTwins(root || undefined);
                }
                if (typeof window.scheduleEnsureFormsReady === "function") {
                    window.scheduleEnsureFormsReady(root, { schema });
                }
            } catch (e) {
                console.warn("[file-import] pending project apply failed", e);
            }
        }
        if (ws && ws.renderTabBar) {
            ws.renderTabBar();
            if (ws.persistSession) ws.persistSession().catch(() => {});
        }
    } finally {
        if (showBusy && typeof window.hideLoading === "function") {
            window.hideLoading();
        }
    }
}

/**
 * Show Append vs New Tab (or empty-multi Combine vs Each) modal.
 * @param {File[]} pdfFiles
 * @param {Array} handles
 * @param {"append"|"empty-multi"} intent
 */
function showDropChoiceModal(pdfFiles, handles, intent) {
    window.pendingImportFiles = pdfFiles;
    window.pendingImportHandles = handles;
    window.pendingImportIntent = intent;

    const titleEl = document.querySelector("#dropChoiceModal h3");
    const appendBtn = document.getElementById("dropAppendBtn");
    const newBtn = document.getElementById("dropNewBtn");
    const n = pdfFiles.length;
    const multi = n > 1;
    const hasDocx = pdfFiles.some((f) =>
        (typeof window.needsPdfConversion === "function" && window.needsPdfConversion(f))
        || (typeof window.isDocxFile === "function" && window.isDocxFile(f))
    );
    const noun = hasDocx ? (multi ? "files" : "file") : (multi ? "PDFs" : "PDF");

    if (intent === "empty-multi") {
        if (titleEl) {
            titleEl.textContent = multi
                ? `How would you like to load these ${n} ${noun}?`
                : `How would you like to load this ${noun}?`;
        }
        if (appendBtn) {
            appendBtn.textContent = multi
                ? "📚 Combine into This Document"
                : "📄 Open in This Tab";
        }
        if (newBtn) {
            newBtn.textContent = multi
                ? "📑 Open Each as New Tab"
                : "📄 Open as New Tab";
        }
    } else {
        if (titleEl) {
            titleEl.textContent = multi
                ? `How would you like to load these ${n} ${noun}?`
                : `How would you like to load this ${noun}?`;
        }
        if (appendBtn) {
            appendBtn.textContent = multi
                ? "➕ Append All to Current"
                : "➕ Append to Current";
        }
        if (newBtn) {
            if (tabbedMode()) {
                newBtn.textContent = multi
                    ? "📑 Open Each as New Tab"
                    : "📄 Open as New Tab";
            } else {
                newBtn.textContent = multi
                    ? "📄 Open as New (combine)"
                    : "📄 Open as New";
            }
        }
    }

    if (APP.DOM && APP.DOM.dropChoiceModal) {
        APP.DOM.dropChoiceModal.style.display = "flex";
    }
}

/**
 * @param {FileList|File[]|Array} files
 * @param {boolean} [forceAppend]  true = skip choice, go to insert-location modal
 * @param {{ handles?: Array<FileSystemFileHandle|null> }} [opts]
 */
window.processPdfFiles = async function(files, forceAppend = false, opts = {}) {
    if (window.isAppBusy && window.isAppBusy()) {
        if (typeof window.customAlert === "function") {
            window.customAlert(
                "Please wait for the current PDFs to finish loading.",
                "⏳ Still loading"
            );
        }
        return;
    }
    const list = Array.from(files || []);
    const pdfFiles = list.filter(f => {
        if (!f) return false;
        if (typeof window.isSupportedImportFile === "function") {
            return window.isSupportedImportFile(f);
        }
        const lower = f.name.toLowerCase();
        return lower.endsWith(".gapdf")
            || lower.endsWith(".pdf")
            || lower.endsWith(".docx")
            || f.type === "application/pdf"
            || f.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    });
    if (pdfFiles.length === 0) return;

    const handles = Array.isArray(opts.handles) ? opts.handles : [];
    const ws = workspaceApi();

    // Ensure workspace has an active document shell
    if (ws && typeof ws.ensureActiveDocument === "function") {
        ws.ensureActiveDocument();
    }

    const pageCount = activePageCount();

    // Forced append (e.g. sidebar drop / Insert PDF) → where to insert
    if (forceAppend) {
        if (pageCount === 0) {
            // Nothing to append to — just open into the empty tab
            await loadFilesIntoActiveTab(pdfFiles, handles);
            return;
        }
        window.pendingImportFiles = pdfFiles;
        window.pendingImportHandles = handles;
        window.pendingImportIntent = "append";
        const insertModal = document.getElementById("insertChoiceModal");
        if (insertModal) insertModal.style.display = "flex";
        return;
    }

    // Empty active canvas
    if (pageCount === 0) {
        // Multiple files + tabs: let user combine or split into tabs
        if (pdfFiles.length > 1 && tabbedMode()) {
            showDropChoiceModal(pdfFiles, handles, "empty-multi");
            return;
        }
        await loadFilesIntoActiveTab(pdfFiles, handles);
        return;
    }

    // Active tab already has pages → always ask Append vs New tab(s)
    // (works for single and multi-file picks)
    showDropChoiceModal(pdfFiles, handles, "append");
};

function nextBlankDocumentName() {
    const ws = workspaceApi();
    const existing = new Set();
    if (ws && typeof ws.getDocs === "function") {
        const docs = ws.getDocs();
        if (docs && typeof docs.forEach === "function") {
            docs.forEach((d) => {
                if (d && (d.title || d.pdfName)) {
                    existing.add(String(d.title || d.pdfName).trim().toLowerCase());
                }
            });
        }
    }
    if (window.currentPdfName) {
        existing.add(String(window.currentPdfName).trim().toLowerCase());
    }
    if (!existing.has("blank document.pdf") && !existing.has("blank document")) {
        return "Blank Document.pdf";
    }
    let idx = 2;
    while (existing.has(`blank document ${idx}.pdf`) || existing.has(`blank document ${idx}`)) {
        idx++;
    }
    return `Blank Document ${idx}.pdf`;
}

/**
 * Generate a standard 8.5x11 (612x792 pt) blank PDF File in memory.
 */
window.createBlankPdfFile = async function(opts = {}) {
    const PDFLibNS = window.PDFLib || (typeof PDFLib !== "undefined" ? PDFLib : null);
    if (!PDFLibNS || !PDFLibNS.PDFDocument) {
        throw new Error("PDF-Lib is not loaded.");
    }
    const width = Number(opts.width) > 0 ? Number(opts.width) : 612;
    const height = Number(opts.height) > 0 ? Number(opts.height) : 792;
    const pdfDoc = await PDFLibNS.PDFDocument.create();
    pdfDoc.addPage([width, height]);
    // Stamp GA metadata + unique subject so each generated blank page has a distinct fingerprint
    pdfDoc.setProducer("GA PDF Editor");
    pdfDoc.setCreator("GA PDF Editor");
    pdfDoc.setKeywords(["GA-PDF-Editor", "blank-document"]);
    pdfDoc.setSubject("ga-blank-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8));
    const bytes = await pdfDoc.save();
    return new File([bytes], opts.fileName || "Blank Document.pdf", { type: "application/pdf" });
};

/**
 * Create a new blank 8.5x11 document (in current empty tab, or a new tab).
 */
window.createNewBlankDocument = async function(opts = {}) {
    if (window.isAppBusy && window.isAppBusy()) {
        if (typeof window.customAlert === "function") {
            window.customAlert("Please wait for the current operation to finish.", "⏳ Still working");
        }
        return;
    }
    const ws = workspaceApi();
    if (ws && typeof ws.ensureActiveDocument === "function") {
        ws.ensureActiveDocument();
    }
    const blankFile = await window.createBlankPdfFile(
        Object.assign({ fileName: nextBlankDocumentName() }, opts)
    );
    if (activePageCount() === 0) {
        await loadFilesIntoActiveTab([blankFile], [null]);
        return;
    }
    if (tabbedMode() && ws && typeof ws.openFilesAsTabs === "function") {
        await ws.openFilesAsTabs([{ file: blankFile, handle: null }]);
        return;
    }
    const dirty = window.historyEngine
        && (window.historyEngine.undoStack.length || 0) !== (window.historyEngine.savePoint || 0);
    if (dirty && typeof window.customConfirm === "function") {
        const ok = await window.customConfirm(
            "Replace the current document with a new blank page? Unsaved changes will be lost.",
            "📃 New Blank Document"
        );
        if (!ok) return;
    }
    await loadFilesIntoActiveTab([blankFile], [null]);
};

/**
 * Add a blank 8.5x11 page to the current document (or start one if empty).
 */
window.addBlankPage = async function(opts = {}) {
    if (window.isAppBusy && window.isAppBusy()) {
        if (typeof window.customAlert === "function") {
            window.customAlert("Please wait for the current operation to finish.", "⏳ Still working");
        }
        return;
    }
    if (activePageCount() === 0) {
        return window.createNewBlankDocument(opts);
    }
    const blankFile = await window.createBlankPdfFile(
        Object.assign({ fileName: "Blank_Page.pdf" }, opts)
    );
    await window.processPdfFiles([blankFile], true);
};

// --- The Location Engine (Top, Current, Bottom) ---
window.processInsertion = async function(position) {
    document.getElementById("insertChoiceModal").style.display = "none";
    if (window.pendingImportFiles.length === 0) return;

    const insertBtn = document.getElementById("insertPdfBtn");
    const originalText = insertBtn ? insertBtn.innerText : "";
    if (insertBtn) {
        insertBtn.innerText = "Processing...";
        insertBtn.disabled = true;
    }

    let files = window.pendingImportFiles.slice();
    const total = files.length;
    const hasDocx = files.some((f) =>
        (typeof window.needsPdfConversion === "function" && window.needsPdfConversion(f))
        || (typeof window.isDocxFile === "function" && window.isDocxFile(f))
    );
    const showBusy = typeof window.showLoading === "function";
    let allAddedWrappers = [];

    try {
        if (hasDocx && typeof window.prepareImportFiles === "function") {
            const prepared = await window.prepareImportFiles(files, [], { manageLoading: false });
            files = prepared.files;
        }
        if (showBusy) {
            window.showLoading(
                total > 1
                    ? `Inserting file 1 of ${total}…`
                    : "Inserting file…"
            );
        }

        const insertViewer = (APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
        for (let i = 0; i < files.length; i++) {
            if (showBusy && total > 1) {
                window.showLoading(`Inserting file ${i + 1} of ${total}…`);
            }
            const addedWrappers = await window.renderPDF(await files[i].arrayBuffer(), true, {
                viewer: insertViewer
            });
            if (addedWrappers) allAddedWrappers = allAddedWrappers.concat(addedWrappers);
        }

        if (allAddedWrappers.length > 0) {
            const allWrappers = Array.from(APP.DOM.viewer.querySelectorAll(".pageWrapper"));
            const oldWrappers = allWrappers.filter(w => !allAddedWrappers.includes(w));

            let referenceSibling = null;

            if (position === "top") {
                referenceSibling = oldWrappers[0] || null;
            } else if (position === "current") {
                let currentWrapper = null;
                let minDiff = Infinity;
                const viewerRect = APP.DOM.viewer.getBoundingClientRect();
                const viewerCenter = viewerRect.top + (viewerRect.height / 2);

                oldWrappers.forEach(w => {
                    const rect = w.getBoundingClientRect();
                    const wrapperCenter = rect.top + (rect.height / 2);
                    const diff = Math.abs(wrapperCenter - viewerCenter);
                    if (diff < minDiff) {
                        minDiff = diff;
                        currentWrapper = w;
                    }
                });

                if (currentWrapper) {
                    const currentIndex = oldWrappers.indexOf(currentWrapper);
                    referenceSibling = oldWrappers[currentIndex + 1] || null;
                }
            } else if (position === "bottom") {
                referenceSibling = null;
            }

            allAddedWrappers.forEach(w => {
                if (referenceSibling && referenceSibling.parentNode === APP.DOM.viewer) {
                    APP.DOM.viewer.insertBefore(w, referenceSibling);
                } else {
                    APP.DOM.viewer.appendChild(w);
                }
            });

            window.syncPageThumbnails();

            setTimeout(() => {
                if (allAddedWrappers[0]) {
                    APP.DOM.viewer.scrollTo({
                        top: allAddedWrappers[0].offsetTop - 20,
                        behavior: "smooth"
                    });
                }
            }, 50);

            if (window.GaProcessor && allAddedWrappers.length) {
                const steps = allAddedWrappers.map((w) =>
                    window.GaProcessor.build.createNode(w, "Insert page")
                );
                const isSingleBlank = files.length === 1 && files[0].name === "Blank_Page.pdf";
                window.GaProcessor.commit(
                    window.GaProcessor.build.compound(
                        steps,
                        isSingleBlank ? "Insert Blank Page" : `Inserted ${files.length} PDF(s)`
                    )
                );
            }
        }
    } finally {
        if (showBusy && typeof window.hideLoading === "function") {
            window.hideLoading();
        }
        if (insertBtn) {
            insertBtn.innerText = originalText;
            insertBtn.disabled = false;
        }
        window.pendingImportFiles = [];
        window.pendingImportHandles = [];
        window.pendingImportIntent = null;
    }
};

// Wire up the Choice Modal Buttons
document.getElementById("insertTopBtn").addEventListener("click", () => window.processInsertion("top"));
document.getElementById("insertCurrentBtn").addEventListener("click", () => window.processInsertion("current"));
document.getElementById("insertBottomBtn").addEventListener("click", () => window.processInsertion("bottom"));
document.getElementById("insertCancelBtn").addEventListener("click", () => {
    document.getElementById("insertChoiceModal").style.display = "none";
    window.pendingImportFiles = [];
    window.pendingImportHandles = [];
    window.pendingImportIntent = null;
});

// --- Open PDF Button Listener ---
APP.DOM.fileInput.addEventListener("change", e => {
    window.processPdfFiles(e.target.files, false);
    APP.DOM.fileInput.value = "";
});

document.getElementById("imageInput").addEventListener("change", (e) => {
    const file = e.target.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
        APP.pendingImageSrc = reader.result;
        if (APP.DOM.viewer) APP.DOM.viewer.style.cursor = "crosshair";
        window.clearActiveOverlay();
    };
    reader.readAsDataURL(file); e.target.value = "";
});

// --- Choice Modal Button Wiring ---
document.getElementById("dropAppendBtn").addEventListener("click", async () => {
    APP.DOM.dropChoiceModal.style.display = "none";
    const files = window.pendingImportFiles.slice();
    const handles = (window.pendingImportHandles || []).slice();
    const intent = window.pendingImportIntent;
    window.pendingImportFiles = [];
    window.pendingImportHandles = [];
    window.pendingImportIntent = null;
    if (!files.length) return;

    if (intent === "empty-multi") {
        // Combine all into the empty (or current) document
        await loadFilesIntoActiveTab(files, handles);
        return;
    }

    // Append path → insert location modal
    await window.processPdfFiles(files, true, { handles });
});

document.getElementById("dropNewBtn").addEventListener("click", async () => {
    APP.DOM.dropChoiceModal.style.display = "none";
    if (window.pendingImportFiles.length === 0) return;

    let files = window.pendingImportFiles.slice();
    let handles = (window.pendingImportHandles || []).slice();
    window.pendingImportFiles = [];
    window.pendingImportHandles = [];
    window.pendingImportIntent = null;

    try {
        const hasDocx = files.some((f) =>
        (typeof window.needsPdfConversion === "function" && window.needsPdfConversion(f))
        || (typeof window.isDocxFile === "function" && window.isDocxFile(f))
    );
        if (hasDocx && typeof window.prepareImportFiles === "function") {
            const prepared = await window.prepareImportFiles(files, handles);
            files = prepared.files;
            handles = prepared.handles;
        }

        // Tabbed: open each file in its own tab
        if (tabbedMode() && window.GaWorkspace && typeof window.GaWorkspace.openFilesAsTabs === "function") {
            const items = files.map((file, i) => ({
                file,
                handle: handles[i] || null,
                sourcePath: window.fileSourcePath(file) || null
            }));
            await window.GaWorkspace.openFilesAsTabs(items, { interactive: true });
            return;
        }

        // Classic single-document: replace after dirty confirm
        const savedStackSize = window.historyEngine.savePoint || 0;
        const currentStackSize = window.historyEngine.undoStack.length;

        if (currentStackSize !== savedStackSize && !(await window.customConfirm(
            "You have unsaved changes. Are you sure you want to open a new file and discard your work?",
            "⚠️ Unsaved Changes"
        ))) {
            return;
        }

        await loadFilesIntoActiveTab(files, handles);
    } catch (err) {
        console.error("[file-import] Open as New Tab failed:", err);
        if (typeof window.customAlert === "function") {
            window.customAlert(
                "Could not open file in a new tab:\n" + (err && err.message ? err.message : String(err)),
                "⚠️ Open Failed"
            );
        }
    }
});

document.getElementById("dropCancelBtn").addEventListener("click", () => {
    APP.DOM.dropChoiceModal.style.display = "none";
    window.pendingImportFiles = [];
    window.pendingImportHandles = [];
    window.pendingImportIntent = null;
});

// Dirty warning (active tab + any dirty tab bags when tabbed)
window.addEventListener("beforeunload", (e) => {
    let dirty = false;
    if (window.historyEngine) {
        const savedStackSize = window.historyEngine.savePoint || 0;
        const currentStackSize = window.historyEngine.undoStack.length;
        dirty = currentStackSize !== savedStackSize;
    }
    if (!dirty && window.GaWorkspace && window.GaWorkspace.getDocs) {
        window.GaWorkspace.stashActive && window.GaWorkspace.stashActive();
        window.GaWorkspace.getDocs().forEach((doc) => {
            if ((doc.undoStack && doc.undoStack.length) !== (doc.savePoint || 0)) dirty = true;
        });
    }
    if (dirty) {
        e.preventDefault();
        e.returnValue = "";
    }
});
