// ==========================================
// snippet.js: THE CUT & PASTE ENGINE
// ==========================================

window.extractCanvasSnippet = function(container, rectX, rectY, rectW, rectH, bgColor = "#ffffff", isCopyMode = false) {
    const pageCanvas = container.querySelector('.pageCanvas');
    if (!pageCanvas) return;

    const wrapper = container.closest('.pageWrapper');
    const displayW = parseFloat(wrapper.dataset.baseWidth) || parseFloat(container.style.width);
    const displayH = parseFloat(wrapper.dataset.baseHeight) || parseFloat(container.style.height);
    
    const scaleX = pageCanvas.width / displayW;
    const scaleY = pageCanvas.height / displayH;

    // Whole CSS pixels for placement + integer canvas samples (avoids half-pixel seams)
    let cssX = Math.round(rectX);
    let cssY = Math.round(rectY);
    let cssW = Math.max(1, Math.round(rectW));
    let cssH = Math.max(1, Math.round(rectH));
    // Clamp into page
    cssX = Math.max(0, Math.min(cssX, Math.max(0, Math.round(displayW) - 1)));
    cssY = Math.max(0, Math.min(cssY, Math.max(0, Math.round(displayH) - 1)));
    cssW = Math.min(cssW, Math.max(1, Math.round(displayW) - cssX));
    cssH = Math.min(cssH, Math.max(1, Math.round(displayH) - cssY));

    // Map CSS → canvas with integer source rect (round after scale so lines stay sharp)
    let sx = Math.round(cssX * scaleX);
    let sy = Math.round(cssY * scaleY);
    let sw = Math.max(1, Math.round(cssW * scaleX));
    let sh = Math.max(1, Math.round(cssH * scaleY));
    // Keep source inside canvas
    if (sx + sw > pageCanvas.width) sw = Math.max(1, pageCanvas.width - sx);
    if (sy + sh > pageCanvas.height) sh = Math.max(1, pageCanvas.height - sy);

    // Re-derive CSS size from the actual canvas sample so display box matches pixels 1:1
    cssW = Math.max(1, Math.round(sw / scaleX));
    cssH = Math.max(1, Math.round(sh / scaleY));

    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = sw;
    tempCanvas.height = sh;
    const ctx = tempCanvas.getContext("2d", { alpha: false });
    // Nearest-neighbor sample into temp — avoids blurry edge lines when re-placed
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
        pageCanvas,
        sx, sy, sw, sh,
        0, 0, sw, sh
    );
    
    const base64Data = tempCanvas.toDataURL("image/png");

    // --- 1. THE WHITEOUT PATCH (Only if NOT copying) ---
    let whiteout = null;
    if (!isCopyMode) {
        whiteout = document.createElement("div");
        whiteout.className = "shapeOverlay shape-rect"; 
        whiteout.style.left = cssX + "px";
        whiteout.style.top = cssY + "px";
        whiteout.style.width = cssW + "px";
        whiteout.style.height = cssH + "px";
        whiteout.style.backgroundColor = bgColor;
        whiteout.style.position = "absolute";
        whiteout.style.boxSizing = "border-box";
        // Same layer as other decorative overlays (CSS .shapeOverlay z-index: 10).
        // Do NOT force a high inline z-index — that buried text/toolbars under the snip.
        whiteout.style.border = "none";
        whiteout.style.margin = "0px";
        whiteout.style.padding = "0px";

        const woDrag = document.createElement("div"); woDrag.className = "textDragHandle"; woDrag.innerHTML = "⠿";
        const woResize = document.createElement("div"); woResize.className = "resizeHandle";
        const woDel = window.createDeleteHandle ? window.createDeleteHandle(whiteout) : document.createElement("div"); 
        
        whiteout.append(woDrag, woDel, woResize);
        container.appendChild(whiteout);
        if (window.makeDraggable) window.makeDraggable(whiteout, woResize, woDrag);
    }

    // --- 2. THE DRAGGABLE SNIPPET ---
    const snippet = document.createElement("div");
    snippet.className = "overlayImg"; 
    snippet.style.left = cssX + "px"; 
    snippet.style.top = cssY + "px";
    snippet.style.width = cssW + "px";
    snippet.style.height = cssH + "px";
    snippet.style.position = "absolute";
    snippet.style.boxSizing = "border-box";
    snippet.style.border = "none";
    snippet.style.margin = "0px";
    snippet.style.padding = "0px";
    snippet.dataset.snippet = "1";

    const img = document.createElement("img");
    img.src = base64Data;
    img.style.width = "100%";
    img.style.height = "100%";
    img.style.pointerEvents = "none";
    img.style.display = "block";
    img.style.imageRendering = "pixelated"; // keep hard table lines when zoomed 

    const snipDrag = document.createElement("div"); snipDrag.className = "textDragHandle"; snipDrag.innerHTML = "⠿";
    const snipRotate = document.createElement("div"); snipRotate.className = "rotateHandle"; snipRotate.innerHTML = "&#8635;";
    const snipResize = document.createElement("div"); snipResize.className = "resizeHandle";
    const snipDel = window.createDeleteHandle ? window.createDeleteHandle(snippet) : document.createElement("div");

    snippet.append(img, snipDrag, snipRotate, snipDel, snipResize);
    container.appendChild(snippet);
    
    if (window.makeDraggable) window.makeDraggable(snippet, snipResize, snipDrag);
    
    if (window.setActiveOverlay) {
        setTimeout(() => window.setActiveOverlay(snippet), 10);
    }

    // --- 3. Instruction tape (macro commit) ---
    // createNode assigns stack z (max+1) in call order: whiteout first, then snip on top.
    if (window.GaProcessor) {
        const steps = [];
        if (whiteout) {
            steps.push(window.GaProcessor.build.createNode(whiteout, "Whiteout"));
        }
        steps.push(window.GaProcessor.build.createNode(snippet, "Snippet"));
        window.GaProcessor.commit(
            window.GaProcessor.build.compound(
                steps,
                isCopyMode ? "Copy Snippet" : "Cut & Paste Snippet"
            )
        );
    }
};

