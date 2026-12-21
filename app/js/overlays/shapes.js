window.renderArrowSvg = function (shapeEl) {
    if (!shapeEl) return;
    const oldSvg = shapeEl.querySelector(".arrow-svg");
    if (oldSvg) oldSvg.remove();

    const w = Math.max(12, parseFloat(shapeEl.style.width) || shapeEl.offsetWidth || 60);
    const h = Math.max(12, parseFloat(shapeEl.style.height) || shapeEl.offsetHeight || 20);
    const color = parseColorToHex(shapeEl.dataset && shapeEl.dataset.arrowColor, "#e11d48");
    const sw = Math.max(1, Math.min(16, parseFloat(shapeEl.dataset && shapeEl.dataset.arrowWidth) || 3));
    const headLen = Math.min(w * 0.45, Math.max(10, sw * 3.6));
    const headHalfH = Math.min(h * 0.46, Math.max(5, sw * 2.2));
    const cy = h / 2;
    const shaftEndX = Math.max(2, w - headLen + 1);

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "arrow-svg");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.style.cssText = "display:block;width:100%;height:100%;pointer-events:none;overflow:visible;";

    const line = document.createElementNS(svgNS, "line");
    line.setAttribute("x1", "1");
    line.setAttribute("y1", String(cy));
    line.setAttribute("x2", String(shaftEndX));
    line.setAttribute("y2", String(cy));
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", String(sw));
    line.setAttribute("stroke-linecap", "round");

    const head = document.createElementNS(svgNS, "polygon");
    head.setAttribute("points", `${w},${cy} ${w - headLen},${cy - headHalfH} ${w - headLen},${cy + headHalfH}`);
    head.setAttribute("fill", color);

    svg.append(line, head);
    shapeEl.insertBefore(svg, shapeEl.firstChild);
};

window.buildArrowControls = function (shapeEl) {
    const controls = document.createElement("div");
    controls.className = "textControls";
    controls.addEventListener("mousedown", (e) => e.stopPropagation());

    const colorInput = document.createElement("input");
    colorInput.type = "color";
    colorInput.value = parseColorToHex(shapeEl.dataset && shapeEl.dataset.arrowColor, "#e11d48");
    colorInput.title = "Arrow Color";

    const widthInput = document.createElement("input");
    widthInput.type = "number";
    widthInput.min = "1";
    widthInput.max = "16";
    widthInput.step = "1";
    widthInput.style.width = "42px";
    widthInput.title = "Arrow Thickness";
    widthInput.value = String(Math.max(1, Math.min(16, parseInt(shapeEl.dataset && shapeEl.dataset.arrowWidth, 10) || 3)));

    let startData = null;
    controls.addEventListener("mousedown", () => {
        startData = {
            arrowColor: shapeEl.dataset.arrowColor || "#e11d48",
            arrowWidth: shapeEl.dataset.arrowWidth || "3"
        };
    });

    const applyArrow = () => {
        const c = parseColorToHex(colorInput.value, "#e11d48");
        const sw = Math.max(1, Math.min(16, parseInt(widthInput.value, 10) || 3));
        widthInput.value = String(sw);
        shapeEl.dataset.arrowColor = c;
        shapeEl.dataset.arrowWidth = String(sw);
        const minH = Math.max(16, sw * 5);
        const prevH = parseFloat(shapeEl.style.height) || minH;
        if (prevH < minH) {
            const prevTop = parseFloat(shapeEl.style.top) || 0;
            shapeEl.style.height = minH + "px";
            shapeEl.style.top = (prevTop + (prevH - minH) / 2) + "px";
        }
        if (window.APP) {
            window.APP.arrowColor = c;
            window.APP.arrowWidth = sw;
        }
        window.renderArrowSvg(shapeEl);
        if (window.adjustToolbarPosition) window.adjustToolbarPosition(shapeEl);
    };

    colorInput.addEventListener("input", applyArrow);
    widthInput.addEventListener("input", applyArrow);
    controls.addEventListener("change", () => {
        if (!startData || !window.GaProcessor) return;
        const endData = {
            arrowColor: shapeEl.dataset.arrowColor || "#e11d48",
            arrowWidth: shapeEl.dataset.arrowWidth || "3"
        };
        if (startData.arrowColor !== endData.arrowColor || startData.arrowWidth !== endData.arrowWidth) {
            window.GaProcessor.commit(window.GaProcessor.build.dataset(shapeEl, startData, endData, "Edit Arrow"));
        }
    });

    controls.append(colorInput, widthInput);
    const rotateHandle = document.createElement("div");
    rotateHandle.className = "rotateHandle";
    rotateHandle.innerHTML = "&#8635;";
    rotateHandle.style.cursor = "grab";
    const dragHandle = document.createElement("div");
    dragHandle.className = "textDragHandle";
    dragHandle.innerHTML = "⠿";
    const deleteHandle = window.createDeleteHandle(shapeEl);
    shapeEl.append(controls, rotateHandle, dragHandle, deleteHandle);
};

