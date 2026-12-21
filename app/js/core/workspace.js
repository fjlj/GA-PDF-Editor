/**
 * workspace.js — multi-document workspace + session restore + launchQueue.
 *
 * When GA_CONFIG.enableTabbedMode is false, behaves as a single hidden document
 * (classic one-canvas editor). When true, keeps each document's DOM viewer
 * mounted (hidden when inactive) so canvas/overlays/state survive tab switches.
 */
(function (global) {
    "use strict";

    const cfg = (k, d) => (global.gaConfig ? global.gaConfig(k, d) : d);

    /** @type {Map<string, DocRecord>} */
    const docs = new Map();
    let activeId = null;
    let seq = 0;
    let bootstrapped = false;
    let persistTimer = null;
    /** Serializes restore + multi-file open so they cannot interleave mid-render. */
    let opChain = Promise.resolve();
    let startupOpenCount = 0;
    let startupOpenWaiters = [];
    /**
     * Frozen previous-session payload for the restore bar.
     * Must not re-read IDB on Restore — a startup open's schedulePersist() would
     * overwrite workspace-v1 with only the newly opened file (→ "duplicate" restore).
     */
    let pendingRestorePayload = null;
    /** While true, persistSession will not overwrite the frozen prior session in IDB. */
    let sessionPersistHold = false;

    const startupSearchParams = (() => {
        try { return new URLSearchParams(global.location.search || ""); } catch (_) { return new URLSearchParams(); }
    })();
    const initialHandoffId = startupSearchParams.get("handoff") || null;
    const initialRestoreWindowId = startupSearchParams.get("restoreWindow") || null;
    const roleParam = startupSearchParams.get("windowRole");
    let isSecondaryWindow = roleParam === "detached" || roleParam === "standby" || !!initialHandoffId || !!initialRestoreWindowId;
    if (initialHandoffId || initialRestoreWindowId || startupSearchParams.has("windowRole")) {
        try {
            const cleanParams = new URLSearchParams(global.location.search || "");
            cleanParams.delete("handoff");
            cleanParams.delete("restoreWindow");
            cleanParams.delete("windowRole");
            const q = cleanParams.toString();
            const nextUrl = (global.location.pathname || "./") + (q ? "?" + q : "") + (global.location.hash || "");
            global.history.replaceState({}, document.title, nextUrl);
        } catch (_) { /* ignore */ }
    }

    function withTimeout(promise, ms, fallbackValue) {
        let timer = null;
        return Promise.race([
            Promise.resolve(promise).finally(() => {
                if (timer) clearTimeout(timer);
            }),
            new Promise((resolve) => {
                timer = setTimeout(() => resolve(fallbackValue), ms);
            })
        ]);
    }

    function runSerialized(fn, opts) {
        const waitMs = opts && Number(opts.maxWaitMs) > 0 ? Number(opts.maxWaitMs) : 0;
        const gate = waitMs > 0
            ? Promise.race([
                opChain.catch(() => {}),
                new Promise((resolve) => setTimeout(() => {
                    console.warn("[workspace] opChain wait exceeded " + waitMs + "ms; proceeding with interactive op");
                    resolve();
                }, waitMs))
            ])
            : opChain;
        const run = gate.then(() => fn());
        // Keep the chain alive even if a step fails
        opChain = run.catch((e) => {
            console.warn("[workspace] serialized op failed", e);
        });
        return run;
    }

    function cloneSessionPayload(payload) {
        if (!payload || typeof payload !== "object") return null;
        const tabs = Array.isArray(payload.tabs) ? payload.tabs : [];
        return {
            v: payload.v,
            activeId: payload.activeId || null,
            tabs: tabs.map((t) => {
                if (!t || typeof t !== "object") return null;
                return {
                    id: t.id || null,
                    title: t.title || null,
                    pdfName: t.pdfName || null,
                    zoom: t.zoom,
                    fileHandle: t.fileHandle || null,
                    blobKey: t.blobKey || null,
                    hasContent: !!t.hasContent,
                    sourcePath: t.sourcePath || null
                };
            }).filter(Boolean)
        };
    }

    function countRestorableTabs(payload) {
        if (!payload || !Array.isArray(payload.tabs)) return 0;
        return payload.tabs.filter((t) => t && (t.fileHandle || t.blobKey || t.hasContent)).length;
    }

    function normalizeDocName(name) {
        return stripName(name || "").toLowerCase();
    }

    /**
     * Live open documents (for de-duping restore vs files just launched).
     * @returns {{ names: Set<string>, handles: FileSystemFileHandle[] }}
     */
    function openDocFingerprints() {
        const names = new Set();
        const handles = [];
        docs.forEach((d) => {
            if (!d) return;
            // Skip empty untitled shells
            if (pageCountIn(d.viewer) === 0 && isPlaceholderName(d.title || d.pdfName)) return;
            const n = normalizeDocName(d.pdfName || d.title);
            if (n && !isPlaceholderName(n)) names.add(n);
            if (d.fileHandle) handles.push(d.fileHandle);
        });
        return { names, handles };
    }

    async function handlesAreSame(a, b) {
        if (!a || !b || typeof a.isSameEntry !== "function") return false;
        try {
            return !!(await a.isSameEntry(b));
        } catch (_) {
            return false;
        }
    }

    async function sessionTabMatchesOpen(tab, open) {
        if (!tab || !open) return false;
        if (tab.fileHandle && open.handles && open.handles.length) {
            for (let i = 0; i < open.handles.length; i++) {
                if (await handlesAreSame(tab.fileHandle, open.handles[i])) return true;
            }
        }
        const n = normalizeDocName(tab.pdfName || tab.title);
        if (n && !isPlaceholderName(n) && open.names && open.names.has(n)) return true;
        return false;
    }

    /**
     * Drop prior-session tabs that are already open (e.g. user re-opened the
     * same PDF via "Open with" — no need to offer restoring a duplicate).
     */
    async function filterPayloadExcludingOpen(payload) {
        if (!payload || !Array.isArray(payload.tabs)) return payload;
        const open = openDocFingerprints();
        if (open.names.size === 0 && open.handles.length === 0) return payload;

        const tabs = [];
        for (const t of payload.tabs) {
            if (!t) continue;
            if (await sessionTabMatchesOpen(t, open)) continue;
            tabs.push(t);
        }
        return {
            v: payload.v,
            activeId: payload.activeId || null,
            tabs
        };
    }

    function releaseSessionPersistHold() {
        sessionPersistHold = false;
        pendingRestorePayload = null;
        // Write the live workspace now that the user decided
        schedulePersist();
    }

    function noteStartupOpen(n) {
        const count = Math.max(0, Number(n) || 0);
        if (count <= 0) return;
        startupOpenCount += count;
        const waiters = startupOpenWaiters.slice();
        startupOpenWaiters = [];
        waiters.forEach((w) => {
            try { w(); } catch (_) { /* ignore */ }
        });
    }

    function waitForStartupOpens(maxMs) {
        const budget = Math.max(0, Number(maxMs) || 0);
        return new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                resolve(startupOpenCount);
            };
            // If host already delivered files, resolve on next microtask after they can start
            if (startupOpenCount > 0) {
                setTimeout(finish, 50);
                return;
            }
            const timer = setTimeout(finish, budget);
            startupOpenWaiters.push((immediate) => {
                clearTimeout(timer);
                if (immediate) {
                    finish();
                    return;
                }
                // Give the open a moment to claim the empty tab before restore
                setTimeout(finish, 80);
            });
        });
    }

    function signalNoStartupOpens() {
        const waiters = startupOpenWaiters.slice();
        startupOpenWaiters = [];
        waiters.forEach((w) => {
            try { w(true); } catch (_) { /* ignore */ }
        });
    }

    /**
     * @typedef {Object} DocRecord
     * @property {string} id
     * @property {string} title
     * @property {HTMLElement} viewer
     * @property {number} zoom
     * @property {number} scrollTop
     * @property {string} pdfName
     * @property {FileSystemFileHandle|null} fileHandle
     * @property {any[]} undoStack
     * @property {any[]} redoStack
     * @property {number} savePoint
     * @property {string} workspaceMode
     * @property {string} currentMode
     * @property {object|null} sourcePdfBuffers snapshot ref (shared map ok)
     * @property {boolean} dirty
     */

    function tabbed() {
        return !!cfg("enableTabbedMode", true);
    }

    function sessionOn() {
        return !!cfg("enableSessionRestore", true);
    }

    function maxTabs() {
        return Math.max(1, Number(cfg("maxTabs", 16)) || 16);
    }

    function defaultZoom() {
        const z = Number(cfg("defaultZoom", 1.0));
        return Number.isFinite(z) && z > 0 ? z : 1.0;
    }

    function workspaceRoot() {
        return document.getElementById("workspaceRoot") || document.body;
    }

    function tabBarEl() {
        return document.getElementById("docTabBar");
    }

    function uid() {
        seq += 1;
        return `doc-${Date.now().toString(36)}-${seq}`;
    }

    function pageCountIn(viewer) {
        if (!viewer) return 0;
        return viewer.querySelectorAll(".pageWrapper").length;
    }

    function activeDoc() {
        return activeId ? docs.get(activeId) || null : null;
    }

    /**
     * Capture live globals into the active document bag (call before switch/close).
     */
    function stashActive() {
        const doc = activeDoc();
        if (!doc) return;
        if (global.APP && global.APP.DOM && global.APP.DOM.viewer === doc.viewer) {
            doc.scrollTop = doc.viewer.scrollTop || 0;
        } else if (doc.viewer) {
            doc.scrollTop = doc.viewer.scrollTop || 0;
        }
        doc.zoom = global.currentZoom || doc.zoom || defaultZoom();

        // Prefer a real live filename; empty shells stay Untitled (not "document.pdf").
        const live = global.currentPdfName;
        if (live && !isPlaceholderName(live)) {
            doc.pdfName = live;
            doc.title = stripName(live);
        } else if (doc.pdfName && !isPlaceholderName(doc.pdfName)) {
            global.currentPdfName = doc.pdfName;
            doc.title = stripName(doc.pdfName);
        } else {
            doc.pdfName = "Untitled";
            doc.title = "Untitled";
        }

        if (global.historyEngine) {
            doc.undoStack = global.historyEngine.undoStack || [];
            doc.redoStack = global.historyEngine.redoStack || [];
            doc.savePoint = global.historyEngine.savePoint || 0;
        }
        if (global.APP) {
            doc.workspaceMode = global.APP.workspaceMode || "editor";
            doc.currentMode = global.APP.currentMode || "select";
        }
        doc.dirty = isDocDirty(doc);
        syncLiveWindowSnapshot();
    }

    function isDocDirty(doc) {
        const undoLen = (doc.undoStack && doc.undoStack.length) || 0;
        const sp = doc.savePoint || 0;
        // When active, prefer live stacks
        if (doc.id === activeId && global.historyEngine) {
            return (global.historyEngine.undoStack.length || 0) !== (global.historyEngine.savePoint || 0);
        }
        return undoLen !== sp;
    }

    function stripName(name) {
        const n = String(name || "Untitled").trim();
        return n || "Untitled";
    }

    /** Placeholder tab/file names that must not clobber a real open document name */
    function isPlaceholderName(name) {
        const s = String(name || "").trim().toLowerCase();
        return !s
            || s === "untitled"
            || s === "document"
            || s === "document.pdf"
            || s === "document.gapdf";
    }

    /**
     * Bootstrap / ensureActiveDocument shells: real pane for APP.DOM.viewer, but not a
     * user-facing tab while other documents exist. Cleared when content is loaded.
     */
    function isSpareShell(doc) {
        return !!(doc && doc.spare);
    }

    function isEmptyShell(doc) {
        if (!doc) return true;
        return pageCountIn(doc.viewer) === 0 && !doc.fileHandle;
    }

    /** Show in tab bar: always for real/content tabs; spare only when it's the sole doc. */
    function isTabVisible(doc) {
        if (!doc) return false;
        if (!isSpareShell(doc)) return true;
        // Spare empty shell: only visible when no other non-spare (or content) tabs exist
        if (!isEmptyShell(doc)) {
            // Content landed in spare — promote to normal tab
            doc.spare = false;
            return true;
        }
        let others = 0;
        docs.forEach((d) => {
            if (d && d.id !== doc.id && !isSpareShell(d)) others += 1;
            else if (d && d.id !== doc.id && isSpareShell(d) && !isEmptyShell(d)) others += 1;
        });
        return others === 0;
    }

    /** Mark spare as a normal doc once it has a real name or pages. */
    function promoteIfNeeded(doc) {
        if (!doc || !doc.spare) return;
        if (!isEmptyShell(doc) || (doc.pdfName && !isPlaceholderName(doc.pdfName))) {
            doc.spare = false;
        }
    }

    /**
     * Point APP.DOM.viewer + globals at a document and show its pane.
     */
    function applyDoc(doc) {
        if (!doc) return;

        // Hide all viewers; show this one
        docs.forEach((d) => {
            if (!d.viewer) return;
            d.viewer.classList.toggle("is-active-doc", d.id === doc.id);
            d.viewer.hidden = d.id !== doc.id;
            d.viewer.setAttribute("aria-hidden", d.id === doc.id ? "false" : "true");
        });

        if (global.APP && global.APP.DOM) {
            global.APP.DOM.viewer = doc.viewer;
        }

        global.currentZoom = doc.zoom || defaultZoom();
        global.currentPdfName = doc.pdfName || doc.title || "document.pdf";

        if (global.historyEngine) {
            global.historyEngine.undoStack = doc.undoStack || [];
            global.historyEngine.redoStack = doc.redoStack || [];
            global.historyEngine.savePoint = doc.savePoint || 0;
            global.historyEngine.actionQueue = [];
            global.historyEngine.isProcessing = false;
        }

        if (global.APP) {
            global.APP.workspaceMode = doc.workspaceMode || "editor";
            global.APP.currentMode = doc.currentMode || "select";
            global.APP.activeOverlay = null;
            if (global.APP.multiSelectedItems) global.APP.multiSelectedItems.clear();
        }

        // Zoom UI + page transforms for THIS viewer only
        if (typeof global.setZoom === "function") {
            global.setZoom(global.currentZoom);
        } else {
            const zl = document.getElementById("zoomLabel");
            if (zl) zl.innerText = Math.round(global.currentZoom * 100) + "%";
            document.documentElement.style.setProperty("--ui-inverse-scale", 1 / global.currentZoom);
        }

        // Restore scroll after layout
        requestAnimationFrame(() => {
            if (doc.viewer) doc.viewer.scrollTop = doc.scrollTop || 0;
        });

        if (typeof global.updateHistoryUI === "function") global.updateHistoryUI();
        if (typeof global.syncPageThumbnails === "function") global.syncPageThumbnails();
        if (typeof global.applyWorkspaceMode === "function") {
            global.applyWorkspaceMode({ preferredTool: doc.currentMode || "select" });
        }
        // Always re-sync pointer-tool body classes so native forms stay clickable
        if (typeof global.syncToolBodyClass === "function") {
            global.syncToolBodyClass();
        } else if (global.APP) {
            const m = global.APP.currentMode || "select";
            document.body.classList.toggle("tool-select", m === "select");
            document.body.classList.toggle("tool-nonselect", m !== "select");
        }
        if (typeof global.clearActiveOverlay === "function") {
            try { global.clearActiveOverlay(true); } catch (_) { /* ignore */ }
        }

        activeId = doc.id;
        renderTabBar();
        updateDocumentTitle();
        const fb = document.getElementById("findBar");
        if (fb && fb.style.display !== "none" && typeof global.runFindInDocument === "function") {
            global.runFindInDocument();
        }
        schedulePersist();

        // After restore/switch: repair missing form shells (project re-apply or native import)
        if (typeof global.scheduleEnsureFormsReady === "function") {
            global.scheduleEnsureFormsReady(doc.viewer, {
                schema: doc.viewer && doc.viewer._gaProjectSchema
            });
        } else if (typeof global.ensureNativeFormImportForViewer === "function") {
            Promise.resolve(global.ensureNativeFormImportForViewer(doc.viewer)).catch((e) => {
                console.warn("[workspace] ensureNativeFormImportForViewer", e);
            });
        }
    }

    /** Numeric version only (e.g. 1.4.3) — strip cache-bust slug after the last digits. */
    function displayVersion() {
        const ver = String(cfg("version", "") || "");
        const m = ver.match(/^(\d+(?:\.\d+)*)/);
        return m ? m[1] : ver;
    }

    function appTitleWithVersion() {
        const base = cfg("appTitle", "GA PDF Editor");
        const ver = displayVersion();
        return ver ? `${base} ${ver}` : base;
    }

    function updateDocumentTitle() {
        const doc = activeDoc();
        const base = appTitleWithVersion();
        document.title = doc && doc.title && doc.title !== "Untitled"
            ? `${doc.title} — ${base}`
            : base;
    }

    /**
     * Create a new document pane (empty). Does not activate unless activate=true.
     * @param {{ title?: string, fileHandle?: FileSystemFileHandle|null, activate?: boolean, spare?: boolean }} [opts]
     *   spare:true = internal empty shell (hidden tab unless it's the only doc)
     */
    function createDocument(opts = {}) {
        const id = uid();
        const viewer = document.createElement("div");
        viewer.className = "doc-viewer";
        viewer.id = docs.size === 0 && !document.getElementById("viewer") ? "viewer" : `viewer-${id}`;
        viewer.dataset.docId = id;
        viewer.hidden = true;
        viewer.setAttribute("role", "tabpanel");
        workspaceRoot().appendChild(viewer);

        /** @type {DocRecord} */
        const initialTitle = stripName(opts.title || "Untitled");
        const doc = {
            id,
            title: initialTitle,
            viewer,
            zoom: defaultZoom(),
            scrollTop: 0,
            // Empty shells stay "Untitled" — reserve real names for loaded files
            pdfName: (opts.title && !isPlaceholderName(opts.title)) ? opts.title : (opts.title || "Untitled"),
            fileHandle: opts.fileHandle || null,
            sourcePath: opts.sourcePath || null,
            undoStack: [],
            redoStack: [],
            savePoint: 0,
            workspaceMode: "editor",
            currentMode: "select",
            sourcePdfBuffers: null,
            dirty: false,
            // Internal workspace anchor — not shown in tab bar when other docs exist
            spare: !!opts.spare
        };
        docs.set(id, doc);

        // Enforce max tabs (tabbed only)
        if (tabbed() && docs.size > maxTabs()) {
            const oldest = docs.keys().next().value;
            if (oldest && oldest !== id) {
                console.warn("[workspace] maxTabs exceeded; closing oldest tab", oldest);
                closeDocument(oldest, { force: true, skipConfirm: true });
            }
        }

        if (opts.activate !== false) {
            stashActive();
            applyDoc(doc);
        } else {
            renderTabBar();
            schedulePersist();
        }
        return doc;
    }

    /**
     * Ensure at least one document exists and is active (for single-canvas ops).
     * Prefer reusing a spare empty shell over minting another visible tab.
     */
    function ensureActiveDocument() {
        if (activeDoc()) return activeDoc();
        // Prefer an existing spare empty shell
        let spare = null;
        docs.forEach((d) => {
            if (!spare && isSpareShell(d) && isEmptyShell(d)) spare = d;
        });
        if (spare) {
            applyDoc(spare);
            return spare;
        }
        return createDocument({ title: "Untitled", activate: true, spare: true });
    }

    function activateDocument(id) {
        if (!id || !docs.has(id)) return;
        if (id === activeId) return;
        stashActive();
        applyDoc(docs.get(id));
    }

    /**
     * After closing `closedId`, pick the next focus target:
     * prefer the tab to the right, else the tab to the left (browser/IDE style).
     * Prefers non-spare docs when both neighbors are available... order alone decides;
     * spare shells are still valid if they're the only neighbor.
     * @param {string} closedId
     * @param {string[]} orderedIds before deletion
     */
    function neighborDocId(closedId, orderedIds) {
        const ids = Array.isArray(orderedIds) ? orderedIds : Array.from(docs.keys());
        const idx = ids.indexOf(closedId);
        if (idx < 0) {
            return ids.find((i) => i !== closedId) || null;
        }
        // Right first
        if (idx + 1 < ids.length) return ids[idx + 1];
        // Then left
        if (idx - 1 >= 0) return ids[idx - 1];
        return null;
    }

    async function closeDocument(id, opts = {}) {
        const doc = docs.get(id);
        if (!doc) return false;

        if (!opts.skipConfirm) {
            const dirty = id === activeId
                ? (global.historyEngine &&
                    (global.historyEngine.undoStack.length || 0) !== (global.historyEngine.savePoint || 0))
                : isDocDirty(doc);
            if (dirty && typeof global.customConfirm === "function") {
                const ok = await global.customConfirm(
                    `Close "${doc.title}"? Unsaved changes will be lost.`,
                    "⚠️ Close tab"
                );
                if (!ok) return false;
            }
        }

        const wasActive = id === activeId;
        if (wasActive) stashActive();

        // Capture tab order BEFORE delete (Map insertion order = tab order)
        const orderedIds = Array.from(docs.keys());
        const focusId = wasActive ? neighborDocId(id, orderedIds) : null;

        // Drop page DOM + buffers tied only to this viewer
        const keepBytesForReopen = !opts.isTransfer
            && (pageCountIn(doc.viewer) > 0 || doc.fileHandle)
            && !isSpareShell(doc);
        if (keepBytesForReopen) {
            recordClosedTabSync(doc);
        }
        if (doc.viewer && doc.viewer.parentNode) {
            if (doc.viewer.id && global.GaProcessor && typeof global.GaProcessor.clearPreservedNodesForParent === "function") {
                global.GaProcessor.clearPreservedNodesForParent(doc.viewer.id);
            }
            doc.viewer.parentNode.removeChild(doc.viewer);
        }
        if (!keepBytesForReopen) {
            forgetDocBytes(id);
        }
        docs.delete(id);
        syncLiveWindowSnapshot();

        if (wasActive) {
            activeId = null;
            if (focusId && docs.has(focusId)) {
                applyDoc(docs.get(focusId));
            } else if (docs.size > 0) {
                // Fallback: first remaining (shouldn't hit if neighbor logic is sound)
                const fallback = docs.keys().next().value;
                if (fallback) applyDoc(docs.get(fallback));
            } else if (!opts.forceEmpty) {
                // Internal spare only — hidden tab until it's the sole document
                createDocument({ title: "Untitled", activate: true, spare: true });
            } else if (global.APP && global.APP.DOM) {
                global.APP.DOM.viewer = null;
            }
        } else {
            renderTabBar();
            schedulePersist();
        }
        return true;
    }

    /** Close the active document (File → Close). */
    async function closeActiveDocument(opts = {}) {
        const doc = activeDoc();
        if (!doc) return false;
        // Empty untitled shell — nothing meaningful to close
        if (!opts.force && pageCountIn(doc.viewer) === 0
            && (!doc.title || doc.title === "Untitled")
            && docs.size <= 1) {
            if (typeof global.customAlert === "function") {
                await global.customAlert("No document to close.", "📄 File");
            }
            return false;
        }
        return closeDocument(doc.id, opts);
    }

    /**
     * Close every open document (File → Close all).
     * Confirms once if any tab is dirty.
     */
    async function closeAllDocuments(opts = {}) {
        if (docs.size === 0) return true;

        if (!opts.skipConfirm) {
            // Stash so dirty check for active is current
            try { stashActive(); } catch (_) { /* ignore */ }
            let anyDirty = false;
            docs.forEach((doc) => {
                if (isDocDirty(doc)) anyDirty = true;
                if (doc.id === activeId && global.historyEngine
                    && (global.historyEngine.undoStack.length || 0) !== (global.historyEngine.savePoint || 0)) {
                    anyDirty = true;
                }
            });
            if (anyDirty && typeof global.customConfirm === "function") {
                const ok = await global.customConfirm(
                    `Close all ${docs.size} document(s)? Unsaved changes will be lost.`,
                    "⚠️ Close all"
                );
                if (!ok) return false;
            } else if (docs.size > 1 && typeof global.customConfirm === "function") {
                const ok = await global.customConfirm(
                    `Close all ${docs.size} document(s)?`,
                    "📄 Close all"
                );
                if (!ok) return false;
            }
        }

        const ids = Array.from(docs.keys());
        for (const id of ids) {
            await closeDocument(id, { skipConfirm: true, forceEmpty: true });
        }
        // Leave one internal spare shell (hidden unless sole doc)
        if (docs.size === 0) {
            createDocument({ title: "Untitled", activate: true, spare: true });
        }
        updateDocumentTitle();
        renderTabBar();
        schedulePersist();
        return true;
    }

    /**
     * Set title/handle on a specific doc bag (not "whatever is active").
     * Critical during multi-tab open/restore races.
     */
    function setDocTitle(doc, name, fileHandle, sourcePath) {
        if (!doc) return;
        if (name) {
            doc.pdfName = name;
            doc.title = stripName(name);
            if (doc.id === activeId) {
                global.currentPdfName = name;
            }
        }
        if (fileHandle !== undefined) {
            doc.fileHandle = fileHandle || null;
        }
        if (sourcePath !== undefined) {
            const p = (typeof global.fileSourcePath === "function")
                ? global.fileSourcePath(null, sourcePath)
                : (sourcePath ? String(sourcePath) : "");
            doc.sourcePath = p || null;
        }
        // Real file name / content → no longer a hidden spare shell
        promoteIfNeeded(doc);
        if (doc.id === activeId) updateDocumentTitle();
        renderTabBar();
        schedulePersist();
    }

    function setActiveTitle(name, fileHandle, sourcePath) {
        const doc = activeDoc() || ensureActiveDocument();
        setDocTitle(doc, name, fileHandle, sourcePath);
    }

    function setActiveFileHandle(handle) {
        const doc = activeDoc();
        if (!doc) return;
        doc.fileHandle = handle || null;
        schedulePersist();
    }

    function renderTabBar() {
        const bar = tabBarEl();
        if (!bar) return;

        if (!tabbed()) {
            bar.hidden = true;
            bar.innerHTML = "";
            document.body.classList.remove("has-doc-tabs");
            return;
        }

        document.body.classList.add("has-doc-tabs");
        bar.hidden = false;
        bar.innerHTML = "";
        bar.setAttribute("role", "tablist");
        bar.setAttribute("aria-label", "Open documents");

        // Spare empty shells stay off the tab bar while real docs exist
        docs.forEach((doc) => {
            if (!isTabVisible(doc)) return;

            const tab = document.createElement("div");
            tab.className = "doc-tab" + (doc.id === activeId ? " is-active" : "");
            tab.setAttribute("role", "tab");
            tab.setAttribute("aria-selected", doc.id === activeId ? "true" : "false");
            tab.tabIndex = 0;
            tab.dataset.docId = doc.id;
            tab.title = doc.sourcePath || doc.title;
            tab.draggable = true;
            tab.addEventListener("keydown", (e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    activateDocument(doc.id);
                }
            });

            const label = document.createElement("span");
            label.className = "doc-tab-label";
            const dirty = isDocDirty(doc) || (doc.id === activeId && global.historyEngine &&
                (global.historyEngine.undoStack.length || 0) !== (global.historyEngine.savePoint || 0));
            label.textContent = (dirty ? "• " : "") + doc.title;
            tab.appendChild(label);

            const close = document.createElement("span");
            close.className = "doc-tab-close";
            close.setAttribute("aria-label", "Close " + doc.title);
            close.textContent = "×";
            close.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                closeDocument(doc.id);
            });
            tab.appendChild(close);

            tab.addEventListener("click", () => activateDocument(doc.id));
            tab.addEventListener("auxclick", (e) => {
                if (e.button === 1) {
                    e.preventDefault();
                    closeDocument(doc.id);
                }
            });
            if (global.GaTabDrag && typeof global.GaTabDrag.bindTabElement === "function") {
                global.GaTabDrag.bindTabElement(tab, doc);
            }
            bar.appendChild(tab);
        });

        // New tab button — explicit user empty tab (visible, not spare)
        const add = document.createElement("button");
        add.type = "button";
        add.className = "doc-tab-add";
        add.title = "New empty tab";
        add.setAttribute("aria-label", "New tab");
        add.textContent = "+";
        add.addEventListener("click", () => {
            createDocument({ title: "Untitled", activate: true, spare: false });
        });
        bar.appendChild(add);

        if (global.GaTabDrag && typeof global.GaTabDrag.bindTabBar === "function") {
            global.GaTabDrag.bindTabBar(bar);
        }
        syncLiveWindowSnapshot();
    }

    function getVisibleDocs() {
        const list = [];
        docs.forEach((doc) => {
            if (isTabVisible(doc)) list.push(doc);
        });
        return list;
    }

    /**
     * Move a visible tab to `targetVisibleIndex` (0..visibleDocs.length).
     * Rebuilds `docs` insertion order cleanly without mutating DOM panes.
     */
    function reorderDocument(docId, targetVisibleIndex) {
        if (!docId || !docs.has(docId)) return false;
        const all = Array.from(docs.entries());
        const visibleIds = all.filter(([, d]) => isTabVisible(d)).map(([id]) => id);
        const oldIdx = visibleIds.indexOf(docId);
        if (oldIdx < 0) return false;

        let clamped = Math.max(0, Math.min(Number(targetVisibleIndex) || 0, visibleIds.length));
        if (oldIdx < clamped) clamped -= 1;
        if (clamped === oldIdx) return false;

        const nextVisibleIds = visibleIds.filter((id) => id !== docId);
        nextVisibleIds.splice(clamped, 0, docId);

        const hiddenEntries = all.filter(([, d]) => !isTabVisible(d));
        docs.clear();
        hiddenEntries.forEach(([id, d]) => docs.set(id, d));
        nextVisibleIds.forEach((id) => {
            const entry = all.find(([eid]) => eid === id);
            if (entry) docs.set(entry[0], entry[1]);
        });

        renderTabBar();
        schedulePersist();
        return true;
    }

    function handoffKeyFor(handoffId) {
        return "tab-handoff:" + handoffId;
    }

    /**
     * Snapshot a document tab into IndexedDB so another window (desktop WebView2
     * or web popup) can import it losslessly.
     */
    async function serializeDocForHandoff(docId) {
        const doc = docs.get(docId);
        if (!doc) throw new Error("Document not found.");
        if (docId === activeId) {
            stashActive();
        }

        const handoffId = `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const baseMeta = {
            v: 1,
            createdAt: Date.now(),
            title: doc.title || "Untitled",
            pdfName: doc.pdfName || doc.title || "Untitled",
            sourcePath: doc.sourcePath || null,
            fileHandle: doc.fileHandle || null,
            zoom: doc.zoom || defaultZoom(),
            scrollTop: doc.scrollTop || 0,
            workspaceMode: doc.workspaceMode || "editor",
            currentMode: doc.currentMode || "select",
            dirty: isDocDirty(doc)
        };

        let payload;
        if (pageCountIn(doc.viewer) === 0) {
            payload = Object.assign({ kind: "empty", bytes: null }, baseMeta);
        } else {
            let ab = null;
            const hasOverlays = !!(doc.viewer && doc.viewer.querySelector(".overlayImg, .textOverlay, .shapeOverlay, .formFieldOverlay"));
            if (!baseMeta.dirty && !hasOverlays && doc.blobKey && global.GaIdb) {
                try {
                    const cached = await global.GaIdb.sessionStore().get(doc.blobKey);
                    if (cached instanceof ArrayBuffer && cached.byteLength > 0) {
                        ab = cached;
                    }
                } catch (_) { /* fall back to buildProjectPackageBytes */ }
            }

            if (!ab) {
                if (typeof global.buildProjectPackageBytes !== "function") {
                    throw new Error("Project serializer is not available.");
                }
                const bytes = await global.buildProjectPackageBytes(doc.viewer, {
                    pdfName: baseMeta.pdfName,
                    logSaveAudit: false,
                    onProgress: typeof global.showLoading === "function" ? global.showLoading : undefined
                });
                ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
            }

            payload = Object.assign({ kind: "project", bytes: ab }, baseMeta);
        }

        if (!global.GaIdb) throw new Error("IndexedDB is unavailable.");
        await global.GaIdb.sessionStore().set(handoffKeyFor(handoffId), payload);
        return { handoffId, meta: baseMeta };
    }

    /**
     * Import a handoff tab snapshot from IndexedDB into this window.
     */
    async function importHandoffTab(handoffId, opts = {}) {
        if (!handoffId || !global.GaIdb) return { ok: false, error: "Missing handoffId." };
        const store = global.GaIdb.sessionStore();
        const key = handoffKeyFor(handoffId);
        let payload = null;
        try {
            payload = await store.get(key);
        } finally {
            try { await store.del(key); } catch (_) { /* ignore */ }
        }
        if (!payload || typeof payload !== "object") {
            return { ok: false, error: "Handoff payload not found." };
        }

        return runSerialized(async () => {
            const curActive = activeDoc();
            const canReuseEmpty = opts.replaceEmptySingle !== false
                && docs.size <= 1
                && curActive
                && isEmptyShell(curActive);

            const doc = canReuseEmpty
                ? curActive
                : createDocument({
                    title: payload.title || "Untitled",
                    fileHandle: payload.fileHandle || null,
                    sourcePath: payload.sourcePath || null,
                    activate: false,
                    spare: false
                });

            doc.spare = false;
            doc.zoom = Number.isFinite(Number(payload.zoom)) ? Number(payload.zoom) : defaultZoom();
            doc.scrollTop = Number.isFinite(Number(payload.scrollTop)) ? Number(payload.scrollTop) : 0;
            doc.workspaceMode = payload.workspaceMode || "editor";
            doc.currentMode = payload.currentMode || "select";

            if (payload.kind === "project" && payload.bytes && typeof global.renderPDF === "function") {
                await global.renderPDF(payload.bytes, false, { viewer: doc.viewer });
                await rememberDocBytes(payload.bytes, doc);
            }

            setDocTitle(doc, payload.pdfName || payload.title || "Untitled", payload.fileHandle || null, payload.sourcePath || undefined);
            if (payload.dirty) {
                doc.dirty = true;
                doc.savePoint = -1;
            } else {
                doc.dirty = false;
                doc.savePoint = (doc.undoStack && doc.undoStack.length) || 0;
            }

            if (Number.isFinite(opts.insertIndex)) {
                reorderDocument(doc.id, opts.insertIndex);
            }
            if (opts.activate !== false) {
                if (activeId && activeId !== doc.id) stashActive();
                applyDoc(doc);
            } else {
                renderTabBar();
                schedulePersist();
            }
            return { ok: true, docId: doc.id };
        }, { maxWaitMs: 3000 });
    }

    // --- Session persistence ---

    function schedulePersist() {
        if (!sessionOn() || !global.GaIdb) return;
        // Do not clobber the frozen prior session while Restore/Dismiss is pending
        if (sessionPersistHold) return;
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(() => {
            persistTimer = null;
            if (sessionPersistHold) return;
            persistSession().catch((e) => console.warn("[workspace] persist failed", e));
        }, 200);
    }

    function blobKeyFor(docId) {
        return "pdf-blob:" + docId;
    }

    /**
     * Cache PDF bytes for the active document so refresh/reopen can restore
     * even without a FileSystemFileHandle (File menu / plain input).
     * @param {ArrayBuffer|Uint8Array} bytes
     * @param {DocRecord} [doc]
     */
    async function rememberDocBytes(bytes, doc) {
        if (!sessionOn() || !cfg("persistPdfBytesInSession", true) || !global.GaIdb) return;
        const d = doc || activeDoc();
        if (!d || !bytes) return;
        const max = Number(cfg("maxSessionPdfBytes", 80 * 1024 * 1024)) || (80 * 1024 * 1024);
        const ab = bytes instanceof ArrayBuffer
            ? bytes
            : (bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : null);
        if (!ab || ab.byteLength === 0) return;
        if (ab.byteLength > max) {
            console.info("[workspace] skip session byte cache (file too large)", ab.byteLength);
            return;
        }
        try {
            const store = global.GaIdb.sessionStore();
            const key = blobKeyFor(d.id);
            // Copy so later mutations to source buffers don't corrupt IDB write mid-flight
            await store.set(key, ab.slice(0));
            d.blobKey = key;
            syncLiveWindowSnapshot();
            schedulePersist();
        } catch (e) {
            console.warn("[workspace] rememberDocBytes failed", e);
        }
    }

    const CLOSED_TABS_LS_KEY = "ga-closed-tabs-v1";
    const LIVE_WINDOW_LS_PREFIX = "ga-live-window:";
    const RESTORE_WINDOW_LS_PREFIX = "ga-restore-window:";
    const MAX_CLOSED_TABS = 15;

    function getWindowKeyId() {
        return (global.GaTabDrag && typeof global.GaTabDrag.getWindowId === "function"
            && global.GaTabDrag.getWindowId()) || "win_default";
    }

    function snapshotDocForHistory(d) {
        if (!d) return null;
        return {
            id: d.id,
            title: d.title || "Untitled",
            pdfName: d.pdfName || d.title || "Untitled",
            zoom: d.zoom || defaultZoom(),
            fileHandle: d.fileHandle || null,
            blobKey: d.blobKey || (pageCountIn(d.viewer) > 0 ? blobKeyFor(d.id) : null),
            hasContent: pageCountIn(d.viewer) > 0,
            sourcePath: d.sourcePath || null,
            sourceWindowId: getWindowKeyId(),
            closedAt: Date.now()
        };
    }

    function syncLiveWindowSnapshot(overrideWindowId) {
        if (!sessionOn() || typeof global.localStorage === "undefined") return;
        const winId = overrideWindowId || getWindowKeyId();
        const key = LIVE_WINDOW_LS_PREFIX + winId;
        try {
            const snaps = [];
            docs.forEach((d) => {
                if (d && (pageCountIn(d.viewer) > 0 || d.fileHandle) && !isSpareShell(d)) {
                    const s = snapshotDocForHistory(d);
                    if (s) snaps.push(s);
                }
            });
            if (snaps.length === 0) {
                global.localStorage.removeItem(key);
            } else {
                global.localStorage.setItem(key, JSON.stringify(snaps));
            }
        } catch (_) { /* ignore storage quota/security errors */ }
    }

    function migrateWindowSnapshotKey(oldId, newId) {
        if (!oldId || !newId || oldId === newId || typeof global.localStorage === "undefined") return;
        try {
            global.localStorage.removeItem(LIVE_WINDOW_LS_PREFIX + oldId);
        } catch (_) { /* ignore */ }
        syncLiveWindowSnapshot(newId);
    }

    function readClosedHistoryList() {
        if (typeof global.localStorage === "undefined") return [];
        try {
            const raw = global.localStorage.getItem(CLOSED_TABS_LS_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }

    function writeClosedHistoryList(list) {
        if (typeof global.localStorage === "undefined") return;
        try {
            if (!list || list.length === 0) {
                global.localStorage.removeItem(CLOSED_TABS_LS_KEY);
            } else {
                global.localStorage.setItem(CLOSED_TABS_LS_KEY, JSON.stringify(list));
            }
        } catch (_) { /* ignore */ }
    }

    function pushClosedHistoryEntry(entry) {
        if (!sessionOn() || !entry) return;
        const list = readClosedHistoryList();
        list.push(entry);
        while (list.length > MAX_CLOSED_TABS) {
            const evicted = list.shift();
            if (!evicted) continue;
            const evictedTabs = evicted.kind === "window" && Array.isArray(evicted.tabs)
                ? evicted.tabs
                : (evicted.tab ? [evicted.tab] : [evicted]);
            evictedTabs.forEach((t) => {
                if (t && t.id) forgetDocBytes(t.id).catch(() => {});
            });
        }
        writeClosedHistoryList(list);
    }

    function promoteToPrimaryWindow() {
        if (!isSecondaryWindow) return;
        isSecondaryWindow = false;
        schedulePersist();
    }

    function recordClosedTabSync(doc) {
        if (!sessionOn() || !doc) return;
        if (!(pageCountIn(doc.viewer) > 0 || doc.fileHandle) || isSpareShell(doc)) return;
        const snap = snapshotDocForHistory(doc);
        if (!snap) return;
        pushClosedHistoryEntry({ kind: "tab", tab: snap, closedAt: Date.now() });
    }

    function archiveClosedPeerWindow(closedWindowId) {
        if (!sessionOn() || !closedWindowId || typeof global.localStorage === "undefined") return;
        const key = LIVE_WINDOW_LS_PREFIX + closedWindowId;
        let tabs = [];
        try {
            const raw = global.localStorage.getItem(key);
            global.localStorage.removeItem(key);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) tabs = parsed.filter(Boolean);
            }
        } catch (_) {
            tabs = [];
        }
        if (tabs.length === 0) return;
        pushClosedHistoryEntry({ kind: "window", tabs, closedAt: Date.now() });
    }

    async function hasClosedTabs() {
        if (!sessionOn()) return false;
        return readClosedHistoryList().length > 0;
    }

    async function restoreTabFromMeta(tabMeta) {
        if (!tabMeta || !global.GaIdb) return false;
        let arrayBuffer = null;
        if (tabMeta.blobKey) {
            try {
                const cached = await global.GaIdb.sessionStore().get(tabMeta.blobKey);
                if (cached instanceof ArrayBuffer && cached.byteLength > 0) {
                    arrayBuffer = cached;
                }
            } catch (_) { /* fall back to handle */ }
        }
        if (!arrayBuffer && tabMeta.fileHandle && typeof tabMeta.fileHandle.getFile === "function") {
            try {
                const perm = typeof tabMeta.fileHandle.requestPermission === "function"
                    ? await tabMeta.fileHandle.requestPermission({ mode: "read" })
                    : "granted";
                if (perm === "granted") {
                    const file = await tabMeta.fileHandle.getFile();
                    arrayBuffer = await file.arrayBuffer();
                }
            } catch (_) { /* ignore */ }
        }
        if (!arrayBuffer) return false;

        return runSerialized(async () => {
            const cur = activeDoc();
            const canReuseEmpty = docs.size <= 1 && cur && isEmptyShell(cur);
            const doc = canReuseEmpty
                ? cur
                : createDocument({
                    title: tabMeta.title || "Untitled",
                    fileHandle: tabMeta.fileHandle || null,
                    sourcePath: tabMeta.sourcePath || null,
                    activate: true,
                    spare: false
                });
            doc.spare = false;
            doc.zoom = Number.isFinite(Number(tabMeta.zoom)) ? Number(tabMeta.zoom) : defaultZoom();
            if (typeof global.renderPDF === "function") {
                await global.renderPDF(arrayBuffer, false, { viewer: doc.viewer });
            }
            setDocTitle(doc, tabMeta.pdfName || tabMeta.title || "Untitled", tabMeta.fileHandle || null, tabMeta.sourcePath || undefined);
            await rememberDocBytes(arrayBuffer, doc);
            if (tabMeta.blobKey && tabMeta.blobKey !== doc.blobKey) {
                try { await global.GaIdb.sessionStore().del(tabMeta.blobKey); } catch (_) { /* ignore */ }
            }
            applyDoc(doc);
            return true;
        }, { maxWaitMs: 3000 });
    }

    async function restoreClosedWindowPayload(restoreId) {
        if (!restoreId || typeof global.localStorage === "undefined") return false;
        const key = RESTORE_WINDOW_LS_PREFIX + restoreId;
        let tabs = [];
        try {
            const raw = global.localStorage.getItem(key);
            global.localStorage.removeItem(key);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) tabs = parsed.filter(Boolean);
            }
        } catch (_) {
            tabs = [];
        }
        let restoredAny = false;
        for (const tabMeta of tabs) {
            if (await restoreTabFromMeta(tabMeta)) restoredAny = true;
        }
        return restoredAny;
    }

    async function reopenLastClosedTab() {
        if (!sessionOn() || !global.GaIdb) return false;
        const list = readClosedHistoryList();
        if (list.length === 0) return false;
        const entry = list.pop();
        writeClosedHistoryList(list);
        if (!entry) return false;

        if (entry.kind === "window" && Array.isArray(entry.tabs) && entry.tabs.length > 0) {
            if (typeof global.gaHostSupportsMultiWindowTabs === "function"
                && global.gaHostSupportsMultiWindowTabs()
                && typeof global.reopenClosedWindowViaHost === "function"
                && typeof global.localStorage !== "undefined") {
                const restoreId = "rw_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
                try {
                    global.localStorage.setItem(RESTORE_WINDOW_LS_PREFIX + restoreId, JSON.stringify(entry.tabs));
                    const hostRes = await global.reopenClosedWindowViaHost({
                        restoreId,
                        width: global.outerWidth,
                        height: global.outerHeight
                    });
                    if (hostRes && hostRes.ok) {
                        return true;
                    }
                    global.localStorage.removeItem(RESTORE_WINDOW_LS_PREFIX + restoreId);
                } catch (_) { /* fall back to restoring in current window */ }
            }

            let restoredAny = false;
            for (const tabMeta of entry.tabs) {
                if (await restoreTabFromMeta(tabMeta)) restoredAny = true;
            }
            if (!restoredAny && typeof global.customAlert === "function") {
                global.customAlert("Could not reopen the closed window (cached PDF bytes are no longer available).", "📄 Reopen Closed Tab");
            }
            return restoredAny;
        }

        const tabMeta = entry.tab || entry;
        const myWinId = getWindowKeyId();
        if (tabMeta && tabMeta.sourceWindowId && tabMeta.sourceWindowId !== myWinId
            && global.GaTabDrag && typeof global.GaTabDrag.reopenTabInRemoteWindow === "function") {
            const routed = await global.GaTabDrag.reopenTabInRemoteWindow(tabMeta.sourceWindowId, tabMeta);
            if (routed) return true;
        }

        const ok = await restoreTabFromMeta(tabMeta);
        if (!ok && typeof global.customAlert === "function") {
            global.customAlert("Could not reopen the closed tab (cached PDF bytes are no longer available).", "📄 Reopen Closed Tab");
        }
        return ok;
    }

    async function forgetDocBytes(docId) {
        if (!global.GaIdb || !docId) return;
        try {
            await global.GaIdb.sessionStore().del(blobKeyFor(docId));
        } catch (_) { /* ignore */ }
    }

    async function persistSession() {
        if (!sessionOn() || !global.GaIdb) return;
        // Secondary/detached windows must not overwrite the primary window's saved session
        if (isSecondaryWindow) return;
        if (sessionPersistHold) {
            // Keep prior-session metadata + blob keys intact until Restore/Dismiss
            return;
        }
        stashActive();
        const store = global.GaIdb.sessionStore();
        const key = cfg("sessionStoreKey", "workspace-v1");
        // Never persist spare/empty shells — hard-refresh only rehydrates real docs
        const tabDocs = Array.from(docs.values()).filter(
            (d) => (pageCountIn(d.viewer) > 0 || d.fileHandle) && !isSpareShell(d)
        );
        const payload = {
            v: 2,
            activeId: (tabDocs.some((d) => d.id === activeId) ? activeId : (tabDocs[0] && tabDocs[0].id)) || null,
            tabs: tabDocs.map((d) => ({
                id: d.id,
                title: d.title,
                pdfName: d.pdfName,
                zoom: d.zoom,
                // FileSystemFileHandle is structured-cloneable into IDB (when present)
                fileHandle: d.fileHandle || null,
                // PDF bytes cached separately under blobKey (see rememberDocBytes)
                blobKey: d.blobKey || (pageCountIn(d.viewer) > 0 ? blobKeyFor(d.id) : null),
                hasContent: pageCountIn(d.viewer) > 0,
                sourcePath: d.sourcePath || null
            }))
        };
        await store.set(key, payload);
    }

    async function readSessionPayloadFromIdb() {
        if (!global.GaIdb) return null;
        try {
            return await global.GaIdb.sessionStore().get(cfg("sessionStoreKey", "workspace-v1"));
        } catch (e) {
            console.warn("[workspace] session read failed", e);
            return null;
        }
    }

    /**
     * Show Restore/Dismiss bar for a frozen prior session.
     * @param {object} [payloadOverride] prefer frozen snapshot over a live IDB read
     */
    async function maybeOfferSessionRestore(payloadOverride) {
        if (!sessionOn() || !tabbed() || !global.GaIdb) return;
        if (document.getElementById("ga-session-restore-bar")) return;

        let payload = payloadOverride || pendingRestorePayload;
        if (!payload) {
            payload = await readSessionPayloadFromIdb();
        }
        payload = cloneSessionPayload(payload);
        if (!payload) return;

        // Don't offer to restore tabs the user already just opened (same file → noise + duplicate)
        payload = await filterPayloadExcludingOpen(payload);

        const n = countRestorableTabs(payload);
        if (n === 0) {
            // Nothing left that isn't already open — drop hold so live session can persist
            releaseSessionPersistHold();
            return;
        }

        // Freeze so Restore always uses *this* session, not a later overwrite
        pendingRestorePayload = payload;
        sessionPersistHold = true;

        const bar = document.createElement("div");
        bar.id = "ga-session-restore-bar";
        bar.style.cssText = [
            "position:fixed", "bottom:16px", "left:50%", "transform:translateX(-50%)",
            "z-index:100001", "display:flex", "align-items:center", "gap:12px",
            "padding:10px 16px", "border-radius:8px",
            "background:rgba(20,20,20,0.95)", "color:#eee",
            "box-shadow:0 8px 24px rgba(0,0,0,0.45)", "font:13px/1.3 system-ui,sans-serif",
            "border:1px solid rgba(0,170,255,0.45)"
        ].join(";");
        bar.innerHTML = `<span>Restore ${n} previous document tab(s)?</span>`;
        const yes = document.createElement("button");
        yes.textContent = "Restore";
        yes.style.cssText = "background:#0af;color:#111;border:none;border-radius:4px;padding:6px 12px;font-weight:700;cursor:pointer;";
        const no = document.createElement("button");
        no.textContent = "Dismiss";
        no.style.cssText = "background:transparent;color:#ccc;border:1px solid #555;border-radius:4px;padding:6px 12px;cursor:pointer;";
        let restoreBarTimer = null;
        const stopRestoreBarTimer = () => {
            if (restoreBarTimer) {
                clearTimeout(restoreBarTimer);
                restoreBarTimer = null;
            }
        };
        const armRestoreBarTimer = () => {
            const ms = Number(cfg("sessionRestoreBarTimeoutMs", 30000));
            if (!(ms > 0)) return;
            stopRestoreBarTimer();
            restoreBarTimer = setTimeout(() => {
                restoreBarTimer = null;
                if (!bar.isConnected) return;
                bar.remove();
                releaseSessionPersistHold();
            }, ms);
        };

        yes.addEventListener("click", async () => {
            stopRestoreBarTimer();
            bar.remove();
            yes.disabled = true;
            no.disabled = true;
            // Soft gate + toast only (no full-screen dim) so multi-page restores
            // stream pages like a normal open; save/print still blocked.
            let ownsGate = false;
            try {
                if (typeof global.beginDocGate === "function") {
                    global.beginDocGate("session-restore");
                    ownsGate = true;
                }
                if (typeof global.setDocLoadStatus === "function") {
                    global.setDocLoadStatus(
                        `Restoring ${n} document(s)…  ·  Save/print wait until done`
                    );
                }
                await restoreSession({ forcePrompt: true, payload: pendingRestorePayload });
            } finally {
                if (ownsGate && typeof global.endDocGate === "function") {
                    try { global.endDocGate(); } catch (_) { /* ignore */ }
                } else if (typeof global.setDocLoadStatus === "function") {
                    global.setDocLoadStatus(null);
                }
                releaseSessionPersistHold();
            }
        });
        no.addEventListener("click", () => {
            stopRestoreBarTimer();
            bar.remove();
            // User keeps only what they just opened; allow session to update
            releaseSessionPersistHold();
        });
        bar.addEventListener("pointerenter", stopRestoreBarTimer);
        bar.addEventListener("pointerleave", armRestoreBarTimer);
        bar.addEventListener("focusin", stopRestoreBarTimer);
        bar.addEventListener("focusout", (e) => {
            if (e.relatedTarget && bar.contains(e.relatedTarget)) return;
            armRestoreBarTimer();
        });
        bar.appendChild(yes);
        bar.appendChild(no);
        document.body.appendChild(bar);
        armRestoreBarTimer();
    }

    /**
     * Restore tabs that still have a FileSystemFileHandle (+ re-request permission).
     * @param {{ forcePrompt?: boolean, payload?: object }} [opts]
     */
    async function restoreSession(opts = {}) {
        return runSerialized(() => restoreSessionUnlocked(opts));
    }

    async function restoreSessionUnlocked(opts = {}) {
        if (!sessionOn() || !tabbed() || !global.GaIdb) return false;
        if (!global.isSecureContext) {
            console.info("[workspace] session restore skipped (insecure context)");
            return false;
        }

        // Prefer explicit / frozen payload (startup open must not replace prior session)
        let payload = opts.payload || pendingRestorePayload || null;
        if (!payload) {
            payload = await readSessionPayloadFromIdb();
        }
        payload = cloneSessionPayload(payload);
        if (!payload || !Array.isArray(payload.tabs) || payload.tabs.length === 0) return false;

        // Skip tabs already open (re-open same file must not create a twin)
        payload = await filterPayloadExcludingOpen(payload);

        // Restorable = has handle and/or cached PDF bytes
        const restorable = payload.tabs.filter(
            (t) => t && (t.fileHandle || t.blobKey || t.hasContent)
        );
        if (restorable.length === 0) return false;

        const store = global.GaIdb.sessionStore();
        let restored = 0;
        let needsGesture = false;
        /** @type {Map<string, string>} old session tab id → new live doc id */
        const idMap = new Map();
        let lastRestoredId = null;

        for (const t of restorable) {
            try {
                let arrayBuffer = null;
                let handle = t.fileHandle || null;
                let title = t.title || t.pdfName || "document.pdf";

                // 1) Prefer live file handle (fresh bytes from disk)
                if (handle && typeof handle.getFile === "function") {
                    let perm = "granted";
                    if (handle.queryPermission) {
                        try {
                            perm = await withTimeout(handle.queryPermission({ mode: "read" }), 2000, "prompt");
                        } catch (_) {
                            perm = "denied";
                        }
                    }
                    if (perm !== "granted") {
                        // Only requestPermission when triggered by an explicit user gesture (Restore button).
                        // Calling requestPermission during startup without a gesture can hang in PWAs.
                        if (opts.forcePrompt && handle.requestPermission) {
                            try {
                                perm = await withTimeout(handle.requestPermission({ mode: "read" }), 15000, "denied");
                            } catch (_) {
                                perm = "denied";
                            }
                        }
                    }
                    if (perm === "granted") {
                        try {
                            const file = await withTimeout(handle.getFile(), 5000, null);
                            if (file) {
                                arrayBuffer = await file.arrayBuffer();
                                title = file.name || title;
                            }
                        } catch (e) {
                            console.warn("[workspace] handle.getFile failed, trying blob cache", e);
                            arrayBuffer = null;
                        }
                    } else {
                        needsGesture = true;
                    }
                }

                // 2) Fallback: PDF bytes cached in IndexedDB
                const tryKeys = [t.blobKey, t.id ? blobKeyFor(t.id) : null].filter(Boolean);
                for (let ki = 0; !arrayBuffer && ki < tryKeys.length; ki++) {
                    try {
                        const cached = await store.get(tryKeys[ki]);
                        if (cached instanceof ArrayBuffer) arrayBuffer = cached;
                        else if (cached && cached.buffer) {
                            arrayBuffer = cached.buffer.slice(
                                cached.byteOffset || 0,
                                (cached.byteOffset || 0) + cached.byteLength
                            );
                        }
                    } catch (e) {
                        console.warn("[workspace] blob cache read failed", e);
                    }
                }

                if (!arrayBuffer) {
                    if (handle) needsGesture = true;
                    continue;
                }

                const doc = createDocument({
                    title,
                    fileHandle: handle,
                    activate: false,
                    spare: false,
                    sourcePath: t.sourcePath || null
                });
                if (t.id) idMap.set(t.id, doc.id);
                lastRestoredId = doc.id;

                // Re-key blob under new id if we created a fresh id
                if (t.blobKey && t.id && doc.id !== t.id) {
                    doc.blobKey = blobKeyFor(doc.id);
                    try {
                        await store.set(doc.blobKey, arrayBuffer.slice(0));
                    } catch (_) { /* ignore */ }
                } else {
                    doc.blobKey = t.blobKey || blobKeyFor(doc.id);
                }
                doc.zoom = Number(t.zoom) > 0 ? Number(t.zoom) : defaultZoom();
                doc.pdfName = title;
                setDocTitle(doc, title, handle, t.sourcePath || undefined);

                // Soft toast only — never full-screen dim during restore
                if (typeof global.setDocLoadStatus === "function") {
                    const label = title || "document";
                    global.setDocLoadStatus(
                        `Restoring ${restored + 1}/${restorable.length}: ${label}  ·  Save/print wait until done`
                    );
                }

                // Activate so history/thumbnails apply, but pin render to this doc's viewer
                stashActive();
                applyDoc(doc);
                if (typeof global.renderPDF === "function") {
                    await global.renderPDF(arrayBuffer, false, { viewer: doc.viewer });
                }
                // Re-apply title after render (render/stash must not clobber it)
                setDocTitle(doc, title, handle, t.sourcePath || undefined);
                await rememberDocBytes(arrayBuffer, doc);
                restored += 1;
            } catch (err) {
                console.warn("[workspace] failed to restore tab", t && t.title, err);
            }
        }

        // If nothing restored but handles need permission, surface the restore bar
        if (restored === 0 && needsGesture && !opts.forcePrompt) {
            return false;
        }

        if (restored > 0) {
            // Leave spare empty shells in place (hidden from tab bar) so we always
            // have a pane anchor — no flash of Untitled/document.pdf tabs.
            // Map old active id → new live id (createDocument always mints new ids)
            const wantOld = payload.activeId;
            const wantNew = (wantOld && idMap.get(wantOld)) || lastRestoredId;
            if (wantNew && docs.has(wantNew)) {
                activateDocument(wantNew);
            } else if (lastRestoredId) {
                activateDocument(lastRestoredId);
            }
            // Ensure any pre-restore bootstrap shell is marked spare + stays empty-hidden
            docs.forEach((d) => {
                if (isEmptyShell(d) && isPlaceholderName(d.title || d.pdfName)) {
                    d.spare = true;
                }
            });
            renderTabBar();
        }

        return restored > 0;
    }

    /**
     * Open File / FileSystemFileHandle list as new tab(s) (or replace if !tabbed).
     * @param {Array<File|{file:File, handle?:FileSystemFileHandle}>} items
     * @param {{ replaceActive?: boolean }} [opts]
     */
    async function openFilesAsTabs(items, opts = {}) {
        const list = Array.from(items || []).filter(Boolean);
        if (list.length === 0) return;
        noteStartupOpen(list.length);
        // Never let a stalled background restore op deadlock an explicit user tab-open
        const maxWaitMs = opts && opts.interactive ? 1500 : 10000;
        return runSerialized(() => openFilesAsTabsUnlocked(items, opts), { maxWaitMs });
    }

    async function openFilesAsTabsUnlocked(items, opts = {}) {
        const list = Array.from(items || []).filter(Boolean);
        if (list.length === 0) return;

        const pathOf = (file, extra) => (typeof global.fileSourcePath === "function")
            ? global.fileSourcePath(file, extra)
            : ((file && (file.path || file._sourcePath)) || extra || "");
        const normalized = list.map((item) => {
            if (item instanceof File) return { file: item, handle: null, sourcePath: pathOf(item) };
            if (item && item.file) {
                return {
                    file: item.file,
                    handle: item.handle || null,
                    sourcePath: pathOf(item.file, item.sourcePath)
                };
            }
            return null;
        }).filter(Boolean);

        const total = normalized.length;
        const hasConvertible = normalized.some((item) =>
            (typeof global.needsPdfConversion === "function" && global.needsPdfConversion(item.file))
            || (typeof global.isDocxFile === "function" && global.isDocxFile(item.file))
        );
        // Multi-file open/combine or DOCX/Excel conversion can take a while; block UI so users don't save early.
        const showBusy = (total > 1 || hasConvertible) && typeof global.showLoading === "function";

        try {
            if (hasConvertible) {
                for (let i = 0; i < normalized.length; i++) {
                    const item = normalized[i];
                    if (typeof global.isDocxFile === "function" && global.isDocxFile(item.file) && typeof global.convertDocxToPdfFile === "function") {
                        item.file = await global.convertDocxToPdfFile(item.file, {
                            onProgress: (msg) => {
                                if (typeof global.showLoading === "function") global.showLoading(msg);
                            }
                        });
                        // Never bind a .docx handle/sourcePath to a converted PDF
                        item.handle = null;
                        item.sourcePath = "";
                    } else if (typeof global.isExcelFile === "function" && global.isExcelFile(item.file) && typeof global.convertExcelToPdfFile === "function") {
                        item.file = await global.convertExcelToPdfFile(item.file, {
                            onProgress: (msg) => {
                                if (typeof global.showLoading === "function") global.showLoading(msg);
                            }
                        });
                        // Never bind an Excel handle/sourcePath to a converted PDF
                        item.handle = null;
                        item.sourcePath = "";
                    }
                }
            }

            if (showBusy) {
                global.showLoading(total > 1 ? `Loading file 1 of ${total}…` : `Loading ${normalized[0].file.name}…`);
            }

            if (!tabbed() || opts.replaceActive) {
                const doc = ensureActiveDocument();
                const first = normalized[0];
                setDocTitle(doc, first.file.name, first.handle, first.sourcePath || undefined);
                if (typeof global.renderPDF === "function") {
                    await global.renderPDF(await first.file.arrayBuffer(), false, { viewer: doc.viewer });
                }
                for (let i = 1; i < normalized.length; i++) {
                    if (showBusy) {
                        global.showLoading(`Appending PDF ${i + 1} of ${total}…`);
                    }
                    await global.renderPDF(await normalized[i].file.arrayBuffer(), true, { viewer: doc.viewer });
                }
                setDocTitle(doc, first.file.name, first.handle, first.sourcePath || undefined);
                schedulePersist();
                return;
            }

            for (let i = 0; i < normalized.length; i++) {
                if (showBusy) {
                    global.showLoading(`Opening PDF ${i + 1} of ${total}…`);
                }
                const { file, handle, sourcePath } = normalized[i];
                let doc = activeDoc();
                const emptyActive = doc && pageCountIn(doc.viewer) === 0;
                if (i === 0 && emptyActive) {
                    setDocTitle(doc, file.name, handle, sourcePath || undefined);
                } else {
                    doc = createDocument({ title: file.name, fileHandle: handle, activate: true, sourcePath: sourcePath || null });
                    setDocTitle(doc, file.name, handle, sourcePath || undefined);
                }
                // Pin this doc's viewer so a concurrent restore/switch cannot steal pages
                await global.renderPDF(await file.arrayBuffer(), false, { viewer: doc.viewer });
                setDocTitle(doc, file.name, handle, sourcePath || undefined);
                // Ensure this tab is the one the user sees after open
                if (doc.id !== activeId) {
                    activateDocument(doc.id);
                }
            }
            schedulePersist();
        } finally {
            if (showBusy && typeof global.hideLoading === "function") {
                global.hideLoading();
            }
        }
    }

    /**
     * launchQueue / File Handling API consumer.
     */
    function initLaunchQueue() {
        if (!cfg("enableLaunchQueue", true)) return;
        if (!("launchQueue" in global) || !global.launchQueue || typeof global.launchQueue.setConsumer !== "function") {
            return;
        }

        global.launchQueue.setConsumer(async (launchParams) => {
            try {
                if (!launchParams || !launchParams.files || launchParams.files.length === 0) return;
                const items = [];
                for (const handle of launchParams.files) {
                    try {
                        // Handles may be FileSystemFileHandle
                        if (handle && typeof handle.getFile === "function") {
                            const file = await handle.getFile();
                            items.push({ file, handle });
                        }
                    } catch (e) {
                        console.warn("[workspace] launchQueue handle failed", e);
                    }
                }
                if (items.length === 0) return;

                const urlParams = new URLSearchParams(global.location.search);
                const isCombineMode = urlParams.get("mode") === "combine";
                noteStartupOpen(items.length);

                if (isCombineMode && items.length > 1) {
                    await runSerialized(async () => {
                        const total = items.length;
                        const showBusy = typeof global.showLoading === "function";
                        try {
                            if (showBusy) {
                                global.showLoading(`Combining PDF 1 of ${total}…`);
                            }
                            const doc = ensureActiveDocument();
                            setDocTitle(doc, items[0].file.name, items[0].handle,
                                (typeof global.fileSourcePath === "function" ? global.fileSourcePath(items[0].file) : "") || undefined);
                            await global.renderPDF(await items[0].file.arrayBuffer(), false, {
                                viewer: doc.viewer
                            });
                            for (let i = 1; i < items.length; i++) {
                                if (showBusy) {
                                    global.showLoading(`Combining PDF ${i + 1} of ${total}…`);
                                }
                                await global.renderPDF(await items[i].file.arrayBuffer(), true, {
                                    viewer: doc.viewer
                                });
                            }
                            setDocTitle(doc, items[0].file.name, items[0].handle,
                                (typeof global.fileSourcePath === "function" ? global.fileSourcePath(items[0].file) : "") || undefined);
                            try {
                                global.history.replaceState({}, document.title, global.location.pathname || "./");
                            } catch (_) { /* ignore */ }
                            schedulePersist();
                        } finally {
                            if (showBusy && typeof global.hideLoading === "function") {
                                global.hideLoading();
                            }
                        }
                    });
                    return;
                }

                await openFilesAsTabs(items);
            } catch (err) {
                console.error("[workspace] launchQueue consumer error", err);
            }
        });
    }

    /**
     * Apply feature flags from config to chrome (OCR, form mode, tabs).
     */
    function applyConfigToChrome() {
        const ocrBtn = document.getElementById("ocrBtn");
        if (ocrBtn) {
            ocrBtn.style.display = cfg("disableOCR", false) ? "none" : "";
        }

        const formSwitch = document.getElementById("workspaceModeSwitch");
        if (formSwitch) {
            formSwitch.style.display = cfg("enableFormMode", true) ? "" : "none";
        }

        // Zoom limits from config
        if (global.APP) {
            if (cfg("minZoom") != null) global.APP.MIN_ZOOM = Number(cfg("minZoom", 0.5));
            if (cfg("maxZoom") != null) global.APP.MAX_ZOOM = Number(cfg("maxZoom", 3.0));
            if (cfg("zoomStep") != null) global.APP.ZOOM_STEP = Number(cfg("zoomStep", 0.25));
        }

        renderTabBar();
    }

    /**
     * Bootstrap after all deferred app scripts have loaded.
     */
    async function bootstrap() {
        if (bootstrapped) return;
        bootstrapped = true;

        // Migrate legacy #viewer into workspace if present
        const root = workspaceRoot();
        let legacy = document.getElementById("viewer");
        if (legacy && !legacy.dataset.docId) {
            // Wrap as first document
            const id = uid();
            legacy.dataset.docId = id;
            legacy.classList.add("doc-viewer", "is-active-doc");
            if (legacy.parentNode !== root) {
                root.appendChild(legacy);
            }
            const doc = {
                id,
                title: "Untitled",
                viewer: legacy,
                zoom: global.currentZoom || defaultZoom(),
                scrollTop: 0,
                pdfName: (global.currentPdfName && !isPlaceholderName(global.currentPdfName))
                    ? global.currentPdfName
                    : "Untitled",
                fileHandle: null,
                undoStack: (global.historyEngine && global.historyEngine.undoStack) || [],
                redoStack: (global.historyEngine && global.historyEngine.redoStack) || [],
                savePoint: (global.historyEngine && global.historyEngine.savePoint) || 0,
                workspaceMode: (global.APP && global.APP.workspaceMode) || "editor",
                currentMode: (global.APP && global.APP.currentMode) || "select",
                sourcePdfBuffers: null,
                dirty: false,
                // Hidden until content is loaded or it's the only document
                spare: true
            };
            docs.set(id, doc);
            activeId = id;
            if (global.APP && global.APP.DOM) global.APP.DOM.viewer = legacy;
        } else if (docs.size === 0) {
            createDocument({ title: "Untitled", activate: true, spare: true });
        }

        // Apply default zoom for empty docs
        if (pageCountIn(activeDoc() && activeDoc().viewer) === 0) {
            global.currentZoom = defaultZoom();
            if (typeof global.setZoom === "function") global.setZoom(global.currentZoom);
        }

        applyConfigToChrome();
        initLaunchQueue();

        // Freeze prior session *before* any startup open can schedulePersist()
        // over it. Restore must use this snapshot (blob keys stay valid in IDB).
        let priorSession = null;
        if (!isSecondaryWindow && tabbed() && sessionOn() && global.GaIdb) {
            try {
                priorSession = cloneSessionPayload(await readSessionPayloadFromIdb());
            } catch (_) {
                priorSession = null;
            }
            if (countRestorableTabs(priorSession) > 0) {
                pendingRestorePayload = priorSession;
                sessionPersistHold = true;
            }
        }

        if (initialHandoffId) {
            noteStartupOpen(1);
            try {
                const imported = await importHandoffTab(initialHandoffId, {
                    activate: true,
                    replaceEmptySingle: true
                });
                if (imported && imported.ok && global.GaTabDrag && typeof global.GaTabDrag.notifyHandoffClaimed === "function") {
                    global.GaTabDrag.notifyHandoffClaimed(initialHandoffId);
                }
            } catch (err) {
                console.warn("[workspace] initial handoff import failed", err);
            }
        } else if (initialRestoreWindowId) {
            noteStartupOpen(1);
            try {
                await restoreClosedWindowPayload(initialRestoreWindowId);
            } catch (err) {
                console.warn("[workspace] initial restoreWindow failed", err);
            }
        }

        // --- Startup open window ---
        // Let the desktop shell / launchQueue deliver "open this file" *before*
        // silent session restore. Racing the two produced blank left tabs and
        // wrong tab titles (pages rendered into the restored pane, name stuck).
        global.__GA_WORKSPACE_ACCEPTING_STARTUP_OPENS__ = true;
        global.dispatchEvent(new CustomEvent("ga-workspace-accepting-opens"));

        // Short window for shell ready → open-files; extended if an open arrives.
        await waitForStartupOpens((initialHandoffId || initialRestoreWindowId) ? 50 : 350);

        // Wait for any in-flight open (serialized) to finish before restore
        await opChain.catch(() => {});

        global.__GA_WORKSPACE_ACCEPTING_STARTUP_OPENS__ = false;
        const openedAtStartup = startupOpenCount > 0;
        const priorN = countRestorableTabs(priorSession);

        // Session restore (tabbed + enabled only, primary window only).
        // If the user launched by opening a file, do NOT silent-restore old tabs
        // under/over that open — offer a restore bar instead (using frozen payload).
        if (!isSecondaryWindow && tabbed() && sessionOn()) {
            if (openedAtStartup) {
                if (priorN > 0) {
                    try {
                        await maybeOfferSessionRestore(priorSession);
                    } catch (e) {
                        console.warn("[workspace] maybeOfferSessionRestore", e);
                        releaseSessionPersistHold();
                    }
                } else {
                    // Nothing to restore — allow session to track the new open
                    sessionPersistHold = false;
                    pendingRestorePayload = null;
                    schedulePersist();
                }
            } else {
                try {
                    const ok = priorN > 0
                        ? await restoreSession({ payload: priorSession })
                        : false;
                    sessionPersistHold = false;
                    pendingRestorePayload = null;
                    if (ok) {
                        schedulePersist();
                    } else if (priorN > 0) {
                        // Needs gesture / partial — offer bar with frozen payload
                        await maybeOfferSessionRestore(priorSession);
                    }
                } catch (e) {
                    console.warn("[workspace] restoreSession", e);
                    try {
                        await maybeOfferSessionRestore(priorSession);
                    } catch (_) { /* ignore */ }
                }
            }
        }

        // Persist on page hide (primary saves live session; secondary archives closed tabs)
        window.addEventListener("pagehide", () => {
            stashActive();
            if (!sessionOn()) return;
            if (isSecondaryWindow) {
                archiveClosedPeerWindow(getWindowKeyId());
            } else {
                persistSession().catch(() => {});
            }
        });

        // Keep dirty dots fresh on any history record (instruction tape or legacy)
        if (global.historyEngine && !global.historyEngine.__gaWorkspacePatched) {
            const origPush = global.historyEngine.push.bind(global.historyEngine);
            const origRecord = global.historyEngine.record
                ? global.historyEngine.record.bind(global.historyEngine)
                : null;
            global.historyEngine.push = function patchedPush(action) {
                const r = origPush(action);
                renderTabBar();
                schedulePersist();
                return r;
            };
            if (origRecord) {
                global.historyEngine.record = function patchedRecord(inst) {
                    const r = origRecord(inst);
                    renderTabBar();
                    schedulePersist();
                    return r;
                };
            }
            global.historyEngine.__gaWorkspacePatched = true;
        }

        global.__GA_WORKSPACE_READY__ = true;
        global.dispatchEvent(new CustomEvent("ga-workspace-ready"));
        console.log(
            "[workspace] ready — tabbed:", tabbed(),
            "version:", cfg("version", "?"),
            "startupOpens:", startupOpenCount
        );
    }

    global.GaWorkspace = {
        tabbed,
        bootstrap,
        createDocument,
        ensureActiveDocument,
        activateDocument,
        closeDocument,
        closeActiveDocument,
        closeAllDocuments,
        setActiveTitle,
        setDocTitle,
        setActiveFileHandle,
        openFilesAsTabs,
        restoreSession,
        persistSession,
        rememberDocBytes,
        renderTabBar,
        updateDocumentTitle,
        appTitleWithVersion,
        displayVersion,
        applyConfigToChrome,
        stashActive,
        noteStartupOpen,
        signalNoStartupOpens,
        getVisibleDocs,
        reorderDocument,
        serializeDocForHandoff,
        importHandoffTab,
        isSecondaryWindow: () => isSecondaryWindow,
        promoteToPrimaryWindow,
        archiveClosedPeerWindow,
        syncLiveWindowSnapshot,
        migrateWindowSnapshotKey,
        restoreTabFromMeta,
        restoreClosedWindowPayload,
        reopenLastClosedTab,
        hasClosedTabs,
        getActiveId: () => activeId,
        getDocs: () => docs,
        activeDoc,
        pageCountIn,
        /** Active viewer page count */
        activePageCount: () => {
            const d = activeDoc();
            return d ? pageCountIn(d.viewer) : 0;
        }
    };
})(typeof window !== "undefined" ? window : globalThis);
