// ==========================================
// zoom-scroll.js: CAMERA & MINIMAP SYNC
// ==========================================
// Multi-tab: wheel/scroll are delegated (scroll does not bubble — use capture).

let syncScrollTimeout;
let isZooming = false; // ✨ Added a frame-lock for trackpads

function activeViewerEl() {
    if (typeof window.getActiveViewer === "function") return window.getActiveViewer();
    return (APP && APP.DOM && APP.DOM.viewer)
        || document.querySelector("#workspaceRoot .doc-viewer.is-active-doc")
        || document.getElementById("viewer");
}

// --- THE SMART ZOOM ENGINE ---
window.applySmartZoom = function(targetZoom, mouseX = null, mouseY = null) {
    targetZoom = Math.max(APP.MIN_ZOOM, Math.min(targetZoom, APP.MAX_ZOOM));
    if (targetZoom === window.currentZoom) return;

    const viewer = activeViewerEl();
    if (!viewer) return;
    const rect = viewer.getBoundingClientRect();

    if (mouseX === null || mouseY === null) {
        mouseX = rect.left + (rect.width / 2);
        mouseY = rect.top + (rect.height / 2);
    }

    const offsetX = mouseX - rect.left;
    const offsetY = mouseY - rect.top;

    const docX = viewer.scrollLeft + offsetX;
    const docY = viewer.scrollTop + offsetY;

    const zoomRatio = targetZoom / window.currentZoom;

    // 1. Run your existing visual zoom function
    window.setZoom(targetZoom);

    // ✨ 2. THE REFLOW HACK
    // We explicitly ask the browser for the new scrollHeight. 
    // This forces the browser to halt, physically recalculate the new DOM sizes, 
    // and acknowledge the new boundaries BEFORE we try to move the scrollbar!
    void viewer.scrollHeight;

    // 3. Apply the perfect scroll position
    viewer.scrollLeft = (docX * zoomRatio) - offsetX;
    viewer.scrollTop = (docY * zoomRatio) - offsetY;
};


// --- UI Buttons ---
document.getElementById("zoomInBtn").addEventListener("click", () => window.applySmartZoom(window.currentZoom + APP.ZOOM_STEP));
document.getElementById("zoomOutBtn").addEventListener("click", () => window.applySmartZoom(window.currentZoom - APP.ZOOM_STEP));

window.zoomFitWidth = function() {
    const viewer = activeViewerEl();
    if (!viewer) return;
    const wrappers = Array.from(viewer.querySelectorAll(".pageWrapper"));
    if (!wrappers.length) return;
    const { index } = findClosestPageIndex(viewer);
    const w = wrappers[index] || wrappers[0];
    const baseW = parseFloat(w.dataset.baseWidth) || 612;
    const target = Math.max(APP.MIN_ZOOM, Math.min(APP.MAX_ZOOM, (viewer.clientWidth - 48) / baseW));
    window.applySmartZoom(Math.round(target * 100) / 100);
};

window.zoomFitPage = function() {
    const viewer = activeViewerEl();
    if (!viewer) return;
    const wrappers = Array.from(viewer.querySelectorAll(".pageWrapper"));
    if (!wrappers.length) return;
    const { index } = findClosestPageIndex(viewer);
    const w = wrappers[index] || wrappers[0];
    const baseW = parseFloat(w.dataset.baseWidth) || 612;
    const baseH = parseFloat(w.dataset.baseHeight) || 792;
    const fitW = (viewer.clientWidth - 48) / baseW;
    const fitH = (viewer.clientHeight - 40) / baseH;
    const target = Math.max(APP.MIN_ZOOM, Math.min(APP.MAX_ZOOM, Math.min(fitW, fitH)));
    window.applySmartZoom(Math.round(target * 100) / 100);
};

window.jumpToPage = function(pageNum) {
    const viewer = activeViewerEl();
    if (!viewer) return;
    const wrappers = Array.from(viewer.querySelectorAll(".pageWrapper"));
    if (!wrappers.length) return;
    const n = Math.max(1, Math.min(wrappers.length, parseInt(pageNum, 10) || 1));
    const target = wrappers[n - 1];
    if (target) {
        viewer.scrollTo({ top: Math.max(0, target.offsetTop - 16), behavior: "smooth" });
        updateScrollPageIndicator(viewer);
    }
};

