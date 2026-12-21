// ==========================================
// text.js: TEXT BOXES & STAMP VACUUM
// ==========================================

// ✨ THE TEXT OVERLAY GENERATOR (WITH AUTO-CLEANUP!)
// Click anchor = bottom-left of the text box (natural writing baseline),
// not top-left — so the cursor sits where text will rest, not above it.
window.addTextOverlay = function(container, dropX, dropY) {
    const fontSize = 10;
    const lineHeight = 1.2;

    const overlay = document.createElement("div"); 
    overlay.className = "textOverlay overlay-active";
    overlay.style.left = dropX + "px"; 
    // Temporary top; corrected to bottom-left after layout measure
    overlay.style.top = dropY + "px";
    overlay.style.width = "max-content"; 
    overlay.style.minWidth = "20px"; 
    overlay.style.height = "auto";
    overlay.style.fontFamily = "Roboto";
    overlay.style.fontSize = fontSize + "px";
    overlay.style.color = "#000000";
    overlay.style.fontWeight = "400";
    overlay.style.lineHeight = String(lineHeight);
    overlay.style.boxSizing = "border-box";

    const textContent = document.createElement("div"); 
    textContent.className = "textContent"; 
    textContent.contentEditable = "true"; 
    textContent.style.width = "100%"; 
    textContent.style.outline = "none";
    textContent.style.overflowWrap = "nowrap";
	textContent.style.overflowWrap = "normal";
    const controls = document.createElement("div"); 
    controls.className = "textControls"; 
    controls.addEventListener("mousedown", e => e.stopPropagation());
    
    // Wire it up to our shiny new CSS-based Toolbar
    const toolbarObj = window.createRichTextToolbar(textContent, overlay); 
    controls.appendChild(toolbarObj.element);
    toolbarObj.sync("Roboto", fontSize, "#000000", "400", String(lineHeight));

    const dragHandle = document.createElement("div"); 
    dragHandle.className = "textDragHandle"; 
    dragHandle.innerHTML = "⠿"; 
    dragHandle.addEventListener("mousedown", () => textContent.blur());
	const rotateHandle = document.createElement("div"); rotateHandle.className = "rotateHandle"; rotateHandle.innerHTML = "&#8635;"; rotateHandle.style.cursor = "grab";
    
    const resizeHandle = document.createElement("div"); 
    resizeHandle.className = "resizeHandle"; 
    
    const deleteHandle = window.createDeleteHandle(overlay);

    overlay.append(controls, dragHandle, rotateHandle, deleteHandle, textContent, resizeHandle); 
    container.appendChild(overlay);

    // Bottom-left-ish anchor with a small downward nudge so the *glyphs* sit on the
    // click (empty line box is taller than the ink; 5px is a light baseline tweak).
    const TEXT_PLACE_NUDGE_Y = 5;
    const measuredH = overlay.offsetHeight
        || Math.ceil(fontSize * lineHeight) + 4; // + padding fallback
    overlay.style.top = Math.max(0, dropY - measuredH + TEXT_PLACE_NUDGE_Y) + "px";
    
    window.setActiveOverlay(overlay); 
    window.makeDraggable(overlay, resizeHandle, dragHandle);
    
    // Stack order (max+1) is applied inside build.createNode
    if (window.GaProcessor) {
        window.GaProcessor.commit(window.GaProcessor.build.createNode(overlay, "Add Text Box"));
    }

    // Auto-focus the new box so you can start typing immediately
    setTimeout(() => textContent.focus(), 10);
};