window.buildSmoothInkPath = function (points) {
    if (!points || !points.length) return "";
    if (points.length === 1) {
        const p = points[0];
        return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${(p.x + 0.5).toFixed(1)} ${(p.y + 0.5).toFixed(1)}`;
    }
    if (points.length === 2) {
        return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
    }
    let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
    for (let i = 1; i < points.length - 1; i++) {
        const mx = ((points[i].x + points[i + 1].x) / 2).toFixed(1);
        const my = ((points[i].y + points[i + 1].y) / 2).toFixed(1);
        d += ` Q ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)} ${mx} ${my}`;
    }
    const last = points[points.length - 1];
    d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
    return d;
};

window.renderInkSvg = function (shapeEl) {
    if (!shapeEl) return;
    const oldSvg = shapeEl.querySelector(".ink-svg");
    if (oldSvg) oldSvg.remove();

    const d = (shapeEl.dataset && shapeEl.dataset.inkPath) || "";
    const vb = (shapeEl.dataset && shapeEl.dataset.inkViewBox) || "0 0 100 100";
    const color = parseColorToHex(shapeEl.dataset && shapeEl.dataset.inkColor, "#111827");
    const sw = Math.max(1, Math.min(20, parseFloat(shapeEl.dataset && shapeEl.dataset.inkWidth) || 3));
    const op = Math.max(0.2, Math.min(1, parseFloat(shapeEl.dataset && shapeEl.dataset.inkOpacity) || 1));

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "ink-svg");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.setAttribute("viewBox", vb);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.style.cssText = "display:block;width:100%;height:100%;pointer-events:none;overflow:visible;";

    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", color);
    path.setAttribute("stroke-width", String(sw));
    path.setAttribute("stroke-opacity", String(op));
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("vector-effect", "non-scaling-stroke");

    svg.appendChild(path);
    shapeEl.insertBefore(svg, shapeEl.firstChild);
};

window.INK_SWATCHES = ["#111827", "#dc2626", "#2563eb", "#16a34a"];

window.buildInkControls = function (shapeEl) {
    const controls = document.createElement("div");
    controls.className = "textControls";
    controls.addEventListener("mousedown", (e) => e.stopPropagation());

    let currentHex = parseColorToHex(shapeEl.dataset && shapeEl.dataset.inkColor, "#111827");
    let currentWidth = Math.max(1, Math.min(20, parseInt(shapeEl.dataset && shapeEl.dataset.inkWidth, 10) || 3));
    let currentOpacity = Math.max(0.25, Math.min(1, parseFloat(shapeEl.dataset && shapeEl.dataset.inkOpacity) || 1));

    const swatchRow = document.createElement("div");
    swatchRow.style.cssText = "display:flex;align-items:center;gap:4px;";
    const swatchBtns = window.INK_SWATCHES.map((hex) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "highlight-swatch-btn";
        b.style.backgroundColor = hex;
        b.dataset.color = hex;
        b.title = "Ink " + hex;
        swatchRow.appendChild(b);
        return b;
    });

    const colorInput = document.createElement("input");
    colorInput.type = "color";
    colorInput.value = currentHex;
    colorInput.title = "Ink Color";

    const widthInput = document.createElement("input");
    widthInput.type = "number";
    widthInput.min = "1";
    widthInput.max = "20";
    widthInput.step = "1";
    widthInput.style.width = "40px";
    widthInput.value = String(currentWidth);
    widthInput.title = "Ink Thickness";

    const opacityRange = document.createElement("input");
    opacityRange.type = "range";
    opacityRange.className = "highlight-opacity-range";
    opacityRange.min = "0.25";
    opacityRange.max = "1";
    opacityRange.step = "0.05";
    opacityRange.value = String(currentOpacity);
    opacityRange.title = "Ink Opacity";

    const syncSwatches = (hex) => {
        const norm = parseColorToHex(hex, "#111827");
        swatchBtns.forEach((b) => b.classList.toggle("is-active", b.dataset.color === norm));
    };

    const applyInk = (hex, w, op) => {
        currentHex = parseColorToHex(hex, "#111827");
        currentWidth = Math.max(1, Math.min(20, parseInt(w, 10) || 3));
        currentOpacity = Math.max(0.25, Math.min(1, Number(op) || 1));
        colorInput.value = currentHex;
        widthInput.value = String(currentWidth);
        opacityRange.value = String(currentOpacity);
        shapeEl.dataset.inkColor = currentHex;
        shapeEl.dataset.inkWidth = String(currentWidth);
        shapeEl.dataset.inkOpacity = String(currentOpacity);
        if (window.APP) {
            window.APP.inkColor = currentHex;
            window.APP.inkWidth = currentWidth;
            window.APP.inkOpacity = currentOpacity;
        }
        syncSwatches(currentHex);
        window.renderInkSvg(shapeEl);
        if (window.adjustToolbarPosition) window.adjustToolbarPosition(shapeEl);
    };

    let startData = null;
    controls.addEventListener("mousedown", () => {
        startData = {
            inkColor: shapeEl.dataset.inkColor || "#111827",
            inkWidth: shapeEl.dataset.inkWidth || "3",
            inkOpacity: shapeEl.dataset.inkOpacity || "1"
        };
    });

    swatchBtns.forEach((b) => {
        b.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const before = {
                inkColor: shapeEl.dataset.inkColor || "#111827",
                inkWidth: shapeEl.dataset.inkWidth || "3",
                inkOpacity: shapeEl.dataset.inkOpacity || "1"
            };
            applyInk(b.dataset.color, currentWidth, currentOpacity);
            const after = {
                inkColor: shapeEl.dataset.inkColor,
                inkWidth: shapeEl.dataset.inkWidth,
                inkOpacity: shapeEl.dataset.inkOpacity
            };
            if (before.inkColor !== after.inkColor && window.GaProcessor) {
                window.GaProcessor.commit(window.GaProcessor.build.dataset(shapeEl, before, after, "Change Ink Color"));
            }
        });
    });

    colorInput.addEventListener("input", () => applyInk(colorInput.value, currentWidth, currentOpacity));
    widthInput.addEventListener("input", () => applyInk(currentHex, widthInput.value, currentOpacity));
    opacityRange.addEventListener("input", () => applyInk(currentHex, currentWidth, parseFloat(opacityRange.value)));
    controls.addEventListener("change", () => {
        if (!startData || !window.GaProcessor) return;
        const endData = {
            inkColor: shapeEl.dataset.inkColor || "#111827",
            inkWidth: shapeEl.dataset.inkWidth || "3",
            inkOpacity: shapeEl.dataset.inkOpacity || "1"
        };
        if (startData.inkColor !== endData.inkColor || startData.inkWidth !== endData.inkWidth || startData.inkOpacity !== endData.inkOpacity) {
            window.GaProcessor.commit(window.GaProcessor.build.dataset(shapeEl, startData, endData, "Edit Ink Style"));
        }
    });

    syncSwatches(currentHex);
    controls.append(swatchRow, colorInput, widthInput, opacityRange);
    const rotateHandle = document.createElement("div");
    rotateHandle.className = "rotateHandle";
    rotateHandle.innerHTML = "&#8635;";
    rotateHandle.style.cursor = "grab";
    const dragHandle = document.createElement("div");
    dragHandle.className = "textDragHandle";
    dragHandle.innerHTML = "⠿";
    const deleteHandle = window.createDeleteHandle(shapeEl);
    shapeEl.append(controls, rotateHandle, dragHandle, deleteHandle);
};

window.createInkOverlayFromPoints = function (container, points, opts) {
    if (!container || !points || !points.length) return null;
    const options = opts || {};
    const color = parseColorToHex(options.color || (window.APP && window.APP.inkColor) || "#111827", "#111827");
    const sw = Math.max(1, Math.min(20, Number(options.width || (window.APP && window.APP.inkWidth) || 3)));
    const op = Math.max(0.25, Math.min(1, Number(options.opacity != null ? options.opacity : ((window.APP && window.APP.inkOpacity) || 1))));

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    points.forEach((p) => {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
    });
    const pad = Math.max(5, sw * 1.5);
    const left = minX - pad;
    const top = minY - pad;
    const w = Math.max(14, (maxX - minX) + pad * 2);
    const h = Math.max(14, (maxY - minY) + pad * 2);
    const localPts = points.map((p) => ({ x: p.x - left, y: p.y - top }));

    const overlay = document.createElement("div");
    overlay.className = "shapeOverlay shape-ink";
    overlay.style.position = "absolute";
    overlay.style.left = left + "px";
    overlay.style.top = top + "px";
    overlay.style.width = w + "px";
    overlay.style.height = h + "px";
    overlay.style.backgroundColor = "transparent";
    overlay.style.border = "none";
    overlay.style.boxSizing = "border-box";
    overlay.dataset.inkPath = window.buildSmoothInkPath(localPts);
    overlay.dataset.inkViewBox = `0 0 ${w.toFixed(1)} ${h.toFixed(1)}`;
    overlay.dataset.inkColor = color;
    overlay.dataset.inkWidth = String(sw);
    overlay.dataset.inkOpacity = String(op);

    window.renderInkSvg(overlay);
    window.buildInkControls(overlay);

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "resizeHandle";
    overlay.append(resizeHandle);
    container.appendChild(overlay);
    if (window.makeDraggable) window.makeDraggable(overlay, resizeHandle, overlay.querySelector(".textDragHandle"));
    return overlay;
};

window.HIGHLIGHT_SWATCHES = ["#ffeb3b", "#86efac", "#f9a8d4", "#93c5fd", "#fdba74"];

window.hexToRgba = function (hex, alpha) {
    const clean = parseColorToHex(hex, "#ffeb3b").slice(1);
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = Math.max(0.1, Math.min(0.9, Number.isFinite(Number(alpha)) ? Number(alpha) : 0.42));
    return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`;
};