window.openZoomMenuPopover = function(focusJump = false) {
    const pop = document.getElementById("zoomMenuPopover");
    const zoomLabel = document.getElementById("zoomLabel");
    if (!pop || !zoomLabel) return;
    const viewer = activeViewerEl();
    const total = viewer ? viewer.querySelectorAll(".pageWrapper").length : 0;
    const { index } = viewer ? findClosestPageIndex(viewer) : { index: 0 };

    const jumpInp = document.getElementById("jumpPageInput");
    const jumpTot = document.getElementById("jumpPageTotal");
    if (jumpTot) jumpTot.textContent = `/ ${total || 1}`;
    if (jumpInp) {
        jumpInp.max = String(Math.max(1, total));
        jumpInp.value = total > 0 ? String(index + 1) : "";
    }

    const r = zoomLabel.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(window.innerWidth - 220, r.left - 40)) + "px";
    pop.style.top = (r.bottom + 6) + "px";
    pop.style.display = "block";
    if (focusJump && jumpInp) {
        setTimeout(() => { jumpInp.focus(); jumpInp.select(); }, 0);
    }
};

window.closeZoomMenuPopover = function() {
    const pop = document.getElementById("zoomMenuPopover");
    if (pop) pop.style.display = "none";
};

(function wireZoomPopover() {
    const zoomLabel = document.getElementById("zoomLabel");
    const pop = document.getElementById("zoomMenuPopover");
    if (zoomLabel && pop) {
        zoomLabel.addEventListener("click", (e) => {
            e.stopPropagation();
            if (pop.style.display === "block") window.closeZoomMenuPopover();
            else window.openZoomMenuPopover(false);
        });
    }
    const fitW = document.getElementById("zoomFitWidthBtn");
    const fitP = document.getElementById("zoomFitPageBtn");
    if (fitW) fitW.addEventListener("click", () => { window.zoomFitWidth(); window.closeZoomMenuPopover(); });
    if (fitP) fitP.addEventListener("click", () => { window.zoomFitPage(); window.closeZoomMenuPopover(); });
    document.querySelectorAll(".zoom-pop-preset").forEach((btn) => {
        btn.addEventListener("click", () => {
            const z = parseFloat(btn.dataset.zoom);
            if (Number.isFinite(z)) window.applySmartZoom(z);
            window.closeZoomMenuPopover();
        });
    });

    const jumpInp = document.getElementById("jumpPageInput");
    const jumpBtn = document.getElementById("jumpPageGoBtn");
    const doJump = () => {
        if (jumpInp && jumpInp.value) window.jumpToPage(jumpInp.value);
        window.closeZoomMenuPopover();
    };
    if (jumpBtn) jumpBtn.addEventListener("click", doJump);
    if (jumpInp) {
        jumpInp.addEventListener("keydown", (e) => {
            if (e.key === "Enter") { e.preventDefault(); doJump(); }
            else if (e.key === "Escape") { e.preventDefault(); window.closeZoomMenuPopover(); }
        });
    }

    const indicator = document.getElementById("scrollPageIndicator");
    if (indicator) {
        indicator.title = "Click to jump to a page";
        indicator.addEventListener("click", (e) => {
            e.stopPropagation();
            window.openZoomMenuPopover(true);
        });
    }

    document.addEventListener("mousedown", (e) => {
        if (!pop || pop.style.display !== "block") return;
        if (pop.contains(e.target) || e.target === zoomLabel || e.target === indicator) return;
        window.closeZoomMenuPopover();
    });
})();


