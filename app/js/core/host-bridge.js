// ==========================================
// host-bridge.js: Desktop shell integration
// WebView2 (Windows) + future hosts. Browser PWA uses launchQueue in io.js / workspace.js.
// ==========================================

function escapeHtmlHost(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
}

/**
 * Open files delivered by a native shell.
 * entries: [{ name: "doc.pdf", url: "https://ga-open.local/...." }]
 * Host maps a temp folder so large files avoid base64 postMessage limits.
 */
window.openFromHostUrls = async function (entries) {
    if (!Array.isArray(entries) || entries.length === 0) return;

    const files = [];
    for (const entry of entries) {
        if (!entry || !entry.url || !entry.name) continue;
        try {
            const res = await fetch(entry.url);
            if (!res.ok) throw new Error("HTTP " + res.status);
            const blob = await res.blob();
            const lower = String(entry.name).toLowerCase();
            const type = lower.endsWith(".pdf")
                ? "application/pdf"
                : (lower.endsWith(".docx")
                    ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    : (lower.endsWith(".xlsx")
                        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                        : (lower.endsWith(".xlsm")
                            ? "application/vnd.ms-excel.sheet.macroEnabled.12"
                            : (lower.endsWith(".xls")
                                ? "application/vnd.ms-excel"
                                : (lower.endsWith(".csv")
                                    ? "text/csv"
                                    : (lower.endsWith(".gapdf") ? "application/octet-stream" : (blob.type || "application/octet-stream")))))));
            const file = new File([blob], entry.name, { type: type });
            if (entry.path && typeof window.stampFileSourcePath === "function") {
                window.stampFileSourcePath(file, entry.path);
            }
            files.push(file);
        } catch (err) {
            console.error("openFromHostUrls failed for", entry.name, err);
            if (typeof window.customAlert === "function") {
                await window.customAlert("Could not open: " + escapeHtmlHost(entry.name) + "<br>" + escapeHtmlHost(err && err.message ? err.message : err));
            }
        }
    }

    if (files.length === 0) return;

    // Mark startup opens so workspace can skip silent session restore under them
    if (window.GaWorkspace && typeof window.GaWorkspace.noteStartupOpen === "function") {
        window.GaWorkspace.noteStartupOpen(files.length);
    } else {
        window.__GA_STARTUP_OPEN_COUNT__ = (window.__GA_STARTUP_OPEN_COUNT__ || 0) + files.length;
    }

    // Prefer multi-tab open when enabled (each host file → its own tab)
    if (window.GaWorkspace && window.GaWorkspace.tabbed && window.GaWorkspace.tabbed()
        && typeof window.GaWorkspace.openFilesAsTabs === "function") {
        await window.GaWorkspace.openFilesAsTabs(files.map((f) => ({
            file: f,
            handle: null,
            sourcePath: (typeof window.fileSourcePath === "function" ? window.fileSourcePath(f) : "") || null
        })));
    } else if (typeof window.processPdfFiles === "function") {
        await window.processPdfFiles(files, false);
    } else {
        console.error("processPdfFiles not available yet");
    }
};

window.__GA_SHELL__ = null;