/**
 * Capture a selected area of a PDF page (base canvas + decorative overlays) and save as JPEG.
 */
window.exportAreaAsJpeg = async function(container, rectX, rectY, rectW, rectH) {
    const pageCanvas = container ? container.querySelector(".pageCanvas") : null;
    if (!pageCanvas) return;

    const wrapper = container.closest(".pageWrapper");
    const displayW = (wrapper && parseFloat(wrapper.dataset.baseWidth)) || parseFloat(container.style.width) || pageCanvas.width;
    const displayH = (wrapper && parseFloat(wrapper.dataset.baseHeight)) || parseFloat(container.style.height) || pageCanvas.height;

    const scaleX = pageCanvas.width / displayW;
    const scaleY = pageCanvas.height / displayH;

    let cssX = Math.round(rectX);
    let cssY = Math.round(rectY);
    let cssW = Math.max(1, Math.round(rectW));
    let cssH = Math.max(1, Math.round(rectH));

    cssX = Math.max(0, Math.min(cssX, Math.max(0, Math.round(displayW) - 1)));
    cssY = Math.max(0, Math.min(cssY, Math.max(0, Math.round(displayH) - 1)));
    cssW = Math.min(cssW, Math.max(1, Math.round(displayW) - cssX));
    cssH = Math.min(cssH, Math.max(1, Math.round(displayH) - cssY));

    let sx = Math.round(cssX * scaleX);
    let sy = Math.round(cssY * scaleY);
    let sw = Math.max(1, Math.round(cssW * scaleX));
    let sh = Math.max(1, Math.round(cssH * scaleY));
    if (sx + sw > pageCanvas.width) sw = Math.max(1, pageCanvas.width - sx);
    if (sy + sh > pageCanvas.height) sh = Math.max(1, pageCanvas.height - sy);

    const viewer = (typeof window.getActiveViewer === "function" && window.getActiveViewer())
        || (window.APP && APP.DOM && APP.DOM.viewer)
        || document;
    const wrappers = Array.from(viewer.querySelectorAll(".pageWrapper"));
    const pageNum = wrapper ? (wrappers.indexOf(wrapper) + 1 || 1) : 1;
    const baseName = String(window.currentPdfName || "document")
        .replace(/(?:\.(?:pdf|gapdf|docx|xlsx|xls|xlsm|csv)|\s*\(\d+\)\s*)+$/ig, "")
        .trim() || "document";
    const defaultFileName = `${baseName}_page${pageNum}_snip.jpg`;

    if (typeof window.acquireSaveDestination !== "function" || typeof window.writeSaveDestination !== "function") {
        if (typeof window.customAlert === "function") {
            window.customAlert("Save helper is not ready.");
        }
        return;
    }

    const dest = await window.acquireSaveDestination({
        defaultFileName,
        description: "JPEG Image",
        accept: { "image/jpeg": [".jpg", ".jpeg"] },
        extension: ".jpg",
        filterName: "JPEG Image",
        filterExtensions: ["jpg", "jpeg"],
        modalTitle: "📷 Save Snip As JPEG"
    });
    if (!dest) return;

    try {
        const outCanvas = document.createElement("canvas");
        outCanvas.width = sw;
        outCanvas.height = sh;
        const ctx = outCanvas.getContext("2d", { alpha: false });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, sw, sh);
        ctx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

        const decorative = Array.from(container.querySelectorAll(".textOverlay, .shapeOverlay, .overlayImg"));
        const cRect = container.getBoundingClientRect();
        const zoom = window.currentZoom || 1;
        const hasIntersectingOverlay = decorative.some((o) => {
            const r = o.getBoundingClientRect();
            const ox = (r.left - cRect.left) / zoom;
            const oy = (r.top - cRect.top) / zoom;
            const ow = r.width / zoom;
            const oh = r.height / zoom;
            return ox < cssX + cssW && ox + ow > cssX && oy < cssY + cssH && oy + oh > cssY;
        });

        if (hasIntersectingOverlay && typeof window.html2canvas === "function") {
            const formFields = container.querySelectorAll(".formFieldOverlay");
            const stencils = container.querySelectorAll(".stencil-box, .ga-find-hit, .selection-marquee");
            const handles = container.querySelectorAll(".textControls, .textDragHandle, .rotateHandle, .resizeHandle, .deleteHandle");
            const textLayer = container.querySelector(".textLayer");
            const prevTextVis = textLayer ? textLayer.style.visibility : "";
            const prevCanvasVis = pageCanvas.style.visibility;
            const savedOverlayState = decorative.map((o) => ({
                outline: o.style.outline,
                wasActive: o.classList.contains("overlay-active"),
                wasMulti: o.classList.contains("multi-selected")
            }));

            try {
                pageCanvas.style.visibility = "hidden";
                if (textLayer) textLayer.style.visibility = "hidden";
                formFields.forEach((f) => { f.style.visibility = "hidden"; });
                stencils.forEach((s) => { s.style.visibility = "hidden"; });
                handles.forEach((h) => { h.style.display = "none"; });
                decorative.forEach((o) => {
                    o.style.outline = "none";
                    o.classList.remove("overlay-active", "multi-selected");
                });

                const overlayCanvas = await window.html2canvas(container, {
                    scale: scaleX,
                    x: cssX,
                    y: cssY,
                    width: cssW,
                    height: cssH,
                    backgroundColor: null,
                    useCORS: true,
                    logging: false
                });
                ctx.drawImage(overlayCanvas, 0, 0, sw, sh);
            } finally {
                pageCanvas.style.visibility = prevCanvasVis;
                if (textLayer) textLayer.style.visibility = prevTextVis;
                formFields.forEach((f) => { f.style.visibility = ""; });
                stencils.forEach((s) => { s.style.visibility = ""; });
                handles.forEach((h) => { h.style.display = ""; });
                decorative.forEach((o, idx) => {
                    const st = savedOverlayState[idx];
                    o.style.outline = st.outline || "";
                    if (st.wasActive) o.classList.add("overlay-active");
                    if (st.wasMulti) o.classList.add("multi-selected");
                });
            }
        }

        const blob = await new Promise((resolve) => outCanvas.toBlob(resolve, "image/jpeg", 0.92));
        if (!blob) throw new Error("Failed to encode JPEG image.");
        await window.writeSaveDestination(dest, blob);
    } catch (err) {
        console.error("[exportAreaAsJpeg] failed:", err);
        if (typeof window.customAlert === "function") {
            window.customAlert("Failed to save JPEG snip: " + (err && err.message ? err.message : err));
        }
    }
};