// Wheel on any active document pane (delegate from workspace root)
(function bindViewerWheel() {
    const root = document.getElementById("workspaceRoot") || document;
    root.addEventListener("wheel", e => {
        const viewer = activeViewerEl();
        if (!viewer || !(viewer === e.target || viewer.contains(e.target))) return;

        // Horizontal pan when Shift is held (with or without Ctrl):
        //  - Shift + wheel
        //  - Ctrl + Shift + wheel  (natural next to zoom; must NOT zoom)
        // Pure Ctrl/Meta + wheel (no Shift) stays zoom.
        if (e.shiftKey) {
            e.preventDefault();
            // Prefer deltaX when the device already sends it; else map vertical wheel → sideways
            const dx = (Math.abs(e.deltaX) > Math.abs(e.deltaY)) ? e.deltaX : e.deltaY;
            viewer.scrollLeft += dx;
            return;
        }

        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();

            // ✨ THE FRAMERATE LOCK
            if (isZooming) return;
            isZooming = true;

            requestAnimationFrame(() => {
                const zoomSensitivity = 0.002;
                let zoomDelta = 1 - (e.deltaY * zoomSensitivity);
                let targetZoom = window.currentZoom * zoomDelta;

                window.applySmartZoom(targetZoom, e.clientX, e.clientY);
                isZooming = false;
            });
        }
    }, { passive: false });
})();

// Scroll does not bubble — capture on document, filter to active viewer
let scrollIndicatorHideTimer = null;
let scrollIndicatorRaf = null;

function findClosestPageIndex(viewer) {
    const wrappers = Array.from(viewer.querySelectorAll(".pageWrapper"));
    const total = wrappers.length;
    if (total === 0) return { index: 0, total: 0 };

    const viewerRect = viewer.getBoundingClientRect();
    const viewerTargetY = viewerRect.top + (viewerRect.height / 3);

    let closestIndex = 0;
    let minDiff = Infinity;

    wrappers.forEach((w, index) => {
        const rect = w.getBoundingClientRect();
        const wrapperTargetY = rect.top + (rect.height / 3);
        const diff = Math.abs(wrapperTargetY - viewerTargetY);
        if (diff < minDiff) {
            minDiff = diff;
            closestIndex = index;
        }
    });

    return { index: closestIndex, total };
}

function updateScrollPageIndicator(viewer) {
    const indicator = document.getElementById("scrollPageIndicator");
    if (!indicator) return;

    const { index, total } = findClosestPageIndex(viewer);
    if (total === 0) {
        indicator.classList.remove("visible");
        return;
    }

    indicator.textContent = `Page ${index + 1} / ${total}`;
    const historySidebar = document.getElementById("historySidebar");
    indicator.classList.toggle("sidebar-shifted", !!(historySidebar && historySidebar.classList.contains("sidebar-open")));
    indicator.classList.add("visible");

    if (scrollIndicatorHideTimer) clearTimeout(scrollIndicatorHideTimer);
    scrollIndicatorHideTimer = setTimeout(() => {
        indicator.classList.remove("visible");
        scrollIndicatorHideTimer = null;
    }, 1400);
}

document.addEventListener("scroll", (e) => {
    const viewer = activeViewerEl();
    if (!viewer || e.target !== viewer) return;

    if (!scrollIndicatorRaf) {
        scrollIndicatorRaf = requestAnimationFrame(() => {
            scrollIndicatorRaf = null;
            updateScrollPageIndicator(viewer);
        });
    }

    if (!syncScrollTimeout) {
        syncScrollTimeout = setTimeout(() => {
            const { index: closestIndex, total } = findClosestPageIndex(viewer);
            if (total === 0) {
                syncScrollTimeout = null;
                return;
            }

            const thumbs = document.querySelectorAll(".thumb-item");
            const activeThumb = thumbs[closestIndex];

            if (activeThumb) {
                thumbs.forEach(t => {
                    t.style.borderColor = "#ddd";
                    t.style.background = "#f4f6f8";
                });
                activeThumb.style.borderColor = "#0af";
                activeThumb.style.background = "#e6f7ff";

                const historySidebar = document.getElementById("historySidebar");
                const pagesTab = document.getElementById("pagesTab");

                if (historySidebar && pagesTab
                    && historySidebar.classList.contains("sidebar-open")
                    && pagesTab.classList.contains("active")) {
                    const targetTop = activeThumb.offsetTop - (pagesTab.clientHeight / 2) + (activeThumb.clientHeight / 2);
                    pagesTab.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
                }
            }
            syncScrollTimeout = null;
        }, 150);
    }
}, true);