// ✨ THE TEXT VACUUM PROCESSOR
window.processSpansForStamp = function(selectedSpans, container) {
    if (!selectedSpans || selectedSpans.length === 0) return;

    // 1. Sort the captured spans visually (top-to-bottom, left-to-right)
    selectedSpans.sort((a, b) => {
        const aRect = a.getBoundingClientRect(); const bRect = b.getBoundingClientRect();
        if (Math.abs(aRect.top - bRect.top) < 8) return aRect.left - bRect.left;
        return aRect.top - bRect.top;
    });

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let combinedText = "", maxSpanHeight = 0, lastTop = -1;
    let baseStyles = { font: "Roboto", size: 12, color: "#000000", weight: "400", lineHeight: "1.2" };

    // 2. Loop through and extract the text and boundary box
    selectedSpans.forEach((span, i) => {
        const rect = span.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        
        const x = (rect.left - containerRect.left) / window.currentZoom;
        const y = (rect.top - containerRect.top) / window.currentZoom;
        const w = rect.width / window.currentZoom;
        const h = rect.height / window.currentZoom;

        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
        if (h > maxSpanHeight) maxSpanHeight = h; 

        // If the vertical drop is significant, add a line break!
        if (lastTop !== -1 && Math.abs(rect.top - lastTop) > 8) combinedText += "<br>";
        lastTop = rect.top;
        combinedText += span.textContent + " ";
        
        // Extract styles purely from the first captured word
        if (i === 0) {
            baseStyles = window.getSpanStyles(span, null);
        }
    });

    baseStyles.size = Math.max(8, Math.round(maxSpanHeight) - 1);
    
    // 3. Fire the modal with the vacuumed data!
    window.openEditModal(container, combinedText.trim(), { 
        x: minX - 2, y: minY - 2, width: (maxX - minX) + 6, height: (maxY - minY) + 4 
    }, baseStyles);
};

function clusterSpansByLine(spans) {
    const sorted = Array.from(spans).sort((a, b) => {
        const aRect = a.getBoundingClientRect();
        const bRect = b.getBoundingClientRect();
        if (Math.abs(aRect.top - bRect.top) < 8) return aRect.left - bRect.left;
        return aRect.top - bRect.top;
    });
    const lines = [];
    let current = [];
    let lastTop = null;
    sorted.forEach((span) => {
        const top = span.getBoundingClientRect().top;
        if (lastTop !== null && Math.abs(top - lastTop) > 8) {
            if (current.length) lines.push(current);
            current = [];
        }
        current.push(span);
        lastTop = top;
    });
    if (current.length) lines.push(current);
    return lines;
}

function boundsFromClientRects(spans, container) {
    const containerRect = container.getBoundingClientRect();
    const z = window.currentZoom || 1;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    spans.forEach((span) => {
        const rect = span.getBoundingClientRect();
        const x = (rect.left - containerRect.left) / z;
        const y = (rect.top - containerRect.top) / z;
        const w = rect.width / z;
        const h = rect.height / z;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + w);
        maxY = Math.max(maxY, y + h);
    });
    const pad = 1.5;
    return {
        x: minX - pad,
        y: minY - pad,
        w: (maxX - minX) + pad * 2,
        h: (maxY - minY) + pad * 2
    };
}

/**
 * Cover selected PDF text spans (or a freehand box) with filled rects.
 * Visual cover only — same as a black rectangle on export.
 */
window.processSpansForRedact = function (selectedSpans, container, fallbackBox) {
    const boxes = [];
    if (selectedSpans && selectedSpans.length) {
        clusterSpansByLine(selectedSpans).forEach((line) => {
            const b = boundsFromClientRects(line, container);
            if (b.w >= 1 && b.h >= 1) boxes.push(b);
        });
    } else if (fallbackBox && fallbackBox.w >= 4 && fallbackBox.h >= 4) {
        boxes.push(fallbackBox);
    }
    if (!boxes.length || typeof window.createRedactBox !== "function") return [];

    if (typeof window.clearActiveOverlay === "function") window.clearActiveOverlay(true);
    const created = boxes.map((b) => window.createRedactBox(container, b.x, b.y, b.w, b.h));
    if (window.GaProcessor) {
        const steps = created.map((el) => window.GaProcessor.build.createNode(el, "Redact"));
        window.GaProcessor.commit(
            steps.length === 1 ? steps[0] : window.GaProcessor.build.compound(steps, "Redact")
        );
    }
    return created;
};