function parseRgbaAlpha(colorStr, fallback) {
    if (!colorStr) return fallback;
    const m = String(colorStr).match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i);
    if (m) {
        const a = parseFloat(m[1]);
        if (Number.isFinite(a)) return a;
    }
    return fallback;
}

window.buildHighlightControls = function (shapeEl) {
    const controls = document.createElement("div");
    controls.className = "textControls";
    controls.addEventListener("mousedown", (e) => e.stopPropagation());

    let currentHex = parseColorToHex(
        (shapeEl.dataset && shapeEl.dataset.highlightColor) || shapeEl.style.backgroundColor,
        "#ffeb3b"
    );
    let currentAlpha = parseFloat(shapeEl.dataset && shapeEl.dataset.highlightOpacity);
    if (!Number.isFinite(currentAlpha)) {
        currentAlpha = parseRgbaAlpha(shapeEl.style.backgroundColor, 0.42);
    }
    currentAlpha = Math.max(0.15, Math.min(0.75, currentAlpha));

    const swatchRow = document.createElement("div");
    swatchRow.style.cssText = "display:flex;align-items:center;gap:4px;";

    const colorInput = document.createElement("input");
    colorInput.type = "color";
    colorInput.value = currentHex;
    colorInput.title = "Highlight Color";

    const opacityRange = document.createElement("input");
    opacityRange.type = "range";
    opacityRange.className = "highlight-opacity-range";
    opacityRange.min = "0.15";
    opacityRange.max = "0.75";
    opacityRange.step = "0.05";
    opacityRange.value = String(Math.round(currentAlpha * 100) / 100);
    opacityRange.title = "Highlight Opacity";

    const opacityLabel = document.createElement("span");
    opacityLabel.className = "highlight-opacity-label";
    opacityLabel.textContent = Math.round(currentAlpha * 100) + "%";

    const swatchBtns = window.HIGHLIGHT_SWATCHES.map((swatchHex) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "highlight-swatch-btn";
        btn.style.backgroundColor = swatchHex;
        btn.title = "Highlight " + swatchHex;
        btn.dataset.color = swatchHex;
        swatchRow.appendChild(btn);
        return btn;
    });

    const syncSwatches = (hex) => {
        const norm = parseColorToHex(hex, "#ffeb3b");
        swatchBtns.forEach((btn) => {
            btn.classList.toggle("is-active", btn.dataset.color === norm);
        });
    };

    const applyHighlight = (hex, alpha) => {
        currentHex = parseColorToHex(hex, "#ffeb3b");
        currentAlpha = Math.max(0.15, Math.min(0.75, Number(alpha) || 0.42));
        colorInput.value = currentHex;
        opacityRange.value = String(Math.round(currentAlpha * 100) / 100);
        opacityLabel.textContent = Math.round(currentAlpha * 100) + "%";
        shapeEl.dataset.highlight = "1";
        shapeEl.dataset.highlightColor = currentHex;
        shapeEl.dataset.highlightOpacity = String(Math.round(currentAlpha * 100) / 100);
        shapeEl.style.backgroundColor = window.hexToRgba(currentHex, currentAlpha);
        shapeEl.style.border = "none";
        shapeEl.style.mixBlendMode = "multiply";
        if (window.APP) {
            window.APP.highlightColor = currentHex;
            window.APP.highlightOpacity = currentAlpha;
        }
        syncSwatches(currentHex);
        if (window.adjustToolbarPosition) window.adjustToolbarPosition(shapeEl);
    };

    let startStyle = "";
    controls.addEventListener("mousedown", () => {
        startStyle = shapeEl.style.cssText;
    });

    swatchBtns.forEach((btn) => {
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const before = shapeEl.style.cssText;
            applyHighlight(btn.dataset.color, currentAlpha);
            const after = shapeEl.style.cssText;
            if (before !== after && window.GaProcessor) {
                window.GaProcessor.commit(window.GaProcessor.build.style(shapeEl, before, after, "Change Highlight Color"));
            }
        });
    });

    colorInput.addEventListener("input", () => applyHighlight(colorInput.value, currentAlpha));
    opacityRange.addEventListener("input", () => applyHighlight(currentHex, parseFloat(opacityRange.value)));

    controls.addEventListener("change", () => {
        const endStyle = shapeEl.style.cssText;
        if (startStyle && startStyle !== endStyle && window.GaProcessor) {
            window.GaProcessor.commit(window.GaProcessor.build.style(shapeEl, startStyle, endStyle, "Change Highlight Style"));
        }
    });

    syncSwatches(currentHex);
    controls.append(swatchRow, colorInput, opacityRange, opacityLabel);

    const rotateHandle = document.createElement("div");
    rotateHandle.className = "rotateHandle";
    rotateHandle.innerHTML = "&#8635;";
    rotateHandle.style.cursor = "grab";
    const dragHandle = document.createElement("div");
    dragHandle.className = "textDragHandle";
    dragHandle.innerHTML = "⠿";
    const deleteHandle = window.createDeleteHandle(shapeEl);

    shapeEl.append(controls, rotateHandle, dragHandle, deleteHandle);
};

