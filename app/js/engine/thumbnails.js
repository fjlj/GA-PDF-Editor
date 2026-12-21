// ==========================================
// thumbnails.js: MINIMAP & SIDEBAR SYNC
// ==========================================

const previewPopover = document.createElement("div");
previewPopover.className = "thumb-preview-popover";
document.body.appendChild(previewPopover);
let lastCheckedThumbIndex = -1;

window.updateSelectedPagesUI = function() {
    const viewer = (window.APP && APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
    const wrappers = viewer ? Array.from(viewer.querySelectorAll(".pageWrapper")) : [];
    const sel = (window.APP && APP.selectedPages) ? APP.selectedPages : null;
    const count = sel ? wrappers.filter((w) => sel.has(w)).length : 0;

    const countEl = document.getElementById("selectedPagesCount");
    if (countEl) countEl.textContent = `${count} selected`;

    const saveSelBtn = document.getElementById("saveSelectedPagesBtn");
    if (saveSelBtn) {
        saveSelBtn.disabled = count === 0;
        saveSelBtn.textContent = count > 0 ? `📄 Save Selected (${count})` : "📄 Save Selected";
    }
    const saveAllBtn = document.getElementById("saveAllIndividualBtn");
    if (saveAllBtn) saveAllBtn.disabled = wrappers.length === 0;
    const delSelBtn = document.getElementById("deleteSelectedPagesBtn");
    if (delSelBtn) delSelBtn.disabled = count === 0;

    const thumbList = document.getElementById("pageThumbList");
    if (thumbList) {
        thumbList.querySelectorAll(".thumb-item").forEach((item, idx) => {
            const w = wrappers[idx];
            const isChecked = !!(sel && w && sel.has(w));
            item.classList.toggle("is-selected", isChecked);
            const cb = item.querySelector(".thumb-select-check");
            if (cb) cb.checked = isChecked;
        });
    }
};

// --- THUMBNAIL LAZY-LOADING ENGINE ---
// This observer watches for thumbnails entering the viewport (plus a 100% buffer above/below)
const thumbObserver = new IntersectionObserver((entries, observer) => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            const thumbCanvas = entry.target;
            
            // Find the physical page wrapper based on the index we attached
            const index = thumbCanvas.dataset.index;
            const wrapper = APP.DOM.viewer.querySelectorAll(".pageWrapper")[index];
            
            if (wrapper) {
                const origCanvas = wrapper.querySelector(".pageCanvas");
                if (origCanvas) {
                    // Draw the image
                    const ctx = thumbCanvas.getContext("2d", { alpha: false });
                    ctx.drawImage(origCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
                    
                    // Stop observing this thumbnail since it's already drawn
                    observer.unobserve(thumbCanvas);
                }
            }
        }
    });
}, {
    root: document.getElementById("pagesTab"), // The scrolling sidebar container
    rootMargin: "100% 0px 100% 0px"            // The "2x Buffer Zone"
});