function trimTokenOffsets(text, s, e) {
    const raw = text.slice(s, e);
    if (/^\([+\-$€£¥]?\d[\d,.\s]*%?\)[.,;:!?]*$/.test(raw)) {
        let ee = e;
        while (ee > s && /[.,;:!?]/.test(text[ee - 1])) ee--;
        return { start: s, end: ee };
    }
    let ss = s;
    let ee = e;
    while (ss < ee && /^[\(\[\{"'\u201C\u2018\u00AB`]$/.test(text[ss])) ss++;
    while (ee > ss && /^[.,;:!?\)\]\}"'\u201D\u2019\u00BB`]$/.test(text[ee - 1])) ee--;
    if (ss >= ee) return { start: s, end: e };
    return { start: ss, end: ee };
}

window.tokenizeTextForHighlight = function (text) {
    if (!text) return [];
    const tokens = [];
    const re = /\S+/g;
    let match;
    while ((match = re.exec(text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        const colonSplit = match[0].match(/^([A-Za-z][A-Za-z0-9._-]*):([$€£¥+\-\d(].*)$/);
        if (colonSplit) {
            const p1End = start + colonSplit[1].length;
            const p2Start = p1End + 1;
            const t1 = trimTokenOffsets(text, start, p1End);
            const t2 = trimTokenOffsets(text, p2Start, end);
            tokens.push({ start: t1.start, end: t1.end, text: text.slice(t1.start, t1.end) });
            tokens.push({ start: t2.start, end: t2.end, text: text.slice(t2.start, t2.end) });
        } else {
            const t = trimTokenOffsets(text, start, end);
            tokens.push({ start: t.start, end: t.end, text: text.slice(t.start, t.end) });
        }
    }
    return tokens;
};

function collectTextNodes(el) {
    const out = [];
    const walk = (node) => {
        if (!node) return;
        if (node.nodeType === Node.TEXT_NODE) {
            if (node.nodeValue && node.nodeValue.length) out.push(node);
            return;
        }
        for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
    };
    walk(el);
    return out;
}

function clusterItemsByVisualLine(items) {
    if (!items.length) return [];
    const sorted = items.slice().sort((a, b) => {
        const aCy = a.y + a.h / 2;
        const bCy = b.y + b.h / 2;
        const thresh = Math.max(6, Math.min(a.h, b.h) * 0.6);
        if (Math.abs(aCy - bCy) < thresh) return a.x - b.x;
        return aCy - bCy;
    });
    const lines = [];
    let current = [];
    let lineCy = null;
    let lineH = 0;
    sorted.forEach((item) => {
        const cy = item.y + item.h / 2;
        const thresh = Math.max(6, Math.min(lineH || item.h, item.h) * 0.6);
        if (lineCy !== null && Math.abs(cy - lineCy) >= thresh) {
            if (current.length) lines.push(current);
            current = [];
            lineCy = cy;
            lineH = item.h;
        } else if (lineCy === null) {
            lineCy = cy;
            lineH = item.h;
        }
        current.push(item);
    });
    if (current.length) lines.push(current);
    return lines;
}

function extractWordBoxesFromSpans(spans, container) {
    if (!spans || !spans.length || !container) return [];
    const containerRect = container.getBoundingClientRect();
    const z = window.currentZoom || 1;
    const rawTokens = [];
    const range = document.createRange();

    spans.forEach((span) => {
        const textNodes = collectTextNodes(span);
        textNodes.forEach((node) => {
            const toks = window.tokenizeTextForHighlight(node.nodeValue);
            toks.forEach((tok) => {
                try {
                    range.setStart(node, tok.start);
                    range.setEnd(node, tok.end);
                    const rects = range.getClientRects();
                    for (let i = 0; i < rects.length; i++) {
                        const r = rects[i];
                        if (!r || r.width <= 0.5 || r.height <= 0.5) continue;
                        rawTokens.push({
                            x: (r.left - containerRect.left) / z,
                            y: (r.top - containerRect.top) / z,
                            w: r.width / z,
                            h: r.height / z,
                            left: r.left,
                            top: r.top,
                            right: r.right,
                            bottom: r.bottom,
                            text: tok.text
                        });
                    }
                } catch (_) { /* ignore */ }
            });
        });
    });

    // Merge abutting tokens on the same visual line (e.g. PDF.js kerning splits like "$" + "123,000.23")
    const merged = [];
    clusterItemsByVisualLine(rawTokens).forEach((line) => {
        line.sort((a, b) => a.x - b.x);
        line.forEach((tok) => {
            const prev = merged.length ? merged[merged.length - 1] : null;
            if (prev && Math.abs((prev.y + prev.h / 2) - (tok.y + tok.h / 2)) < Math.max(6, Math.min(prev.h, tok.h) * 0.6)) {
                const gap = tok.x - (prev.x + prev.w);
                if (gap >= -2 && gap <= 1.2) {
                    const nx = Math.min(prev.x, tok.x);
                    const ny = Math.min(prev.y, tok.y);
                    const nRight = Math.max(prev.x + prev.w, tok.x + tok.w);
                    const nBottom = Math.max(prev.y + prev.h, tok.y + tok.h);
                    prev.x = nx;
                    prev.y = ny;
                    prev.w = nRight - nx;
                    prev.h = nBottom - ny;
                    prev.left = Math.min(prev.left, tok.left);
                    prev.top = Math.min(prev.top, tok.top);
                    prev.right = Math.max(prev.right, tok.right);
                    prev.bottom = Math.max(prev.bottom, tok.bottom);
                    prev.text = prev.text + tok.text;
                    return;
                }
            }
            merged.push(Object.assign({}, tok));
        });
    });
    return merged;
}

/**
 * Smart single-click highlight: highlights only the clicked word or value
 * (including values split across adjacent PDF.js kerning spans).
 */
window.highlightWordAtPoint = function (clientX, clientY, container) {
    if (!container || typeof window.createHighlightBox !== "function") return [];
    const spans = Array.from(container.querySelectorAll(".textLayer span"));
    const lineSpans = spans.filter((sp) => {
        const r = sp.getBoundingClientRect();
        return r && r.width > 0 && r.height > 0 && clientY >= r.top - 4 && clientY <= r.bottom + 4;
    });
    if (!lineSpans.length) return [];

    const tokens = extractWordBoxesFromSpans(lineSpans, container);
    if (!tokens.length) return [];

    let best = null;
    let bestDist = Infinity;
    tokens.forEach((t) => {
        if (clientX >= t.left - 2 && clientX <= t.right + 2 && clientY >= t.top - 2 && clientY <= t.bottom + 2) {
            const cx = (t.left + t.right) / 2;
            const cy = (t.top + t.bottom) / 2;
            const d = Math.hypot(clientX - cx, clientY - cy);
            if (d < bestDist) {
                bestDist = d;
                best = t;
            }
        }
    });

    if (!best) {
        tokens.forEach((t) => {
            const dx = clientX < t.left ? t.left - clientX : (clientX > t.right ? clientX - t.right : 0);
            const dy = clientY < t.top ? t.top - clientY : (clientY > t.bottom ? clientY - t.bottom : 0);
            const d = Math.hypot(dx, dy);
            if (d <= 3 && d < bestDist) {
                bestDist = d;
                best = t;
            }
        });
    }
    if (!best) return [];

    if (typeof window.clearActiveOverlay === "function") window.clearActiveOverlay(true);
    const el = window.createHighlightBox(container, best.x - 1.5, best.y - 1, best.w + 3, best.h + 2);
    if (window.GaProcessor) {
        window.GaProcessor.commit(window.GaProcessor.build.createNode(el, "Highlight"));
    }
    return [el];
};

/**
 * Highlight selected PDF text spans (or a freehand box) with semi-transparent marker rects.
 */
window.processSpansForHighlight = function (selectedSpans, container, fallbackBox, marqueeRect) {
    const boxes = [];
    if (selectedSpans && selectedSpans.length) {
        if (marqueeRect) {
            const tokens = extractWordBoxesFromSpans(selectedSpans, container);
            const hitTokens = tokens.filter((t) => {
                const ix = Math.min(marqueeRect.right, t.right) - Math.max(marqueeRect.left, t.left);
                const iy = Math.min(marqueeRect.bottom, t.bottom) - Math.max(marqueeRect.top, t.top);
                const minIy = Math.max(1.5, Math.min(t.bottom - t.top, marqueeRect.height) * 0.3);
                return ix > 1 && iy >= minIy;
            });
            if (hitTokens.length) {
                clusterItemsByVisualLine(hitTokens).forEach((line) => {
                    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                    line.forEach((t) => {
                        minX = Math.min(minX, t.x);
                        minY = Math.min(minY, t.y);
                        maxX = Math.max(maxX, t.x + t.w);
                        maxY = Math.max(maxY, t.y + t.h);
                    });
                    if (maxX > minX && maxY > minY) {
                        boxes.push({
                            x: minX - 1.5,
                            y: minY - 1,
                            w: (maxX - minX) + 3,
                            h: (maxY - minY) + 2
                        });
                    }
                });
            } else if (fallbackBox && fallbackBox.w >= 4 && fallbackBox.h >= 4) {
                boxes.push(fallbackBox);
            }
        } else {
            clusterSpansByLine(selectedSpans).forEach((line) => {
                const b = boundsFromClientRects(line, container);
                if (b.w >= 1 && b.h >= 1) boxes.push(b);
            });
        }
    } else if (fallbackBox && fallbackBox.w >= 4 && fallbackBox.h >= 4) {
        boxes.push(fallbackBox);
    }
    if (!boxes.length || typeof window.createHighlightBox !== "function") return [];

    if (typeof window.clearActiveOverlay === "function") window.clearActiveOverlay(true);
    const created = boxes.map((b) => window.createHighlightBox(container, b.x, b.y, b.w, b.h));
    if (window.GaProcessor) {
        const steps = created.map((el) => window.GaProcessor.build.createNode(el, "Highlight"));
        window.GaProcessor.commit(
            steps.length === 1 ? steps[0] : window.GaProcessor.build.compound(steps, "Highlight")
        );
    }
    return created;
};

window.openEditModal = function(container, textHTML, bounds, styles) {
    window.pendingEditTarget = { container, text: textHTML, ...bounds };
    
    const modalText = document.getElementById("editModalText");
    modalText.innerHTML = textHTML;
    modalText.style.fontFamily = styles.font;
    modalText.style.fontSize = styles.size + "px";
    modalText.style.color = styles.color;
    modalText.style.fontWeight = styles.weight;
    modalText.style.lineHeight = styles.lineHeight;

    window.modalToolbar.sync(styles.font, styles.size, styles.color, styles.weight, styles.lineHeight);

    APP.DOM.editModal.style.cssText = "display: flex; left: ''; top: ''; width: ''; transform: '';";
};

document.getElementById("closeEditModalBtn").addEventListener("click", () => { APP.DOM.editModal.style.display = "none"; window.pendingEditTarget = null; });

document.getElementById("applyEditModalBtn").addEventListener("click", () => {
    if (!window.pendingEditTarget) return;
    if (window.disableXRayMode) window.disableXRayMode();

    const target = window.pendingEditTarget; 
    const editBox = document.getElementById("editModalText");
    const textHTML = editBox.innerHTML; 
    
    const bgColor = document.getElementById("editModalBgColor").value;
    const borderColor = document.getElementById("editModalBorderColor").value;
    const noBorder = document.getElementById("editModalNoBorder").checked;

    const overlay = document.createElement("div"); 
    overlay.className = "textOverlay overlay-active";
    overlay.dataset.stampEdit = "1";
    overlay.style.left = (target.x + 2) + "px"; 
    overlay.style.top = target.y + "px"; 
    
    const isJustified = editBox.style.textAlign === "justify";
    const fontSize = parseFloat(editBox.style.fontSize) || 10;
    const extraRightPadding = isJustified ? (fontSize * 1.5) : 0; 

    overlay.style.width = "max-content"; 
    overlay.style.minWidth = (target.width + 6 + extraRightPadding) + "px";
    overlay.style.minHeight = Math.max(12, Math.round((target.height || 16) + 2)) + "px";
    overlay.style.height = "auto"; 
    
    if (isJustified) overlay.style.paddingRight = extraRightPadding + "px";
    
    overlay.style.backgroundColor = bgColor; 
    overlay.style.border = noBorder ? "none" : `2px solid ${borderColor}`;
    
    // ✨ THE FLEX FIX (Removed display: flex and align-items: center)
    overlay.style.display = "block"; 
    overlay.style.boxSizing = "border-box";
    overlay.style.color = editBox.style.color || "#000000"; 
    overlay.style.fontFamily = editBox.style.fontFamily || "Roboto";
    overlay.style.fontSize = editBox.style.fontSize; 
    overlay.style.fontWeight = editBox.style.fontWeight || "400"; 
    overlay.style.lineHeight = editBox.style.lineHeight || "1.2";

    const textContent = document.createElement("div"); 
    textContent.className = "textContent"; 
    textContent.contentEditable = "true"; 
    textContent.innerHTML = window.sanitizeHTML(textHTML); 
    textContent.style.width = "100%"; 
    textContent.style.outline = "none";
	textContent.style.whiteSpace = "nowrap"; 
    textContent.style.overflowWrap = "normal";
    textContent.style.fontWeight = editBox.style.fontWeight || "400"; 
    textContent.style.lineHeight = editBox.style.lineHeight || "1.2";
    textContent.style.textAlign = editBox.style.textAlign || "left";
    if (editBox.style.textAlign === "justify") textContent.style.textAlignLast = "justify";

    const controls = document.createElement("div"); 
    controls.className = "textControls"; 
    controls.addEventListener("mousedown", e => e.stopPropagation());
    
    const toolbarObj = window.createRichTextToolbar(textContent, overlay); 
    controls.appendChild(toolbarObj.element);
    toolbarObj.sync(editBox.style.fontFamily || "Roboto", parseFloat(editBox.style.fontSize) || 10, editBox.style.color || "#000000", editBox.style.fontWeight || "400", editBox.style.lineHeight || "1.2");

    const dragHandle = document.createElement("div"); 
    dragHandle.className = "textDragHandle"; 
    dragHandle.innerHTML = "⠿"; 
    dragHandle.addEventListener("mousedown", () => textContent.blur());
    const rotateHandle = document.createElement("div"); rotateHandle.className = "rotateHandle"; rotateHandle.innerHTML = "&#8635;"; rotateHandle.style.cursor = "grab";
	
    const resizeHandle = document.createElement("div"); 
    resizeHandle.className = "resizeHandle"; 
    const deleteHandle = window.createDeleteHandle(overlay);

    overlay.append(controls, dragHandle, rotateHandle, deleteHandle, textContent, resizeHandle); 
    target.container.appendChild(overlay);
    
    window.setActiveOverlay(overlay); 
    window.makeDraggable(overlay, resizeHandle, dragHandle);
    if (window.GaProcessor) {
        window.GaProcessor.commit(window.GaProcessor.build.createNode(overlay, "Stamp Edit"));
    }

    APP.DOM.editModal.style.display = "none"; 
    window.pendingEditTarget = null;
});

// --- Text History Tracker ---
let activeTextBeforeState = null;
let activeTextOverlay = null;

window.addEventListener("focusin", e => {
    if (e.target.classList.contains("textContent")) {
        activeTextOverlay = e.target.closest('.textOverlay');       
        if (activeTextOverlay) {
            activeTextBeforeState = {
                html: e.target.innerHTML,
                overlayCss: activeTextOverlay.style.cssText,
                textCss: e.target.style.cssText
            };
            
            // 2. Trigger the Smart Toolbar Flipper
            setTimeout(() => window.adjustToolbarPosition(activeTextOverlay), 10);
        }
    }
});

window.addEventListener("focusout", e => {
    // 10ms timeout allows toolbar button clicks to process without breaking focus
    setTimeout(() => {
        // Ignore if focus just moved to the toolbar inside the same overlay
        if (activeTextOverlay && activeTextOverlay.contains(document.activeElement)) return;
        
        if (activeTextOverlay && activeTextBeforeState) {
            const textNode = activeTextOverlay.querySelector('.textContent');
            if (!textNode) return;

            const afterState = {
                html: textNode.innerHTML,
                overlayCss: activeTextOverlay.style.cssText,
                textCss: textNode.style.cssText
            };
            
            // Only push to history if something actually changed!
            if (activeTextBeforeState.html !== afterState.html || 
                activeTextBeforeState.overlayCss !== afterState.overlayCss ||
                activeTextBeforeState.textCss !== afterState.textCss) {
                
                const before = activeTextBeforeState; 
                const target = activeTextOverlay;
                const tNode = textNode;
                
                if (window.GaProcessor) {
                    window.GaProcessor.commit(window.GaProcessor.build.textState(
                        target,
                        before,
                        afterState,
                        activeTextBeforeState.html === "" ? "Initialize Text" : "Text Edit"
                    ));
                }
            }
            activeTextOverlay = null;
            activeTextBeforeState = null;
        }
    }, 10);
});