/**
 * Semi-transparent highlight bar. Uses rgba() fill + multiply blend so
 * underlying PDF text remains readable and is NOT erased by flattenCoveredText.
 */
window.createHighlightBox = function (container, x, y, w, h, opts) {
    const options = opts || {};
    const color = parseColorToHex(
        options.color || (window.APP && window.APP.highlightColor) || "#ffeb3b",
        "#ffeb3b"
    );
    const rawAlpha = options.opacity != null
        ? options.opacity
        : ((window.APP && window.APP.highlightOpacity) || 0.42);
    const alpha = Math.max(0.15, Math.min(0.75, Number(rawAlpha) || 0.42));

    const overlay = document.createElement("div");
    overlay.className = "shapeOverlay shape-rect shape-highlight";
    overlay.dataset.highlight = "1";
    overlay.dataset.highlightColor = color;
    overlay.dataset.highlightOpacity = String(Math.round(alpha * 100) / 100);
    overlay.style.left = x + "px";
    overlay.style.top = y + "px";
    overlay.style.width = Math.max(2, w) + "px";
    overlay.style.height = Math.max(2, h) + "px";
    overlay.style.backgroundColor = window.hexToRgba(color, alpha);
    overlay.style.border = "none";
    overlay.style.borderRadius = "2px";
    overlay.style.boxSizing = "border-box";
    overlay.style.position = "absolute";
    overlay.style.mixBlendMode = "multiply";
    overlay.title = "Highlight — click to change color or opacity";

    window.buildHighlightControls(overlay);

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "resizeHandle";
    overlay.append(resizeHandle);
    container.appendChild(overlay);
    if (window.makeDraggable) window.makeDraggable(overlay, resizeHandle, overlay.querySelector(".textDragHandle"));
    return overlay;
};