window.syncPageThumbnails = function() {
    const thumbList = document.getElementById("pageThumbList");
    // ✨ 1. Clear previous observer tracking to prevent memory leaks
    thumbObserver.disconnect(); 
    thumbList.innerHTML = "";
    const wrappers = Array.from(APP.DOM.viewer.querySelectorAll(".pageWrapper"));
    
    wrappers.forEach((wrapper, index) => {
        const thumbItem = document.createElement("div");
        thumbItem.className = "thumb-item";
        thumbItem.draggable = true;
        thumbItem.dataset.index = index;
        
        const origCanvas = wrapper.querySelector(".pageCanvas");
        if (origCanvas) {
            // ✨ 2. Create the blank placeholder canvas
            const thumbCanvas = document.createElement("canvas");
            thumbCanvas.width = 100;
            thumbCanvas.height = (origCanvas.height / origCanvas.width) * 100;
            thumbCanvas.dataset.index = index; 
            
            // Add a subtle background color so the user knows it's a page before it loads
            thumbCanvas.style.backgroundColor = "#e0e0e0"; 
            
            thumbItem.appendChild(thumbCanvas);
            
            // ✨ 3. Queue it up for lazy-loading
            thumbObserver.observe(thumbCanvas);
        }
        
        const hasCustomName = wrapper.dataset.customPageName === "1" && !!(wrapper.dataset.pageName && wrapper.dataset.pageName.trim());

        const metaRow = document.createElement("div");
        metaRow.className = "thumb-meta-row";

        const selectCheck = document.createElement("input");
        selectCheck.type = "checkbox";
        selectCheck.className = "thumb-select-check";
        selectCheck.title = "Select page for individual PDF export (Shift+Click for range)";
        const isSelected = !!(window.APP && APP.selectedPages && APP.selectedPages.has(wrapper));
        selectCheck.checked = isSelected;
        thumbItem.classList.toggle("is-selected", isSelected);

        selectCheck.addEventListener("mousedown", (e) => e.stopPropagation());
        selectCheck.addEventListener("click", (e) => {
            e.stopPropagation();
            if (!window.APP) return;
            if (!APP.selectedPages) APP.selectedPages = new WeakSet();
            const want = selectCheck.checked;
            if (e.shiftKey && lastCheckedThumbIndex >= 0 && lastCheckedThumbIndex < wrappers.length) {
                const start = Math.min(lastCheckedThumbIndex, index);
                const end = Math.max(lastCheckedThumbIndex, index);
                for (let k = start; k <= end; k++) {
                    if (want) APP.selectedPages.add(wrappers[k]);
                    else APP.selectedPages.delete(wrappers[k]);
                }
            } else {
                if (want) APP.selectedPages.add(wrapper);
                else APP.selectedPages.delete(wrapper);
            }
            lastCheckedThumbIndex = index;
            window.updateSelectedPagesUI();
        });

        const pageNumBadge = document.createElement("div");
        pageNumBadge.className = "thumb-page-num";
        pageNumBadge.textContent = `Page ${index + 1}`;
        pageNumBadge.title = "Double-click to set a custom page label";
        metaRow.append(selectCheck, pageNumBadge);
        thumbItem.appendChild(metaRow);

        let label = null;
        const startLabelEdit = () => {
            if (!label) {
                label = attachLabelElement("");
                thumbItem.insertBefore(label, thumbItem.children[2] || null);
            }
            thumbItem.draggable = false;
            label.innerText = wrapper.dataset.hoverTitle || wrapper.dataset.pageName || "";
            label.contentEditable = "true";
            label.focus();

            const range = document.createRange();
            range.selectNodeContents(label);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        };

        const attachLabelElement = (initialText) => {
            const el = document.createElement("div");
            el.className = "thumb-label";
            el.innerText = initialText;
            el.title = wrapper.dataset.hoverTitle || initialText;

            el.addEventListener("dblclick", (e) => {
                e.stopPropagation();
                startLabelEdit();
            });

            el.addEventListener("blur", () => {
                el.contentEditable = "false";
                thumbItem.draggable = true;

                const fullNewName = el.innerText.trim();
                const oldName = wrapper.dataset.pageName || "";
                const oldHover = wrapper.dataset.hoverTitle || "";
                const oldCustom = wrapper.dataset.customPageName || "";

                if (!fullNewName) {
                    delete wrapper.dataset.pageName;
                    delete wrapper.dataset.hoverTitle;
                    delete wrapper.dataset.customPageName;
                    el.remove();
                    label = null;
                    if (oldCustom === "1" && window.GaProcessor) {
                        window.GaProcessor.commit(window.GaProcessor.build.dataset(
                            wrapper,
                            { pageName: oldName, hoverTitle: oldHover, customPageName: oldCustom },
                            { pageName: "", hoverTitle: "", customPageName: "" },
                            "Clear Page Label",
                            "patch"
                        ));
                    }
                    return;
                }

                if (fullNewName !== oldHover || oldCustom !== "1") {
                    const words = fullNewName.split(' ');
                    const truncatedName = words.slice(0, 3).join(' ') + (words.length > 3 ? "..." : "");

                    wrapper.dataset.pageName = truncatedName;
                    wrapper.dataset.hoverTitle = fullNewName;
                    wrapper.dataset.customPageName = "1";

                    el.innerText = truncatedName;
                    el.title = fullNewName;

                    if (window.GaProcessor) {
                        window.GaProcessor.commit(window.GaProcessor.build.dataset(
                            wrapper,
                            { pageName: oldName, hoverTitle: oldHover, customPageName: oldCustom },
                            { pageName: truncatedName, hoverTitle: fullNewName, customPageName: "1" },
                            "Rename Page",
                            "patch"
                        ));
                    }
                } else {
                    el.innerText = wrapper.dataset.pageName || "";
                }
            });

            el.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    el.blur();
                }
            });

            el.addEventListener("mousedown", (e) => {
                if (el.contentEditable === "true") e.stopPropagation();
            });

            return el;
        };

        pageNumBadge.addEventListener("dblclick", (e) => {
            e.stopPropagation();
            startLabelEdit();
        });

        if (hasCustomName) {
            label = attachLabelElement(wrapper.dataset.pageName);
            thumbItem.appendChild(label);
        }

        const rotGroup = document.createElement("div");
        rotGroup.className = "thumb-rotate-group";

        const rotCcwBtn = document.createElement("button");
        rotCcwBtn.type = "button";
        rotCcwBtn.className = "thumb-rotate-btn thumb-rotate-ccw";
        rotCcwBtn.textContent = "↺";
        rotCcwBtn.title = "Rotate Page Left 90°";
        rotCcwBtn.onclick = async (e) => {
            e.stopPropagation();
            if (typeof window.rotatePageWrapper === "function") {
                await window.rotatePageWrapper(wrapper, -90);
            }
        };

        const rotCwBtn = document.createElement("button");
        rotCwBtn.type = "button";
        rotCwBtn.className = "thumb-rotate-btn thumb-rotate-cw";
        rotCwBtn.textContent = "↻";
        rotCwBtn.title = "Rotate Page Right 90°";
        rotCwBtn.onclick = async (e) => {
            e.stopPropagation();
            if (typeof window.rotatePageWrapper === "function") {
                await window.rotatePageWrapper(wrapper, 90);
            }
        };

        const dupBtn = document.createElement("button");
        dupBtn.type = "button";
        dupBtn.className = "thumb-rotate-btn thumb-dup-btn";
        dupBtn.textContent = "⧉";
        dupBtn.title = "Duplicate Page";
        dupBtn.onclick = async (e) => {
            e.stopPropagation();
            if (typeof window.duplicatePageWrapper === "function") {
                await window.duplicatePageWrapper(wrapper);
            }
        };

        rotGroup.appendChild(rotCcwBtn);
        rotGroup.appendChild(rotCwBtn);
        rotGroup.appendChild(dupBtn);
        thumbItem.appendChild(rotGroup);

        const delBtn = document.createElement("button");
        delBtn.innerHTML = "&times;";
        delBtn.className = "thumb-delete";
        delBtn.title = "Delete Page";
        delBtn.onclick = async (e) => {
            if (window.GaProcessor) {
                const inst = window.GaProcessor.build.deleteNode(wrapper, `Delete Page ${index + 1}`);
                wrapper.remove();
                window.syncPageThumbnails();
                window.GaProcessor.commit(inst);
            } else {
                wrapper.remove();
                window.syncPageThumbnails();
            }
        };
        thumbItem.appendChild(delBtn);

        thumbItem.addEventListener("click", (e) => {
            if (e.target.closest(".thumb-delete, .thumb-rotate-btn, .thumb-label, .thumb-select-check, .thumb-meta-row input")) return;
            const targetPage = APP.DOM.viewer.querySelectorAll(".pageWrapper")[index];
            if (targetPage) {
                APP.DOM.viewer.scrollTo({ top: targetPage.offsetTop - 20, behavior: "smooth" });
            }
        });

        let hoverTimer;
        thumbItem.addEventListener("mouseenter", (e) => {
            hoverTimer = setTimeout(() => {
                if (origCanvas) {
                    previewPopover.innerHTML = ""; 
                    const previewWidth = 350; 
                    const previewHeight = (origCanvas.height / origCanvas.width) * previewWidth;
                    
                    const previewCanvas = document.createElement("canvas");
                    previewCanvas.width = previewWidth;
                    previewCanvas.height = previewHeight;
                    const ctx = previewCanvas.getContext("2d");
                    ctx.drawImage(origCanvas, 0, 0, previewWidth, previewHeight);
                    
                    previewPopover.appendChild(previewCanvas);
                    previewPopover.style.display = "block";
                    
                    const rect = thumbItem.getBoundingClientRect();
                    let topPos = rect.top - 20;
                    const maxTop = window.innerHeight - previewHeight - 40; 
                    
                    if (topPos > maxTop) topPos = Math.max(10, maxTop); 
                    else topPos = Math.max(10, topPos);
                    
                    previewPopover.style.top = topPos + "px";
                    previewPopover.style.left = (rect.left - previewWidth - 30) + "px"; 
                    setTimeout(() => previewPopover.style.opacity = "1", 10);
                }
            }, 500); 
        });

        const hidePreview = () => {
            clearTimeout(hoverTimer);
            previewPopover.style.opacity = "0";
            setTimeout(() => {
                if (previewPopover.style.opacity === "0") previewPopover.style.display = "none";
            }, 200);
        };

        thumbItem.addEventListener("mouseleave", hidePreview);
        thumbItem.addEventListener("mousedown", hidePreview); 
        
        // --- Existing Drag & Drop Logic ---
        thumbItem.addEventListener("dragstart", e => {
			e.stopPropagation();
            e.dataTransfer.setData("text/plain", index);
            e.dataTransfer.effectAllowed = "move";
            setTimeout(() => thumbItem.style.opacity = "0.5", 0);
            hidePreview(); 
        });
        thumbItem.addEventListener("dragend", () => {
            thumbItem.style.opacity = "1";
            document.querySelectorAll(".thumb-item").forEach(t => t.classList.remove("drag-over"));
        });
        thumbItem.addEventListener("dragover", e => { e.preventDefault(); thumbItem.classList.add("drag-over"); });
        thumbItem.addEventListener("dragleave", () => { thumbItem.classList.remove("drag-over"); });
        thumbItem.addEventListener("drop", e => {
            e.preventDefault();
			e.stopPropagation();
            const fromIndex = parseInt(e.dataTransfer.getData("text/plain"));
            const toIndex = index;
            if (fromIndex === toIndex || isNaN(fromIndex)) return;
            const allWrappers = Array.from(APP.DOM.viewer.querySelectorAll(".pageWrapper"));
            const movedWrapper = allWrappers[fromIndex];
            const refWrapper = allWrappers[toIndex];
            const originalNextSibling = movedWrapper.nextElementSibling;
            
            if (fromIndex < toIndex) refWrapper.after(movedWrapper);
            else refWrapper.before(movedWrapper);
            
            window.syncPageThumbnails();
            if (window.GaProcessor) {
                const parent = APP.DOM.viewer;
                window.GaProcessor.ensureId(parent, "viewer");
                window.GaProcessor.ensureId(movedWrapper, "page");
                const beforeNext = originalNextSibling
                    ? window.GaProcessor.ensureId(originalNextSibling, "page")
                    : null;
                const afterNext = movedWrapper.nextElementSibling
                    ? window.GaProcessor.ensureId(movedWrapper.nextElementSibling, "page")
                    : null;
                // REORDER after the fact — capture before as original next, after as current next
                // We already moved DOM; record applied reorder with swapped semantics for undo.
                const beforeNextId = beforeNext;
                let afterNextId = null;
                if (fromIndex < toIndex) {
                    afterNextId = refWrapper.nextElementSibling && refWrapper.nextElementSibling !== movedWrapper
                        ? window.GaProcessor.ensureId(refWrapper.nextElementSibling, "page")
                        : null;
                    // moved after refWrapper → next sibling of moved is refWrapper.next
                    afterNextId = movedWrapper.nextElementSibling
                        ? window.GaProcessor.ensureId(movedWrapper.nextElementSibling, "page")
                        : null;
                } else {
                    afterNextId = movedWrapper.nextElementSibling
                        ? window.GaProcessor.ensureId(movedWrapper.nextElementSibling, "page")
                        : null;
                }
                window.GaProcessor.commit({
                    opcode: "REORDER_CHILD",
                    targetId: movedWrapper.id,
                    payload: {
                        parentId: parent.id,
                        beforeNextSiblingId: beforeNextId,
                        afterNextSiblingId: afterNextId
                    },
                    name: `Move Page ${fromIndex + 1} to ${toIndex + 1}`,
                    applied: true
                });
            }
        });
        
        thumbList.appendChild(thumbItem);
    });
    if (typeof window.updateSelectedPagesUI === "function") {
        window.updateSelectedPagesUI();
    }
};