(function initHostBridge() {
    // Microsoft Edge WebView2 injects chrome.webview
    const wv = window.chrome && window.chrome.webview;
    if (!wv) return;

    window.__GA_SHELL__ = "webview2";
    console.log("GA host bridge: WebView2");

    const pendingDocxRequests = new Map();
    const pendingExcelRequests = new Map();
    let docxReqSeq = 1;

    function arrayBufferToBase64(buf) {
        const bytes = new Uint8Array(buf);
        const chunkSize = 0x8000;
        let binary = "";
        for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
        }
        return btoa(binary);
    }

    /**
     * Ask the Windows WebView2 shell to convert a .docx file to PDF natively
     * via Microsoft Word (or LibreOffice fallback). Returns { bytes, engine } or null.
     */
    window.convertDocxViaHost = async function (file) {
        if (!file || window.__GA_SHELL__ !== "webview2") return null;
        const requestId = "docx_" + Date.now() + "_" + (docxReqSeq++);
        const sourcePath = (typeof window.fileSourcePath === "function" ? window.fileSourcePath(file) : "") || "";

        let base64 = null;
        if (!sourcePath) {
            const ab = await file.arrayBuffer();
            base64 = arrayBufferToBase64(ab);
        }

        const result = await new Promise((resolve) => {
            const timer = setTimeout(() => {
                pendingDocxRequests.delete(requestId);
                resolve({ ok: false, error: "Host DOCX conversion timed out." });
            }, 50000);

            pendingDocxRequests.set(requestId, (msg) => {
                clearTimeout(timer);
                pendingDocxRequests.delete(requestId);
                resolve(msg);
            });

            try {
                wv.postMessage({
                    type: "convert-docx",
                    requestId,
                    name: file.name || "document.docx",
                    path: sourcePath || null,
                    base64
                });
            } catch (err) {
                clearTimeout(timer);
                pendingDocxRequests.delete(requestId);
                resolve({ ok: false, error: err && err.message ? err.message : String(err) });
            }
        });

        if (!result || !result.ok || !result.url) {
            console.warn("[host-bridge] native DOCX conversion unavailable/failed:", result && result.error);
            return null;
        }

        const res = await fetch(result.url);
        if (!res.ok) {
            console.warn("[host-bridge] failed to fetch converted PDF:", res.status);
            return null;
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        return { bytes, engine: result.engine || "native" };
    };

    /**
     * Ask the Windows WebView2 shell to convert an Excel/CSV file to PDF natively
     * via Microsoft Excel (or LibreOffice fallback). Returns { bytes, engine } or null.
     */
    window.convertExcelViaHost = async function (file) {
        if (!file || window.__GA_SHELL__ !== "webview2") return null;
        const requestId = "excel_" + Date.now() + "_" + (docxReqSeq++);
        const sourcePath = (typeof window.fileSourcePath === "function" ? window.fileSourcePath(file) : "") || "";

        let base64 = null;
        if (!sourcePath) {
            const ab = await file.arrayBuffer();
            base64 = arrayBufferToBase64(ab);
        }

        const result = await new Promise((resolve) => {
            const timer = setTimeout(() => {
                pendingExcelRequests.delete(requestId);
                resolve({ ok: false, error: "Host Excel conversion timed out." });
            }, 50000);

            pendingExcelRequests.set(requestId, (msg) => {
                clearTimeout(timer);
                pendingExcelRequests.delete(requestId);
                resolve(msg);
            });

            try {
                wv.postMessage({
                    type: "convert-excel",
                    requestId,
                    name: file.name || "spreadsheet.xlsx",
                    path: sourcePath || null,
                    base64
                });
            } catch (err) {
                clearTimeout(timer);
                pendingExcelRequests.delete(requestId);
                resolve({ ok: false, error: err && err.message ? err.message : String(err) });
            }
        });

        if (!result || !result.ok || !result.url) {
            console.warn("[host-bridge] native Excel conversion unavailable/failed:", result && result.error);
            return null;
        }

        const res = await fetch(result.url);
        if (!res.ok) {
            console.warn("[host-bridge] failed to fetch converted Excel PDF:", res.status);
            return null;
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        return { bytes, engine: result.engine || "native" };
    };

    wv.addEventListener("message", async (event) => {
        let msg = event.data;
        if (typeof msg === "string") {
            try { msg = JSON.parse(msg); } catch (_) { return; }
        }
        if (!msg || typeof msg !== "object") return;

        if (msg.type === "open-files" && Array.isArray(msg.files)) {
            await window.openFromHostUrls(msg.files);
        } else if (msg.type === "convert-docx-result" && msg.requestId) {
            const cb = pendingDocxRequests.get(msg.requestId);
            if (cb) cb(msg);
        } else if (msg.type === "convert-excel-result" && msg.requestId) {
            const cb = pendingExcelRequests.get(msg.requestId);
            if (cb) cb(msg);
        }
    });

    /**
     * Only signal ready once the workspace is accepting startup opens.
     * Signaling too early races session restore and produces blank/wrong-named tabs.
     */
    const signalReady = () => {
        try {
            wv.postMessage({ type: "ready" });
        } catch (e) {
            console.warn("host ready signal failed", e);
        }
    };

    const whenAcceptingOpens = (cb) => {
        if (window.__GA_WORKSPACE_ACCEPTING_STARTUP_OPENS__
            || window.__GA_WORKSPACE_READY__) {
            cb();
            return;
        }
        const onAccept = () => cb();
        window.addEventListener("ga-workspace-accepting-opens", onAccept, { once: true });
        // Fallback: full ready (restore already done)
        window.addEventListener("ga-workspace-ready", onAccept, { once: true });
    };

    whenAcceptingOpens(() => {
        // Defer one tick so listeners on the same event can run first
        setTimeout(signalReady, 0);
    });
})();
