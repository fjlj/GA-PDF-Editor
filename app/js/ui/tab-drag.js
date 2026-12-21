/**
 * tab-drag.js — browser-style draggable tabs:
 * - Reorder tabs within #docTabBar
 * - Drag a tab out of the window to spawn a new instance (WebView2 window or Web popup)
 * - Drag a tab into another window's #docTabBar to re-dock it
 * - Right-click tab context menu (Move to New Window / Move to Window / Close)
 */
(function (global) {
    "use strict";

    const MIME_TAB = "application/x-ga-tab";
    const CHANNEL_NAME = "ga-pdf-editor-tabs-v1";

    let windowId = "web_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
    let channel = null;
    let activeDrag = null;
    let dropIndicatorEl = null;
    let contextMenuEl = null;
    let contextMenuCloseCleanup = null;

    const pendingClaimWaiters = new Map();
    const pendingTransferReadyWaiters = new Map();
    const pendingRemoteReopenWaiters = new Map();
    const pendingWindowPings = [];

    function escapeHtml(s) {
        return String(s || "").replace(/[&<>"']/g, (c) => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        }[c]));
    }

    function getChannel() {
        if (channel) return channel;
        if (typeof global.BroadcastChannel !== "function") return null;
        try {
            channel = new global.BroadcastChannel(CHANNEL_NAME);
            channel.addEventListener("message", (event) => {
                handleChannelMessage(event && event.data);
            });
        } catch (_) {
            channel = null;
        }
        return channel;
    }

    function postChannel(msg) {
        const ch = getChannel();
        if (!ch || !msg) return;
        try {
            ch.postMessage(msg);
        } catch (_) { /* ignore */ }
    }

    function currentWindowTitle() {
        const ws = global.GaWorkspace;
        const doc = ws && typeof ws.activeDoc === "function" ? ws.activeDoc() : null;
        return (doc && doc.title) ? doc.title : (document.title || "GA PDF Editor");
    }

    async function handleChannelMessage(msg) {
        if (!msg || typeof msg !== "object") return;

        if (msg.type === "handoff-claimed" && msg.handoffId) {
            const resolve = pendingClaimWaiters.get(msg.handoffId);
            if (resolve) {
                pendingClaimWaiters.delete(msg.handoffId);
                resolve(true);
            }
            return;
        }

        if (msg.type === "ping-windows" && msg.requesterId && msg.requesterId !== windowId) {
            postChannel({
                type: "pong-windows",
                requesterId: msg.requesterId,
                windowId,
                title: currentWindowTitle()
            });
            return;
        }

        if (msg.type === "pong-windows" && msg.requesterId === windowId && msg.windowId) {
            pendingWindowPings.forEach((fn) => {
                try { fn({ windowId: msg.windowId, title: msg.title || "GA PDF Editor" }); } catch (_) { /* ignore */ }
            });
            return;
        }

        if (msg.type === "focus-web-window" && msg.windowId === windowId) {
            try { global.focus(); } catch (_) { /* ignore */ }
            return;
        }

        if (msg.type === "request-tab-transfer" && msg.fromWindowId === windowId && msg.docId && msg.transferId) {
            try {
                const ws = global.GaWorkspace;
                if (!ws || typeof ws.serializeDocForHandoff !== "function") {
                    throw new Error("Workspace handoff unavailable.");
                }
                const { handoffId } = await ws.serializeDocForHandoff(msg.docId);
                postChannel({
                    type: "tab-transfer-ready",
                    transferId: msg.transferId,
                    fromWindowId: windowId,
                    toWindowId: msg.toWindowId,
                    handoffId
                });
            } catch (err) {
                postChannel({
                    type: "tab-transfer-ready",
                    transferId: msg.transferId,
                    fromWindowId: windowId,
                    toWindowId: msg.toWindowId,
                    error: err && err.message ? err.message : String(err)
                });
            }
            return;
        }

        if (msg.type === "tab-transfer-ready" && msg.toWindowId === windowId && msg.transferId) {
            const resolve = pendingTransferReadyWaiters.get(msg.transferId);
            if (resolve) {
                pendingTransferReadyWaiters.delete(msg.transferId);
                resolve(msg);
            }
            return;
        }

        if (msg.type === "tab-transfer-complete" && msg.fromWindowId === windowId && msg.docId) {
            if (activeDrag && activeDrag.docId === msg.docId) {
                activeDrag.droppedInApp = true;
            }
            if (msg.ok) {
                await closeSourceTabAfterTransfer(msg.docId);
            }
            return;
        }

        if (msg.type === "primary-closing" && msg.fromWindowId !== windowId) {
            const ws = global.GaWorkspace;
            if (ws && typeof ws.promoteToPrimaryWindow === "function") {
                ws.promoteToPrimaryWindow();
            }
            return;
        }

        if (msg.type === "reopen-tab-in-window" && msg.targetWindowId === windowId && msg.reqId) {
            const ws = global.GaWorkspace;
            let ok = false;
            try {
                if (ws && typeof ws.restoreTabFromMeta === "function") {
                    ok = await ws.restoreTabFromMeta(msg.tabMeta);
                }
            } catch (_) {
                ok = false;
            }
            postChannel({
                type: "reopen-tab-in-window-ack",
                reqId: msg.reqId,
                targetWindowId: windowId,
                ok: !!ok
            });
            return;
        }

        if (msg.type === "reopen-tab-in-window-ack" && msg.reqId) {
            const resolve = pendingRemoteReopenWaiters.get(msg.reqId);
            if (resolve) {
                pendingRemoteReopenWaiters.delete(msg.reqId);
                resolve(!!msg.ok);
            }
        }
    }

    function reopenTabInRemoteWindow(targetWindowId, tabMeta, timeoutMs = 1500) {
        if (!targetWindowId || !tabMeta || !getChannel()) return Promise.resolve(false);
        const reqId = "reopen_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                pendingRemoteReopenWaiters.delete(reqId);
                resolve(false);
            }, timeoutMs);
            pendingRemoteReopenWaiters.set(reqId, (ok) => {
                clearTimeout(timer);
                pendingRemoteReopenWaiters.delete(reqId);
                if (ok) {
                    if (typeof global.gaHostSupportsMultiWindowTabs === "function" && global.gaHostSupportsMultiWindowTabs()) {
                        global.focusHostWindow(targetWindowId);
                    } else {
                        postChannel({ type: "focus-web-window", windowId: targetWindowId });
                    }
                }
                resolve(!!ok);
            });
            postChannel({
                type: "reopen-tab-in-window",
                reqId,
                targetWindowId,
                tabMeta
            });
        });
    }

    async function closeSourceTabAfterTransfer(docId) {
        const ws = global.GaWorkspace;
        if (!ws || typeof ws.closeDocument !== "function") return;
        await ws.closeDocument(docId, { skipConfirm: true, force: true, isTransfer: true });

        // If no real/content tabs remain in this window, close it (primary or secondary).
        const docs = typeof ws.getDocs === "function" ? ws.getDocs() : null;
        let hasContentOrRealTabs = false;
        if (docs) {
            docs.forEach((d) => {
                if (!d) return;
                if (!d.spare || ws.pageCountIn(d.viewer) > 0) {
                    hasContentOrRealTabs = true;
                }
            });
        }
        if (!hasContentOrRealTabs) {
            if (typeof global.gaHostSupportsMultiWindowTabs === "function" && global.gaHostSupportsMultiWindowTabs()) {
                global.closeHostWindowIfEmpty();
            } else {
                if (typeof ws.isSecondaryWindow === "function" && !ws.isSecondaryWindow()) {
                    postChannel({ type: "primary-closing", fromWindowId: windowId });
                }
                try { global.close(); } catch (_) { /* ignore */ }
            }
        }
    }

    function waitForHandoffClaimed(handoffId, timeoutMs = 4500) {
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                pendingClaimWaiters.delete(handoffId);
                resolve(false);
            }, timeoutMs);
            pendingClaimWaiters.set(handoffId, () => {
                clearTimeout(timer);
                pendingClaimWaiters.delete(handoffId);
                resolve(true);
            });
        });
    }

    function requestRemoteTabTransfer(fromWindowId, docId, timeoutMs = 25000) {
        const transferId = "xfer_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                pendingTransferReadyWaiters.delete(transferId);
                resolve({ error: "Timed out waiting for source tab serialization." });
            }, timeoutMs);
            pendingTransferReadyWaiters.set(transferId, (msg) => {
                clearTimeout(timer);
                pendingTransferReadyWaiters.delete(transferId);
                resolve(msg || { error: "Invalid transfer response." });
            });
            postChannel({
                type: "request-tab-transfer",
                transferId,
                fromWindowId,
                toWindowId: windowId,
                docId
            });
        });
    }

    function showDetachPopupToast(title, handoffUrl, onClaimed) {
        const existing = document.getElementById("ga-detach-popup-toast");
        if (existing) existing.remove();

        const toast = document.createElement("div");
        toast.id = "ga-detach-popup-toast";
        toast.className = "ga-detach-toast";

        const label = document.createElement("span");
        label.textContent = `Pop-up blocked for "${title || "Untitled"}". `;
        toast.appendChild(label);

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "ga-detach-toast-btn";
        openBtn.textContent = "Open in New Window";
        openBtn.addEventListener("click", () => {
            const w = Math.max(800, global.outerWidth || 1280);
            const h = Math.max(600, global.outerHeight || 860);
            const popup = global.open(handoffUrl, "_blank", `width=${w},height=${h},resizable=yes,scrollbars=yes`);
            toast.remove();
            if (popup && typeof onClaimed === "function") {
                onClaimed();
            }
        });
        toast.appendChild(openBtn);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "ga-detach-toast-close";
        closeBtn.textContent = "×";
        closeBtn.setAttribute("aria-label", "Dismiss");
        closeBtn.addEventListener("click", () => toast.remove());
        toast.appendChild(closeBtn);

        document.body.appendChild(toast);
        setTimeout(() => {
            if (toast.isConnected) toast.remove();
        }, 12000);
    }

    async function detachTabToNewWindow(docId, opts = {}) {
        const ws = global.GaWorkspace;
        if (!ws || typeof ws.serializeDocForHandoff !== "function") return false;
        const visible = typeof ws.getVisibleDocs === "function" ? ws.getVisibleDocs() : [];
        if (visible.length <= 1) return false;

        const doc = ws.getDocs && ws.getDocs().get(docId);
        const docTitle = (doc && doc.title) || "Untitled";

        const useDesktopHost = typeof global.gaHostSupportsMultiWindowTabs === "function"
            && global.gaHostSupportsMultiWindowTabs();

        // In Web/PWA, open a blank popup synchronously inside the user gesture before async serialization
        let webPopup = null;
        if (!useDesktopHost) {
            const w = Math.max(800, global.outerWidth || 1280);
            const h = Math.max(600, global.outerHeight || 860);
            const left = Number.isFinite(opts.screenX) ? Math.max(0, Math.round(opts.screenX - 140)) : (global.screenX || 40) + 32;
            const top = Number.isFinite(opts.screenY) ? Math.max(0, Math.round(opts.screenY - 24)) : (global.screenY || 40) + 32;
            try {
                webPopup = global.open(
                    "about:blank",
                    "_blank",
                    `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`
                );
            } catch (_) {
                webPopup = null;
            }
        }

        let handoffId = null;
        try {
            if (typeof global.showLoading === "function") {
                global.showLoading(`Moving "${docTitle}" to new window…`);
            }
            const res = await ws.serializeDocForHandoff(docId);
            handoffId = res && res.handoffId;
        } catch (err) {
            console.error("[tab-drag] serializeDocForHandoff failed:", err);
            if (webPopup && !webPopup.closed) {
                try { webPopup.close(); } catch (_) { /* ignore */ }
            }
            if (typeof global.customAlert === "function") {
                global.customAlert("Could not move tab to a new window: " + escapeHtml(err && err.message ? err.message : err), "⚠️ Tab Detach");
            }
            return false;
        } finally {
            if (typeof global.hideLoading === "function") {
                global.hideLoading();
            }
        }

        if (!handoffId) return false;

        if (useDesktopHost) {
            const claimPromise = waitForHandoffClaimed(handoffId, 6000);
            const hostRes = await global.detachTabViaHost({
                handoffId,
                screenX: opts.screenX,
                screenY: opts.screenY,
                width: global.outerWidth,
                height: global.outerHeight
            });
            if (!hostRes || !hostRes.ok) {
                if (typeof global.customAlert === "function") {
                    global.customAlert("Could not open new window: " + escapeHtml((hostRes && hostRes.error) || "Unknown error"), "⚠️ Tab Detach");
                }
                return false;
            }
            await claimPromise;
            await closeSourceTabAfterTransfer(docId);
            return true;
        }

        const baseUrl = global.location.href.split("#")[0].split("?")[0];
        const handoffUrl = `${baseUrl}?handoff=${encodeURIComponent(handoffId)}&windowRole=detached`;

        if (webPopup && !webPopup.closed) {
            const claimPromise = waitForHandoffClaimed(handoffId, 6000);
            webPopup.location.href = handoffUrl;
            await claimPromise;
            await closeSourceTabAfterTransfer(docId);
            return true;
        }

        showDetachPopupToast(docTitle, handoffUrl, async () => {
            await waitForHandoffClaimed(handoffId, 6000);
            await closeSourceTabAfterTransfer(docId);
        });
        return false;
    }

    async function dockRemoteTabHere(fromWindowId, docId, insertIndex) {
        if (!fromWindowId || !docId || fromWindowId === windowId) return false;
        const ws = global.GaWorkspace;
        if (!ws || typeof ws.importHandoffTab !== "function") return false;

        let transferRes;
        try {
            if (typeof global.showLoading === "function") {
                global.showLoading("Moving tab into this window…");
            }
            transferRes = await requestRemoteTabTransfer(fromWindowId, docId);
            if (!transferRes || !transferRes.handoffId) {
                throw new Error((transferRes && transferRes.error) || "Transfer failed.");
            }
            const imported = await ws.importHandoffTab(transferRes.handoffId, {
                insertIndex,
                activate: true,
                replaceEmptySingle: false
            });
            if (!imported || !imported.ok) {
                throw new Error((imported && imported.error) || "Import failed.");
            }
            postChannel({
                type: "tab-transfer-complete",
                transferId: transferRes.transferId,
                fromWindowId,
                docId,
                ok: true
            });
            if (typeof global.gaHostSupportsMultiWindowTabs === "function" && global.gaHostSupportsMultiWindowTabs()) {
                global.focusHostWindow(windowId);
            } else {
                try { global.focus(); } catch (_) { /* ignore */ }
            }
            return true;
        } catch (err) {
            console.error("[tab-drag] dockRemoteTabHere failed:", err);
            if (transferRes && transferRes.transferId) {
                postChannel({
                    type: "tab-transfer-complete",
                    transferId: transferRes.transferId,
                    fromWindowId,
                    docId,
                    ok: false
                });
            }
            if (typeof global.customAlert === "function") {
                global.customAlert("Could not move tab: " + escapeHtml(err && err.message ? err.message : err), "⚠️ Move Tab");
            }
            return false;
        } finally {
            if (typeof global.hideLoading === "function") {
                global.hideLoading();
            }
        }
    }

    async function listOtherWindows() {
        if (typeof global.gaHostSupportsMultiWindowTabs === "function" && global.gaHostSupportsMultiWindowTabs()) {
            const list = await global.listHostWindows();
            return Array.isArray(list) ? list : [];
        }
        return new Promise((resolve) => {
            const found = [];
            const seen = new Set();
            const onPong = (info) => {
                if (!info || !info.windowId || seen.has(info.windowId)) return;
                seen.add(info.windowId);
                found.push(info);
            };
            pendingWindowPings.push(onPong);
            postChannel({ type: "ping-windows", requesterId: windowId });
            setTimeout(() => {
                const idx = pendingWindowPings.indexOf(onPong);
                if (idx >= 0) pendingWindowPings.splice(idx, 1);
                resolve(found);
            }, 180);
        });
    }

    function isTabDragEvent(e) {
        return !!(e && e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes(MIME_TAB));
    }

    function ensureDropIndicator(bar) {
        if (!dropIndicatorEl) {
            dropIndicatorEl = document.createElement("div");
            dropIndicatorEl.className = "doc-tab-drop-indicator";
        }
        if (dropIndicatorEl.parentNode !== bar) {
            bar.appendChild(dropIndicatorEl);
        }
        return dropIndicatorEl;
    }

    function hideDropIndicator() {
        if (dropIndicatorEl && dropIndicatorEl.parentNode) {
            dropIndicatorEl.parentNode.removeChild(dropIndicatorEl);
        }
    }

    function computeInsertTarget(bar, clientX) {
        const tabs = Array.from(bar.querySelectorAll(".doc-tab"));
        if (tabs.length === 0) {
            return { index: 0, indicatorX: 6 };
        }
        const barRect = bar.getBoundingClientRect();
        for (let i = 0; i < tabs.length; i++) {
            const rect = tabs[i].getBoundingClientRect();
            const mid = rect.left + rect.width / 2;
            if (clientX < mid) {
                return {
                    index: i,
                    indicatorX: Math.max(2, rect.left - barRect.left + bar.scrollLeft - 1)
                };
            }
        }
        const lastRect = tabs[tabs.length - 1].getBoundingClientRect();
        return {
            index: tabs.length,
            indicatorX: Math.max(2, lastRect.right - barRect.left + bar.scrollLeft - 1)
        };
    }

    function closeContextMenu() {
        if (contextMenuEl) {
            contextMenuEl.hidden = true;
            contextMenuEl.innerHTML = "";
        }
        if (contextMenuCloseCleanup) {
            contextMenuCloseCleanup();
            contextMenuCloseCleanup = null;
        }
    }

    async function openTabContextMenu(doc, clientX, clientY) {
        closeContextMenu();
        if (!contextMenuEl) {
            contextMenuEl = document.createElement("div");
            contextMenuEl.className = "doc-tab-context-menu";
            contextMenuEl.setAttribute("role", "menu");
            contextMenuEl.hidden = true;
            document.body.appendChild(contextMenuEl);
        }

        const ws = global.GaWorkspace;
        const visible = ws && typeof ws.getVisibleDocs === "function" ? ws.getVisibleDocs() : [];
        const canDetach = visible.length > 1;
        const otherWindows = await listOtherWindows();

        contextMenuEl.innerHTML = "";

        const addItem = (label, disabled, onClick) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "doc-tab-ctx-item";
            btn.setAttribute("role", "menuitem");
            btn.textContent = label;
            btn.disabled = !!disabled;
            btn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                closeContextMenu();
                onClick();
            });
            contextMenuEl.appendChild(btn);
        };

        const addSep = () => {
            const sep = document.createElement("div");
            sep.className = "doc-tab-ctx-sep";
            contextMenuEl.appendChild(sep);
        };

        addItem("Move Tab to New Window", !canDetach, () => {
            detachTabToNewWindow(doc.id, {});
        });

        if (otherWindows.length > 0) {
            addSep();
            const hdr = document.createElement("div");
            hdr.className = "doc-tab-ctx-heading";
            hdr.textContent = "Move Tab to Window";
            contextMenuEl.appendChild(hdr);

            otherWindows.forEach((win) => {
                addItem(`↳ ${win.title || "GA PDF Editor"}`, false, async () => {
                    const transferId = "ctx_" + Date.now().toString(36);
                    // Ask target window to pull from us via BroadcastChannel by triggering dock on target?
                    // Simpler: target listens? Better: serialize & let target import via direct message:
                    const res = await ws.serializeDocForHandoff(doc.id);
                    if (!res || !res.handoffId) return;
                    postChannel({
                        type: "push-tab-to-window",
                        transferId,
                        fromWindowId: windowId,
                        toWindowId: win.windowId,
                        handoffId: res.handoffId,
                        docId: doc.id
                    });
                });
            });
        }

        addSep();
        const canReopen = ws && typeof ws.hasClosedTabs === "function" ? await ws.hasClosedTabs() : false;
        addItem("Reopen Closed Tab", !canReopen, () => {
            if (ws && typeof ws.reopenLastClosedTab === "function") {
                ws.reopenLastClosedTab();
            }
        });
        addItem("Close Tab", false, () => {
            if (ws && typeof ws.closeDocument === "function") {
                ws.closeDocument(doc.id);
            }
        });
        addItem("Close Other Tabs", visible.length <= 1, async () => {
            if (!ws || typeof ws.closeDocument !== "function") return;
            for (const other of visible) {
                if (other.id !== doc.id) {
                    const closed = await ws.closeDocument(other.id);
                    if (!closed) break;
                }
            }
        });

        contextMenuEl.hidden = false;
        const rect = contextMenuEl.getBoundingClientRect();
        const x = Math.min(clientX, Math.max(4, global.innerWidth - rect.width - 8));
        const y = Math.min(clientY, Math.max(4, global.innerHeight - rect.height - 8));
        contextMenuEl.style.left = `${x}px`;
        contextMenuEl.style.top = `${y}px`;

        const onOutside = (ev) => {
            if (contextMenuEl && !contextMenuEl.contains(ev.target)) closeContextMenu();
        };
        const onKey = (ev) => {
            if (ev.key === "Escape") closeContextMenu();
        };
        setTimeout(() => {
            document.addEventListener("pointerdown", onOutside, true);
            document.addEventListener("keydown", onKey, true);
        }, 0);
        contextMenuCloseCleanup = () => {
            document.removeEventListener("pointerdown", onOutside, true);
            document.removeEventListener("keydown", onKey, true);
        };
    }

    function bindTabElement(tab, doc) {
        if (!tab || !doc) return;
        getChannel();

        tab.addEventListener("dragstart", (e) => {
            e.stopPropagation();
            closeContextMenu();
            activeDrag = {
                docId: doc.id,
                title: doc.title || "Untitled",
                startX: e.clientX,
                startY: e.clientY,
                droppedInApp: false,
                isOverTabBar: true
            };
            tab.classList.add("is-dragging");
            if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData(MIME_TAB, JSON.stringify({
                    windowId,
                    docId: doc.id,
                    title: doc.title || "Untitled"
                }));
            }
        });

        tab.addEventListener("dragend", (e) => {
            tab.classList.remove("is-dragging");
            hideDropIndicator();
            const bar = document.getElementById("docTabBar");
            if (bar) bar.classList.remove("is-tab-drag-target");

            const drag = activeDrag;
            activeDrag = null;
            if (!drag || drag.droppedInApp) return;
            if (e.dataTransfer && e.dataTransfer.dropEffect === "move") return;

            const ws = global.GaWorkspace;
            const visible = ws && typeof ws.getVisibleDocs === "function" ? ws.getVisibleDocs() : [];
            if (visible.length <= 1) return;

            const barRect = bar ? bar.getBoundingClientRect() : { top: 0, bottom: 32 };
            const isZeroCoords = e.clientX === 0 && e.clientY === 0;
            const dragDist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
            const outsideBar = isZeroCoords
                || e.clientY > barRect.bottom + 36
                || e.clientY < barRect.top - 20
                || e.clientX < -12
                || e.clientX > global.innerWidth + 12
                || (!drag.isOverTabBar && dragDist > 40);

            if (outsideBar) {
                const useZeroScreen = e.screenX === 0 && e.screenY === 0;
                detachTabToNewWindow(drag.docId, {
                    screenX: useZeroScreen ? null : e.screenX,
                    screenY: useZeroScreen ? null : e.screenY
                });
            }
        });

        tab.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            e.stopPropagation();
            openTabContextMenu(doc, e.clientX, e.clientY);
        });
    }

    function bindTabBar(bar) {
        if (!bar) return;
        getChannel();
        if (bar.dataset.tabDragBound === "1") return;
        bar.dataset.tabDragBound = "1";

        bar.addEventListener("dragover", (e) => {
            if (!isTabDragEvent(e)) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
            if (activeDrag) activeDrag.isOverTabBar = true;
            bar.classList.add("is-tab-drag-target");

            const { indicatorX } = computeInsertTarget(bar, e.clientX);
            const ind = ensureDropIndicator(bar);
            ind.style.left = `${indicatorX}px`;
        });

        bar.addEventListener("dragleave", (e) => {
            if (!isTabDragEvent(e)) return;
            if (e.relatedTarget && bar.contains(e.relatedTarget)) return;
            if (activeDrag) activeDrag.isOverTabBar = false;
            bar.classList.remove("is-tab-drag-target");
            hideDropIndicator();
        });

        bar.addEventListener("drop", async (e) => {
            if (!isTabDragEvent(e)) return;
            e.preventDefault();
            e.stopPropagation();
            bar.classList.remove("is-tab-drag-target");
            hideDropIndicator();

            let payload = null;
            try {
                const raw = e.dataTransfer && e.dataTransfer.getData(MIME_TAB);
                if (raw) payload = JSON.parse(raw);
            } catch (_) {
                payload = null;
            }
            if (!payload || !payload.docId) return;

            const { index } = computeInsertTarget(bar, e.clientX);
            const ws = global.GaWorkspace;

            if (payload.windowId === windowId) {
                if (activeDrag) activeDrag.droppedInApp = true;
                if (ws && typeof ws.reorderDocument === "function") {
                    ws.reorderDocument(payload.docId, index);
                }
            } else if (payload.windowId) {
                await dockRemoteTabHere(payload.windowId, payload.docId, index);
            }
        });
    }

    // Handle direct "Move Tab to Window" push from context menu
    const ch = getChannel();
    if (ch) {
        ch.addEventListener("message", async (event) => {
            const msg = event && event.data;
            if (!msg || msg.type !== "push-tab-to-window" || msg.toWindowId !== windowId || !msg.handoffId) return;
            const ws = global.GaWorkspace;
            if (!ws || typeof ws.importHandoffTab !== "function") return;
            const imported = await ws.importHandoffTab(msg.handoffId, {
                activate: true,
                replaceEmptySingle: false
            });
            postChannel({
                type: "tab-transfer-complete",
                transferId: msg.transferId,
                fromWindowId: msg.fromWindowId,
                docId: msg.docId,
                ok: !!(imported && imported.ok)
            });
            if (imported && imported.ok) {
                if (typeof global.gaHostSupportsMultiWindowTabs === "function" && global.gaHostSupportsMultiWindowTabs()) {
                    global.focusHostWindow(windowId);
                } else {
                    try { global.focus(); } catch (_) { /* ignore */ }
                }
            }
        });
    }

    global.addEventListener("pagehide", () => {
        const ws = global.GaWorkspace;
        if (ws && typeof ws.isSecondaryWindow === "function" && !ws.isSecondaryWindow()) {
            postChannel({ type: "primary-closing", fromWindowId: windowId });
        }
    });

    global.GaTabDrag = {
        getWindowId: () => windowId,
        setWindowId: (id) => {
            if (!id) return;
            const prev = windowId;
            windowId = String(id);
            if (global.GaWorkspace && typeof global.GaWorkspace.migrateWindowSnapshotKey === "function") {
                global.GaWorkspace.migrateWindowSnapshotKey(prev, windowId);
            }
        },
        bindTabElement,
        bindTabBar,
        notifyHandoffClaimed: (handoffId) => {
            if (handoffId) postChannel({ type: "handoff-claimed", handoffId });
        },
        reopenTabInRemoteWindow,
        detachTabToNewWindow
    };
})(typeof window !== "undefined" ? window : globalThis);