// Wiring Up Insertion Button
const insertPdfInput = document.getElementById("insertPdfInput");
document.getElementById("insertPdfBtn").addEventListener("click", () => insertPdfInput.click());

const addBlankPageBtn = document.getElementById("addBlankPageBtn");
if (addBlankPageBtn) {
    addBlankPageBtn.addEventListener("click", () => {
        if (typeof window.addBlankPage === "function") window.addBlankPage();
    });
}

const rotateAllCcwBtn = document.getElementById("rotateAllCcwBtn");
if (rotateAllCcwBtn) {
    rotateAllCcwBtn.addEventListener("click", () => {
        if (typeof window.rotateAllPages === "function") window.rotateAllPages(-90);
    });
}
const rotateAllCwBtn = document.getElementById("rotateAllCwBtn");
if (rotateAllCwBtn) {
    rotateAllCwBtn.addEventListener("click", () => {
        if (typeof window.rotateAllPages === "function") window.rotateAllPages(90);
    });
}

const selectAllPagesBtn = document.getElementById("selectAllPagesBtn");
if (selectAllPagesBtn) {
    selectAllPagesBtn.addEventListener("click", () => {
        if (!window.APP) return;
        if (!APP.selectedPages) APP.selectedPages = new WeakSet();
        const viewer = APP.DOM && APP.DOM.viewer;
        if (!viewer) return;
        viewer.querySelectorAll(".pageWrapper").forEach((w) => APP.selectedPages.add(w));
        window.updateSelectedPagesUI();
    });
}