/**
 * Visual cover bar (not certified redaction). Same overlay type as a filled rect
 * so save / export / print / undo all work unchanged.
 */
window.createRedactBox = function (container, x, y, w, h, opts) {
    const options = opts || {};
    const color = options.color || "#000000";
    const overlay = document.createElement("div");
    overlay.className = "shapeOverlay shape-rect";
    overlay.dataset.redact = "1";
    overlay.style.left = x + "px";
    overlay.style.top = y + "px";
    overlay.style.width = Math.max(2, w) + "px";
    overlay.style.height = Math.max(2, h) + "px";
    overlay.style.backgroundColor = color;
    overlay.style.border = "none";
    overlay.style.boxSizing = "border-box";
    overlay.style.position = "absolute";
    overlay.title = "Visual cover only — not certified redaction";

    window.buildShapeControls(overlay, "rect");
    const controls = overlay.querySelector(".textControls");
    if (controls) {
        const colors = controls.querySelectorAll('input[type="color"]');
        const fillColor = colors.length > 1 ? colors[1] : colors[0];
        const noFill = controls.querySelector('label input[type="checkbox"]');
        const strokeW = controls.querySelector('input[type="number"]');
        if (fillColor) fillColor.value = color;
        if (noFill) noFill.checked = false;
        if (strokeW) strokeW.value = "0";
    }
    overlay.style.border = "none";
    overlay.style.backgroundColor = color;

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "resizeHandle";
    overlay.append(resizeHandle);
    container.appendChild(overlay);
    if (window.makeDraggable) window.makeDraggable(overlay, resizeHandle, overlay.querySelector(".textDragHandle"));
    return overlay;
};

