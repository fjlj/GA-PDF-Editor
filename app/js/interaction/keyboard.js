// ==========================================
// keyboard.js: MASTER KEYDOWN ENGINE
// ==========================================


window.disableXRayMode = function() {
    if (APP.isXRayMode) {
        APP.isXRayMode = false;
        document.body.classList.remove("xray-mode"); 
    }
};

window.addEventListener("keydown", e => {
    const activeEl = document.activeElement;
    const tag = (activeEl && activeEl.tagName) ? activeEl.tagName : "";
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || !!(activeEl && activeEl.isContentEditable);
    // Some IME / browser synthetic events leave e.key undefined
    const key = String(e.key || e.code || "").toLowerCase();

    // 1. ESCAPE KEY: Only handles modal closing and state clearing
    if (e.key === "Escape") {
        let closedAModal = false;
        for (const m of APP.DOM.modals) {
            if (m.style.display === "flex") {
                m.style.display = "none";
                closedAModal = true;
            }
        }
        if (closedAModal) {
            window.pendingEditTarget = null;
            if (window.disableXRayMode) window.disableXRayMode();
            return; 
        }
        const findBar = document.getElementById("findBar");
        if (findBar && findBar.style.display !== "none" && typeof window.closeFindBar === "function") {
            window.closeFindBar();
            return;
        }
        if (typeof window.closeZoomMenuPopover === "function") window.closeZoomMenuPopover();
        
        // --- General cleanup if no modal was open ---
        
        // 1. Clear our new modular selections
        if (window.clearMultiSelection) window.clearMultiSelection();
        if (window.clearActiveOverlay) window.clearActiveOverlay(); 
        
        // 2. Your existing cleanup
        window.hideGuides(); 
        if (window.disableXRayMode) window.disableXRayMode();
        
        if (APP.DOM.toolModeSelect) { 
            APP.DOM.toolModeSelect.value = "select"; 
            if (window.updateToolModeSelectStyle) window.updateToolModeSelectStyle("select"); 
        }
        APP.currentMode = "select"; 
        APP.pendingSignatureSrc = null;
        APP.pendingSignatureDescent = null;
        APP.pendingImageSrc = null;
        if (APP.DOM.viewer) APP.DOM.viewer.style.cursor = "default";
        
        // 3. Defocus text
        if (typeof isTyping !== 'undefined' && isTyping && activeEl) {
            activeEl.blur();
        } else if (document.activeElement && document.activeElement.isContentEditable) {
            document.activeElement.blur();
        }
        
        return;
    }

    if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === "t") {
        e.preventDefault();
        if (window.GaWorkspace && typeof window.GaWorkspace.reopenLastClosedTab === "function") {
            window.GaWorkspace.reopenLastClosedTab();
        }
        return;
    }

    // 2. ZOOM CONTROLS: Now outside the escape dungeon!
    if (!isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (key === "=" || key === "+") { 
            e.preventDefault(); window.setZoom(window.currentZoom + APP.ZOOM_STEP); return; 
        }
        if (key === "-" || key === "_") { 
            e.preventDefault(); window.setZoom(window.currentZoom - APP.ZOOM_STEP); return; 
        }
        if (key === "0" && typeof window.zoomFitWidth === "function") {
            e.preventDefault(); window.zoomFitWidth(); return;
        }
        if ((e.key === ")" || (e.shiftKey && e.code === "Digit0")) && typeof window.zoomFitPage === "function") {
            e.preventDefault(); window.zoomFitPage(); return;
        }
    }

    // 3. TOOL MODES
    if (!isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        let newMode = null;
        if (key === "v") newMode = "select";

        // F → Form workspace on Pointer
        if (key === "f") {
            e.preventDefault();
            window.setWorkspaceMode("form", { preferredTool: "select" });
            window.clearActiveOverlay();
            window.hideGuides();
            return;
        }
        // E: Form → Editor + Pointer; already in Editor → Edit/Stamp tool
        if (key === "e") {
            e.preventDefault();
            window.clearActiveOverlay();
            window.hideGuides();
            if (APP.workspaceMode === "form") {
                window.setWorkspaceMode("editor", { preferredTool: "select" });
            } else {
                APP.currentMode = "edit";
                if (APP.DOM.toolModeSelect) {
                    APP.DOM.toolModeSelect.value = "edit";
                    if (window.updateToolModeSelectStyle) window.updateToolModeSelectStyle("edit");
                }
                if (APP.DOM.viewer) APP.DOM.viewer.style.cursor = "crosshair";
            }
            return;
        }
        // M toggles workspace
        if (key === "m") {
            e.preventDefault();
            window.toggleWorkspaceMode();
            return;
        }

        if (APP.workspaceMode === "form") {
            if (key === "t") newMode = "form_text";
            if (key === "c") newMode = "form_checkbox";
            if (key === "r") newMode = "form_radio";
            if (key === "d") newMode = "form_dropdown";
            if (key === "g") newMode = "form_signature";
        } else {
            if (key === "t") newMode = "text";
            if (key === "r") newMode = "rect";
            if (key === "o") newMode = "circle";
            if (key === "l") newMode = "line";
            if (key === "a") newMode = "arrow";
            if (key === "p") newMode = "pen";
            if (key === "d") newMode = "redact";
            if (key === "h") newMode = "highlight";
            if (key === "w") newMode = "erase";
            if (key === "s") newMode = "snip";
            if (key === "j") newMode = "snip_jpeg";
            if (key === "g") newMode = "table";
            if (key === "k") {
                e.preventDefault();
                if (typeof window.openStampModal === "function") window.openStampModal();
                return;
            }
            if (key === "i") { e.preventDefault(); document.getElementById("imageInput").click(); return; }
            // N → stamp saved signature (or open picker). Shift+N always opens picker.
            if (key === "n") {
                e.preventDefault();
                if (typeof window.beginSignatureStamp === "function") {
                    window.beginSignatureStamp({ forceModal: !!e.shiftKey });
                } else if (typeof window.openSignatureModalForStamp === "function") {
                    window.openSignatureModalForStamp();
                } else if (APP.DOM.sigModal) {
                    APP.DOM.sigModal.style.display = "flex";
                    const inp = document.getElementById("sigInput");
                    if (inp) inp.focus();
                }
                return;
            }
        }

        if (newMode && APP.currentMode !== newMode) {
            e.preventDefault(); 
            if (newMode !== "select") { window.clearActiveOverlay(); window.hideGuides(); }
            APP.currentMode = newMode;
            if (APP.DOM.toolModeSelect) { 
                APP.DOM.toolModeSelect.value = newMode; 
                if (window.updateToolModeSelectStyle) window.updateToolModeSelectStyle(newMode); 
            }
            if (APP.DOM.viewer) APP.DOM.viewer.style.cursor = (newMode === "select" ? "default" : "crosshair"); 
            return;
        }
    }
    
    // 4. UNDO / REDO
    if (!isTyping) {
        if ((e.ctrlKey || e.metaKey) && key === "z") { 
            e.preventDefault(); 
            if (e.shiftKey) window.historyEngine.redo(); else window.historyEngine.undo(); 
            return; 
        }
        if ((e.ctrlKey || e.metaKey) && key === "y") { 
            e.preventDefault(); window.historyEngine.redo(); return; 
        }
    }

    // 4b. COPY / PASTE overlays (processor CREATE_NODE) — before “no selection” guard
    //     so Ctrl+V works with an empty selection. Skip when typing in fields.
    if (!isTyping && (e.ctrlKey || e.metaKey) && !e.altKey) {
        if (key === "c") {
            const n = typeof window.copySelectedOverlays === "function"
                ? window.copySelectedOverlays()
                : 0;
            if (n > 0) {
                e.preventDefault();
                return;
            }
            // nothing selected → let browser handle (e.g. text selection outside overlays)
        }
        if (key === "v") {
            if (window.overlayClipboard && window.overlayClipboard.items
                && window.overlayClipboard.items.length) {
                e.preventDefault();
                window.pasteOverlaysAtPointer();
                return;
            }
        }
    }
	
	// ✨ 5. X-Ray Mode (MOVED UP to escape the early return guard!)
    if (e.key === "x" && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        APP.isXRayMode = !APP.isXRayMode; 
        if (APP.isXRayMode) document.body.classList.add("xray-mode"); 
        else document.body.classList.remove("xray-mode"); 
        return; // Stop here so it doesn't execute lower logic
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'f') {
        e.preventDefault();
        const findBar = document.getElementById("findBar");
        if (findBar && findBar.style.display !== "none" && typeof window.closeFindBar === "function") {
            window.closeFindBar();
        } else if (typeof window.openFindBar === "function") {
            window.openFindBar();
        }
        return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'g') {
        e.preventDefault();
        if (typeof window.openZoomMenuPopover === "function") window.openZoomMenuPopover(true);
        return;
    }
    if ((e.ctrlKey || e.metaKey) && key === 's') {
        e.preventDefault(); // Stop the browser's default "Save Webpage" dialog
        window.exportProject();
        return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'p') {
        e.preventDefault(); // Route through printBtn() so #printArea is populated before print preview
        if (typeof window.printBtn === "function") {
            window.printBtn();
        }
        return;
    }
    // 6. OBJECT MANIPULATION (Delete / Layering)
    if (isTyping || (!APP.activeOverlay && APP.multiSelectedItems.size === 0)) return;
    
    if (e.key === "Delete" || e.key === "Backspace") {
        if (APP.multiSelectedItems.size > 0) {
            const itemsToDelete = Array.from(APP.multiSelectedItems);
            window.clearMultiSelection();
            window.hideGuides();
            if (window.GaProcessor) {
                const steps = itemsToDelete.map((el) => window.GaProcessor.build.deleteNode(el, "Delete"));
                // Form cleanup BEFORE remove (native AcroForm twins must go for export)
                itemsToDelete.forEach((el) => {
                    if (el.classList && el.classList.contains("formFieldOverlay")
                        && typeof window.onFormFieldRemoved === "function") {
                        window.onFormFieldRemoved(el);
                    }
                    el.remove();
                });
                window.GaProcessor.commit(
                    window.GaProcessor.build.compound(steps, `Delete ${itemsToDelete.length} Items`)
                );
            } else {
                itemsToDelete.forEach((el) => {
                    if (el.classList && el.classList.contains("formFieldOverlay")
                        && typeof window.onFormFieldRemoved === "function") {
                        window.onFormFieldRemoved(el);
                    }
                    el.remove();
                });
            }
            return;
        }
        const target = APP.activeOverlay;
        if (!target) return;
        const isForm = target.classList.contains("formFieldOverlay");
        if (APP.workspaceMode === "form" && !isForm) return;
        if (APP.workspaceMode !== "form" && isForm) return;
        window.clearActiveOverlay();
        window.hideGuides();
        if (window.GaProcessor) {
            const inst = window.GaProcessor.build.deleteNode(target, "Delete Overlay");
            if (isForm && typeof window.onFormFieldRemoved === "function") {
                window.onFormFieldRemoved(target);
            }
            target.remove();
            window.GaProcessor.commit(inst);
        } else {
            if (isForm && typeof window.onFormFieldRemoved === "function") {
                window.onFormFieldRemoved(target);
            }
            target.remove();
        }
        return;
    }

    if (e.key === "]" || e.key === "[") {
        e.preventDefault(); 
        
        // 1. Establish context (Find the page we are working on)
        const referenceEl = APP.multiSelectedItems.size > 0 ? Array.from(APP.multiSelectedItems)[0] : APP.activeOverlay;
        if (!referenceEl) return;
        
        const container = referenceEl.closest(".pageContainer");
        if (!container) return;

        const base = (window.GaProcessor && window.GaProcessor.OVERLAY_Z_BASE) || 10;
        const stackSel = (window.GaProcessor && window.GaProcessor.OVERLAY_STACK_SELECTOR)
            || ".overlayImg, .textOverlay, .shapeOverlay, .formFieldOverlay";
        const readZ = (el) => {
            const z = parseInt(el.style.zIndex, 10);
            return Number.isFinite(z) ? z : base;
        };

        // Highest z among unselected stack peers (workspace-filtered)
        let highestOtherZ = base - 1;
        let lowestOtherZ = Infinity;
        container.querySelectorAll(stackSel).forEach(el => {
            const isForm = el.classList.contains("formFieldOverlay");
            if (APP.workspaceMode === "form" && !isForm) return;
            if (APP.workspaceMode !== "form" && isForm) return;
            if (!APP.multiSelectedItems.has(el) && el !== APP.activeOverlay) {
                const z = readZ(el);
                if (z > highestOtherZ) highestOtherZ = z;
                if (z < lowestOtherZ) lowestOtherZ = z;
            }
        });
        if (lowestOtherZ === Infinity) lowestOtherZ = base;

        // 3. Group Z-Index Support
        if (APP.multiSelectedItems.size > 0) {
            const items = Array.from(APP.multiSelectedItems);
            const beforeZ = items.map(el => String(readZ(el)));
            let actuallyChanged = false;

            // Preserve relative order within the group when jumping to front
            const sorted = items.slice().sort((a, b) => readZ(a) - readZ(b));
            if (e.key === "]") {
                let next = highestOtherZ + 1;
                sorted.forEach((el) => {
                    const i = items.indexOf(el);
                    const cur = readZ(el);
                    if (cur !== next) {
                        el.style.zIndex = String(next);
                        actuallyChanged = true;
                    }
                    next++;
                });
            } else {
                items.forEach((el) => {
                    const cur = readZ(el);
                    const newZ = Math.max(1, cur - 1);
                    if (newZ !== cur) {
                        el.style.zIndex = String(newZ);
                        actuallyChanged = true;
                    }
                });
            }

            if (actuallyChanged) {
                const afterZ = items.map(el => el.style.zIndex);
                if (window.GaProcessor) {
                    window.GaProcessor.commit(window.GaProcessor.build.zIndexGroup(
                        items.map((el, i) => ({ el, before: beforeZ[i], after: afterZ[i] })),
                        e.key === "]" ? "Bring Group Forward" : "Send Group Backward"
                    ));
                }
            }
            return;
        }

        // 4. Single Item — ] bring to front (max+1), [ step back
        const target = APP.activeOverlay; 
        if (target) {
            const beforeZ = String(readZ(target));
            let currentZ = readZ(target);
            let newZ = currentZ;

            if (e.key === "]") {
                newZ = Math.max(base, highestOtherZ + 1);
            } else if (e.key === "[") {
                newZ = Math.max(1, currentZ - 1);
            }

            if (newZ !== currentZ) {
                target.style.zIndex = String(newZ);
                if (window.GaProcessor) {
                    window.GaProcessor.commit(
                        window.GaProcessor.build.zIndex(
                            target, beforeZ, String(newZ),
                            e.key === "]" ? "Bring to Front" : "Send Backward"
                        )
                    );
                }
            }
        }
    }
	// ✨ 7. ARROW KEY NUDGING (coalesced history — one commit per nudge burst)
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        if (APP.activeOverlay || APP.multiSelectedItems.size > 0) {
            e.preventDefault(); // Stop the whole page from scrolling!

            // Cancel any pending commit while keys are still being pressed
            if (window._nudgeCancelCommit) window._nudgeCancelCommit();

            // The Accelerator: Hold Shift to jump 10px instead of 1px
            const step = e.shiftKey ? 10 : 1;
            let dx = 0, dy = 0;

            if (e.key === "ArrowUp") dy = -step;
            if (e.key === "ArrowDown") dy = step;
            if (e.key === "ArrowLeft") dx = -step;
            if (e.key === "ArrowRight") dx = step;

            // SCENARIO A: Group Nudging
            if (APP.multiSelectedItems.size > 0) {
                const els = Array.from(APP.multiSelectedItems);
                if (window._nudgeNoteBefore) window._nudgeNoteBefore(els);

                els.forEach(el => {
                    const currentLeft = parseFloat(el.style.left) || 0;
                    const currentTop = parseFloat(el.style.top) || 0;
                    el.style.left = (currentLeft + dx) + "px";
                    el.style.top = (currentTop + dy) + "px";
                    if (el.classList.contains("formFieldOverlay")
                        && typeof window.syncNativeWidgetGeometryFromDesigner === "function") {
                        window.syncNativeWidgetGeometryFromDesigner(el);
                    }
                });

                // Keep the Stencil Box and tracking bounds perfectly synced
                if (window.activeStencil) {
                    const st = window.activeStencil;
                    st.style.left = ((parseFloat(st.style.left) || 0) + dx) + "px";
                    st.style.top = ((parseFloat(st.style.top) || 0) + dy) + "px";

                    if (window.activeMarqueeBounds) {
                        window.activeMarqueeBounds.left += dx;
                        window.activeMarqueeBounds.right += dx;
                        window.activeMarqueeBounds.centerX += dx;
                        window.activeMarqueeBounds.top += dy;
                        window.activeMarqueeBounds.bottom += dy;
                        window.activeMarqueeBounds.centerY += dy;
                    }
                }
                // Lock the floating alignment menu to the new position
                if (window.showGroupToolbar) window.showGroupToolbar();
            }
            // SCENARIO B: Single Object Nudging
            else if (APP.activeOverlay) {
                const el = APP.activeOverlay;
                if (window._nudgeNoteBefore) window._nudgeNoteBefore([el]);

                const currentLeft = parseFloat(el.style.left) || 0;
                const currentTop = parseFloat(el.style.top) || 0;
                el.style.left = (currentLeft + dx) + "px";
                el.style.top = (currentTop + dy) + "px";

                // Snap the popup text tools to the new coordinates
                window.adjustToolbarPosition(el);
                if (el.classList.contains("formFieldOverlay")
                    && typeof window.syncNativeWidgetGeometryFromDesigner === "function") {
                    window.syncNativeWidgetGeometryFromDesigner(el);
                }
            }
        }
    }
});