const clearSelectedPagesBtn = document.getElementById("clearSelectedPagesBtn");
if (clearSelectedPagesBtn) {
    clearSelectedPagesBtn.addEventListener("click", () => {
        if (!window.APP) return;
        APP.selectedPages = new WeakSet();
        lastCheckedThumbIndex = -1;
        window.updateSelectedPagesUI();
    });
}

window.duplicatePageWrapper = async function(wrapper) {
    if (!wrapper) return;
    const viewer = (APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
    if (!viewer) return;

    const PDFLibNS = window.PDFLib || (typeof PDFLib !== "undefined" ? PDFLib : null);
    if (!PDFLibNS || !PDFLibNS.PDFDocument) return;

    try {
        const fp = wrapper.dataset.pdfFingerprint;
        const origNum = parseInt(wrapper.dataset.originalPageNum, 10);
        const rawBytes = fp && window.sourcePdfBuffers && window.sourcePdfBuffers[fp];
        const outDoc = await PDFLibNS.PDFDocument.create();

        if (rawBytes && Number.isFinite(origNum) && origNum >= 1) {
            const srcDoc = typeof window.loadSourcePdfDocForExport === "function"
                ? await window.loadSourcePdfDocForExport(rawBytes, fp)
                : await PDFLibNS.PDFDocument.load(rawBytes, { ignoreEncryption: true });
            const [copied] = await outDoc.copyPages(srcDoc, [origNum - 1]);
            const rot = parseInt(wrapper.dataset.pageRotate, 10);
            if (Number.isFinite(rot) && typeof copied.setRotation === "function" && PDFLibNS.degrees) {
                copied.setRotation(PDFLibNS.degrees(((rot % 360) + 360) % 360));
            }
            outDoc.addPage(copied);
        } else {
            const bw = parseFloat(wrapper.dataset.baseWidth) || 612;
            const bh = parseFloat(wrapper.dataset.baseHeight) || 792;
            outDoc.addPage([bw, bh]);
        }

        outDoc.setSubject("ga-dup-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
        const bytes = await outDoc.save();
        const added = await window.renderPDF(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), true, { viewer });
        const newWrapper = added && added[0];
        if (!newWrapper) return;

        if (wrapper.nextElementSibling) {
            viewer.insertBefore(newWrapper, wrapper.nextElementSibling);
        } else {
            viewer.appendChild(newWrapper);
        }

        const srcContainer = wrapper.querySelector(".pageContainer");
        const dstContainer = newWrapper.querySelector(".pageContainer");
        if (srcContainer && dstContainer && typeof window.cloneOverlayElement === "function") {
            srcContainer.querySelectorAll(".overlayImg, .textOverlay, .shapeOverlay, .formFieldOverlay").forEach((ov) => {
                const clone = window.cloneOverlayElement(ov);
                if (clone) dstContainer.appendChild(clone);
            });
        }

        if (wrapper.dataset.customPageName === "1" && wrapper.dataset.pageName) {
            newWrapper.dataset.pageName = wrapper.dataset.pageName + " (Copy)";
            newWrapper.dataset.hoverTitle = (wrapper.dataset.hoverTitle || wrapper.dataset.pageName) + " (Copy)";
            newWrapper.dataset.customPageName = "1";
        }

        window.syncPageThumbnails();
        if (window.GaProcessor) {
            window.GaProcessor.commit(window.GaProcessor.build.createNode(newWrapper, "Duplicate Page"));
        }
    } catch (err) {
        console.error("duplicatePageWrapper failed:", err);
        if (typeof window.customAlert === "function") {
            window.customAlert("Could not duplicate page.");
        }
    }
};

const deleteSelectedPagesBtn = document.getElementById("deleteSelectedPagesBtn");
if (deleteSelectedPagesBtn) {
    deleteSelectedPagesBtn.addEventListener("click", async () => {
        const viewer = (APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
        if (!viewer || !window.APP || !APP.selectedPages) return;
        const targets = Array.from(viewer.querySelectorAll(".pageWrapper")).filter((w) => APP.selectedPages.has(w));
        if (!targets.length) return;

        if (targets.length > 1 && typeof window.customConfirm === "function") {
            const ok = await window.customConfirm(
                `Delete ${targets.length} selected pages? (You can Undo with Ctrl+Z.)`,
                "🗑️ Delete Selected Pages"
            );
            if (!ok) return;
        }

        if (window.GaProcessor) {
            const steps = targets.map((w) => window.GaProcessor.build.deleteNode(w, "Delete Page"));
            targets.forEach((w) => {
                APP.selectedPages.delete(w);
                w.remove();
            });
            window.syncPageThumbnails();
            window.GaProcessor.commit(
                steps.length === 1 ? steps[0] : window.GaProcessor.build.compound(steps, `Delete ${targets.length} Pages`)
            );
        } else {
            targets.forEach((w) => {
                APP.selectedPages.delete(w);
                w.remove();
            });
            window.syncPageThumbnails();
        }
    });
}

const saveSelectedPagesBtn = document.getElementById("saveSelectedPagesBtn");
if (saveSelectedPagesBtn) {
    saveSelectedPagesBtn.addEventListener("click", () => {
        if (typeof window.openSplitPagesModal === "function") {
            window.openSplitPagesModal({ mode: "selected" });
        }
    });
}

const saveAllIndividualBtn = document.getElementById("saveAllIndividualBtn");
if (saveAllIndividualBtn) {
    saveAllIndividualBtn.addEventListener("click", () => {
        if (typeof window.openSplitPagesModal === "function") {
            window.openSplitPagesModal({ mode: "all" });
        }
    });
}

insertPdfInput.addEventListener("change", e => {
    // By passing 'true', it bypasses the "Open/Append" modal and goes straight to the Location modal!
    window.processPdfFiles(e.target.files, true);
    insertPdfInput.value = ""; 
}); 

// ==========================================
// SIDEBAR OVERDRIVE SCROLL ENGINE
// ==========================================

const pagesTab = document.getElementById("pagesTab");

pagesTab.addEventListener("dragover", e => {
    const rect = pagesTab.getBoundingClientRect();
    const mouseY = e.clientY - rect.top;
    
    const SCROLL_ACTIVATION_ZONE = 60; // Pixels from top/bottom to trigger scroll
    const SCROLL_SPEED = 15;           // Pixels to jump per frame

    if (mouseY < SCROLL_ACTIVATION_ZONE) {
        // Scrolling UP
        pagesTab.scrollTop -= SCROLL_SPEED;
    } else if (mouseY > rect.height - SCROLL_ACTIVATION_ZONE) {
        // Scrolling DOWN
        pagesTab.scrollTop += SCROLL_SPEED;
    }
});