window.createDeleteHandle = function(overlayEl) {
    const deleteHandle = document.createElement("div");
    deleteHandle.className = "deleteHandle"; deleteHandle.innerHTML = "&times;"; deleteHandle.title = "Delete";
    deleteHandle.addEventListener("mousedown", e => {
        e.stopPropagation();
        window.clearActiveOverlay();
        window.hideGuides();
        if (window.GaProcessor) {
            const inst = window.GaProcessor.build.deleteNode(overlayEl, "Delete Overlay");
            // Form cleanup before DOM remove so native twins are stripped for export
            if (overlayEl.classList.contains("formFieldOverlay")
                && typeof window.onFormFieldRemoved === "function") {
                window.onFormFieldRemoved(overlayEl);
            }
            overlayEl.remove();
            window.GaProcessor.commit(inst);
        } else {
            if (overlayEl.classList.contains("formFieldOverlay")
                && typeof window.onFormFieldRemoved === "function") {
                window.onFormFieldRemoved(overlayEl);
            }
            overlayEl.remove();
        }
    });
    return deleteHandle;
};

function parseColorToHex(colorStr, fallback) {
    if (!colorStr) return fallback;
    const trimmed = String(colorStr).trim();
    if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
        return "#" + trimmed[1] + trimmed[1] + trimmed[2] + trimmed[2] + trimmed[3] + trimmed[3];
    }
    if (typeof window.rgbToHex === "function") {
        try {
            const hex = window.rgbToHex(trimmed);
            if (hex && /^#[0-9a-f]{6}$/i.test(hex)) return hex.toLowerCase();
        } catch (_) { /* ignore */ }
    }
    const m = trimmed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (m) {
        const toHex = (n) => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, "0");
        return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
    }
    return fallback;
}