// ---------------------------------------------------------------------------
// Nudge history coalescing
// keydown → cancel pending timer + apply move + capture "before" once
// keyup   → start short timeout; if it fires (no more arrows), COMMIT_TRANSFORM
// ---------------------------------------------------------------------------
(function initNudgeHistoryCoalesce() {
    const COMMIT_MS = 320;
    /** @type {Map<string, { el: Element, before: object }>|null} */
    let session = null;
    let timer = null;
    const heldArrows = new Set();

    function clearTimer() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
    }

    function noteBefore(els) {
        if (!window.GaProcessor || !els || !els.length) return;
        if (!session) {
            session = new Map();
            els.forEach((el) => {
                if (!el || el.nodeType !== 1) return;
                const id = window.GaProcessor.ensureId(el, "ov");
                if (!session.has(id)) {
                    session.set(id, {
                        el,
                        before: window.GaProcessor.snapshotTransform(el)
                    });
                }
            });
        }
    }

    function commitSession() {
        clearTimer();
        if (!session || !window.GaProcessor) {
            session = null;
            return;
        }
        const items = [];
        session.forEach(({ el, before }) => {
            if (!el || !el.isConnected) return;
            const after = window.GaProcessor.snapshotTransform(el);
            if (!after || !before) return;
            if (before.left === after.left && before.top === after.top
                && before.width === after.width && before.height === after.height
                && before.transform === after.transform
                && before.parentId === after.parentId) {
                return;
            }
            items.push({ el, before, after });
        });
        session = null;
        if (items.length === 0) return;
        if (items.length === 1) {
            window.GaProcessor.commit(
                window.GaProcessor.build.transform(
                    items[0].el,
                    items[0].before,
                    items[0].after,
                    "Nudge"
                )
            );
        } else {
            window.GaProcessor.commit(
                window.GaProcessor.build.transforms(items, `Nudge ${items.length} items`)
            );
        }
    }

    function scheduleCommit() {
        clearTimer();
        // Only arm when no arrow keys are still held
        if (heldArrows.size > 0) return;
        timer = setTimeout(commitSession, COMMIT_MS);
    }

    window._nudgeNoteBefore = noteBefore;
    window._nudgeCancelCommit = clearTimer;
    window._nudgeFlushCommit = commitSession;

    window.addEventListener("keyup", (e) => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
        heldArrows.delete(e.key);
        if (session) scheduleCommit();
    });

    window.addEventListener("keydown", (e) => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
        heldArrows.add(e.key);
        // Cancel pending commit while still nudging (repeat keydown / multi-arrow)
        clearTimer();
    }, true);

    // Selection change / blur: flush so the next gesture is a clean session
    window.addEventListener("mousedown", () => {
        if (session) commitSession();
    }, true);
})();