window.buildShapeControls = function(shapeEl, type) {
    if (shapeEl && ((shapeEl.dataset && shapeEl.dataset.highlight === "1") || shapeEl.classList.contains("shape-highlight"))) {
        return window.buildHighlightControls(shapeEl);
    }
    if (shapeEl && (type === "arrow" || shapeEl.classList.contains("shape-arrow"))) {
        return window.buildArrowControls(shapeEl);
    }
    if (shapeEl && (type === "ink" || shapeEl.classList.contains("shape-ink"))) {
        return window.buildInkControls(shapeEl);
    }
    const controls = document.createElement("div"); controls.className = "textControls"; controls.addEventListener("mousedown", e => e.stopPropagation());
    const strokeColor = document.createElement("input"); strokeColor.type = "color"; strokeColor.value = "#000000"; strokeColor.title = "Border Color";
    const rotateHandle = document.createElement("div"); rotateHandle.className = "rotateHandle"; rotateHandle.innerHTML = "&#8635;"; rotateHandle.style.cursor = "grab";
    const strokeWidth = document.createElement("input"); strokeWidth.type = "number"; strokeWidth.min = (type === "rect" || type === "circle") ? "0" : "1"; strokeWidth.step = "1";
    strokeWidth.value = 3; strokeWidth.style.width = "40px";
    strokeWidth.title = type === "line" ? "Thickness (or drag corner handle to thicken / redact)" : "Border Thickness (0 for no border)";
    controls.append(strokeColor, strokeWidth);

    if (type === "rect" || type === "circle") {
        const noBorderLabel = document.createElement("label");
        noBorderLabel.innerHTML = `<input type="checkbox"> No Border`;
        noBorderLabel.style.fontSize = "12px";
        const noBorderInput = noBorderLabel.querySelector("input");

        const fillColor = document.createElement("input"); fillColor.type = "color"; fillColor.value = "#ffffff"; fillColor.title = "Fill Color";
        const transparentCheck = document.createElement("label"); transparentCheck.innerHTML = `<input type="checkbox" checked> No Fill`; transparentCheck.style.fontSize = "12px";
        const noFillInput = transparentCheck.querySelector("input");
        controls.append(noBorderLabel, fillColor, transparentCheck);

        // Initialize from existing shapeEl.style (for reload / clone / redact)
        const bStyle = shapeEl.style.borderStyle || shapeEl.style.borderTopStyle || "";
        const bWidth = parseFloat(shapeEl.style.borderWidth || shapeEl.style.borderTopWidth || "");
        const borderIsNone = shapeEl.style.border === "none"
            || bStyle === "none"
            || (Number.isFinite(bWidth) && bWidth === 0);
        let lastStrokeWidth = (!borderIsNone && Number.isFinite(bWidth) && bWidth > 0) ? Math.round(bWidth) : 3;
        noBorderInput.checked = borderIsNone;
        strokeWidth.value = borderIsNone ? "0" : String(lastStrokeWidth);
        if (shapeEl.style.borderColor) {
            strokeColor.value = parseColorToHex(shapeEl.style.borderColor, "#000000");
        }

        const existingBg = (shapeEl.style.backgroundColor || "").trim().toLowerCase();
        const isTransparentBg = !existingBg || existingBg === "transparent" || /^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(existingBg);
        noFillInput.checked = isTransparentBg;
        if (!isTransparentBg) {
            fillColor.value = parseColorToHex(existingBg, "#ffffff");
        }

        if (type === "circle") {
            shapeEl.style.borderRadius = "50%";
        }
        const updateRect = () => {
            const wNum = parseFloat(strokeWidth.value);
            if (noBorderInput.checked || (Number.isFinite(wNum) && wNum <= 0)) {
                noBorderInput.checked = true;
                strokeWidth.value = "0";
                shapeEl.style.border = "none";
                shapeEl.style.borderWidth = "0px";
            } else {
                const w = Math.max(1, Number.isFinite(wNum) ? wNum : lastStrokeWidth || 3);
                lastStrokeWidth = w;
                strokeWidth.value = String(w);
                shapeEl.style.border = `${w}px solid ${strokeColor.value}`;
            }
            shapeEl.style.backgroundColor = noFillInput.checked ? "transparent" : fillColor.value;
            if (type === "circle") shapeEl.style.borderRadius = "50%";
            // Stroke changes shrink/grow the padding box under border-box; re-anchor chrome to OD
            if (window.adjustToolbarPosition) window.adjustToolbarPosition(shapeEl);
        };
        strokeColor.addEventListener("input", () => {
            if (noBorderInput.checked) {
                noBorderInput.checked = false;
                strokeWidth.value = String(lastStrokeWidth || 3);
            }
            updateRect();
        });
        strokeWidth.addEventListener("input", () => {
            const val = parseFloat(strokeWidth.value);
            noBorderInput.checked = !Number.isFinite(val) || val <= 0;
            updateRect();
        });
        noBorderInput.addEventListener("change", () => {
            if (!noBorderInput.checked && (parseFloat(strokeWidth.value) || 0) <= 0) {
                strokeWidth.value = String(lastStrokeWidth || 3);
            }
            updateRect();
        });
        fillColor.addEventListener("input", () => { noFillInput.checked = false; updateRect(); });
        noFillInput.addEventListener("change", updateRect);
    } else {
        // Restore spinner + color from current style (project load / clone)
        const existingH = parseFloat(shapeEl.style.height);
        if (!isNaN(existingH) && existingH > 0) strokeWidth.value = String(Math.max(1, Math.round(existingH)));
        if (shapeEl.style.backgroundColor) {
            try {
                const hex = window.rgbToHex ? window.rgbToHex(shapeEl.style.backgroundColor) : null;
                if (hex) strokeColor.value = hex;
            } catch (_) { /* keep default */ }
        }
        const updateLine = () => {
            const t = Math.max(1, parseFloat(strokeWidth.value) || 1);
            strokeWidth.value = String(t);
            // Grow thickness about the midline so chrome / OD don't jump one-sided
            const prevH = parseFloat(shapeEl.style.height) || t;
            const prevTop = parseFloat(shapeEl.style.top) || 0;
            const nextH = t;
            shapeEl.style.backgroundColor = strokeColor.value;
            shapeEl.style.height = nextH + "px";
            shapeEl.style.minHeight = "0px";
            if (nextH !== prevH) {
                shapeEl.style.top = (prevTop + (prevH - nextH) / 2) + "px";
            }
            if (window.adjustToolbarPosition) window.adjustToolbarPosition(shapeEl);
        };
        strokeColor.addEventListener("input", updateLine);
        strokeWidth.addEventListener("input", updateLine);
    }
    const dragHandle = document.createElement("div"); dragHandle.className = "textDragHandle"; dragHandle.innerHTML = "⠿";
    const deleteHandle = window.createDeleteHandle(shapeEl);

    let startStyle = "";
    controls.addEventListener("mousedown", () => { startStyle = shapeEl.style.cssText; });
    controls.addEventListener("change", () => {
        const endStyle = shapeEl.style.cssText;
        if (startStyle !== endStyle) {
            const before = startStyle; const target = shapeEl;
            if (window.GaProcessor) {
                window.GaProcessor.commit(window.GaProcessor.build.style(target, before, endStyle, "Change Shape Style"));
            }
        }
    });
    shapeEl.append(controls, rotateHandle, dragHandle, deleteHandle);
};

window.sampleCanvasBackgroundColor = function (container, x, y, w, h) {
    const canvas = container && container.querySelector(".pageCanvas");
    const wrapper = container && container.closest(".pageWrapper");
    if (!canvas || !canvas.width || !canvas.height) return "#ffffff";

    const baseW = parseFloat(wrapper && wrapper.dataset.baseWidth) || container.offsetWidth || canvas.width;
    const baseH = parseFloat(wrapper && wrapper.dataset.baseHeight) || container.offsetHeight || canvas.height;
    const sx = canvas.width / baseW;
    const sy = canvas.height / baseH;

    const px = Math.round(x * sx);
    const py = Math.round(y * sy);
    const pw = Math.max(1, Math.round(w * sx));
    const ph = Math.max(1, Math.round(h * sy));

    const pad = 2;
    const leftX = Math.max(0, Math.min(canvas.width - 1, px - pad));
    const rightX = Math.max(0, Math.min(canvas.width - 1, px + pw + pad));
    const topY = Math.max(0, Math.min(canvas.height - 1, py - pad));
    const bottomY = Math.max(0, Math.min(canvas.height - 1, py + ph + pad));

    const rectW = Math.max(1, rightX - leftX + 1);
    const rectH = Math.max(1, bottomY - topY + 1);

    let data;
    try {
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return "#ffffff";
        data = ctx.getImageData(leftX, topY, rectW, rectH).data;
    } catch (_) {
        return "#ffffff";
    }

    const buckets = new Map();
    const recordPixel = (cx, cy) => {
        const lx = cx - leftX;
        const ly = cy - topY;
        if (lx < 0 || ly < 0 || lx >= rectW || ly >= rectH) return;
        const idx = (ly * rectW + lx) * 4;
        const a = data[idx + 3];
        if (a < 10) return;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const key = `${r >> 3},${g >> 3},${b >> 3}`;
        let entry = buckets.get(key);
        if (!entry) {
            entry = { count: 0, sumR: 0, sumG: 0, sumB: 0 };
            buckets.set(key, entry);
        }
        entry.count++;
        entry.sumR += r;
        entry.sumG += g;
        entry.sumB += b;
    };

    const stepX = Math.max(1, Math.floor((rightX - leftX) / 50));
    const stepY = Math.max(1, Math.floor((bottomY - topY) / 50));
    for (let cx = leftX; cx <= rightX; cx += stepX) {
        recordPixel(cx, topY);
        recordPixel(cx, bottomY);
    }
    for (let cy = topY; cy <= bottomY; cy += stepY) {
        recordPixel(leftX, cy);
        recordPixel(rightX, cy);
    }

    let best = null;
    buckets.forEach((entry) => {
        if (!best || entry.count > best.count || (entry.count === best.count && (entry.sumR + entry.sumG + entry.sumB) > (best.sumR + best.sumG + best.sumB))) {
            best = entry;
        }
    });

    if (!best || !best.count) return "#ffffff";
    const r = Math.round(best.sumR / best.count);
    const g = Math.round(best.sumG / best.count);
    const b = Math.round(best.sumB / best.count);
    if (r >= 249 && g >= 249 && b >= 249) return "#ffffff";

    const toHex = (n) => n.toString(16).padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
};

window.createErasePatch = function (container, x, y, w, h, color) {
    if (!container) return null;
    const el = document.createElement("div");
    el.className = "shapeOverlay shape-rect shape-erase";
    el.dataset.erase = "1";
    el.style.left = (+Number(x).toFixed(2)) + "px";
    el.style.top = (+Number(y).toFixed(2)) + "px";
    el.style.width = Math.max(2, +Number(w).toFixed(2)) + "px";
    el.style.height = Math.max(2, +Number(h).toFixed(2)) + "px";
    el.style.backgroundColor = color || "#ffffff";
    el.style.border = "none";
    el.style.borderRadius = "0px";
    el.style.zIndex = "5";
    container.appendChild(el);
    return el;
};