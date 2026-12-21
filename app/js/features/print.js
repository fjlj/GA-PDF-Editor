// ==========================================
// print.js: NATIVE PRINT PIPELINE
// ==========================================

(function () {
    let activeBlobUrls = [];
    let pendingCleanupTimer = null;
    let isPreparingPrint = false;

    function revokeBlobUrls(urls) {
        if (!Array.isArray(urls)) return;
        urls.forEach((url) => {
            try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ }
        });
    }

    function clearPendingCleanup() {
        if (pendingCleanupTimer) {
            clearTimeout(pendingCleanupTimer);
            pendingCleanupTimer = null;
        }
    }

    function resetActivePrintArea() {
        clearPendingCleanup();
        if (activeBlobUrls.length) {
            revokeBlobUrls(activeBlobUrls);
            activeBlobUrls = [];
        }
        if (APP && APP.DOM && APP.DOM.printArea) {
            APP.DOM.printArea.innerHTML = "";
        }
    }

    function scheduleCleanupAfterPrint(urls) {
        clearPendingCleanup();
        // Wait after afterprint in case the OS print spooler is still rasterizing
        pendingCleanupTimer = setTimeout(() => {
            pendingCleanupTimer = null;
            if (urls === activeBlobUrls) {
                revokeBlobUrls(activeBlobUrls);
                activeBlobUrls = [];
                if (APP && APP.DOM && APP.DOM.printArea) {
                    APP.DOM.printArea.innerHTML = "";
                }
            } else {
                revokeBlobUrls(urls);
            }
        }, 5000);
    }

    /**
     * Clone a signed form-signature shell for print (ink + caption only, no designer chrome).
     */
    window.cloneSignedFormSignatureForPrint = function(overlay, containerW, containerH, ptPerPx) {
        if (!overlay || typeof window.isFormSignatureFieldSigned !== "function") return null;
        if (!window.isFormSignatureFieldSigned(overlay)) return null;

        const scalePt = Number.isFinite(ptPerPx) && ptPerPx > 0 ? ptPerPx : 1;
        const fill = overlay.querySelector(".form-field-fill");
        const clone = document.createElement("div");
        clone.className = "print-form-signature";
        clone.style.position = "absolute";
        clone.style.boxSizing = "border-box";
        clone.style.overflow = "hidden";
        clone.style.background = "rgba(255,255,255,0.92)";
        clone.style.border = "1px solid rgba(15, 23, 42, 0.12)";
        clone.style.borderRadius = "2px";
        clone.style.display = "flex";
        clone.style.flexDirection = "column";
        clone.style.pointerEvents = "none";

        const leftPx = parseFloat(overlay.style.left) || 0;
        const topPx = parseFloat(overlay.style.top) || 0;
        const widthPx = parseFloat(overlay.style.width) || overlay.offsetWidth || 0;
        const heightPx = parseFloat(overlay.style.height) || overlay.offsetHeight || 0;
        clone.style.left = ((leftPx / containerW) * 100) + "%";
        clone.style.top = ((topPx / containerH) * 100) + "%";
        if (widthPx) clone.style.width = ((widthPx / containerW) * 100) + "%";
        if (heightPx) clone.style.height = ((heightPx / containerH) * 100) + "%";

        // Ink area
        const ink = document.createElement("div");
        ink.style.flex = "1 1 auto";
        ink.style.minHeight = "40%";
        ink.style.backgroundSize = "contain";
        ink.style.backgroundRepeat = "no-repeat";
        ink.style.backgroundPosition = "center";
        const btn = fill && fill.querySelector(".form-field-fill-sig");
        const imgUrl = overlay.dataset.sigImage
            || (btn && btn.style.backgroundImage
                ? String(btn.style.backgroundImage).replace(/^url\(["']?/, "").replace(/["']?\)$/, "")
                : "");
        if (imgUrl && imgUrl.indexOf("data:image") === 0) {
            ink.style.backgroundImage = "url(" + imgUrl + ")";
        } else {
            const name = (overlay.dataset.defaultValue || "").trim();
            ink.style.display = "flex";
            ink.style.alignItems = "center";
            ink.style.justifyContent = "center";
            ink.style.fontFamily = "Georgia, 'Times New Roman', serif";
            ink.style.fontStyle = "italic";
            ink.style.fontSize = (14 * scalePt) + "pt";
            ink.style.lineHeight = "1.1";
            ink.style.color = "#0b4f6c";
            ink.textContent = name && name.indexOf("data:image") !== 0 ? name : "Signed";
        }
        clone.appendChild(ink);

        // Caption (reuse live caption HTML if present)
        const cap = fill && fill.querySelector(".form-field-sig-attestation");
        if (cap) {
            const capClone = cap.cloneNode(true);
            capClone.style.pointerEvents = "none";
            capClone.style.cursor = "default";
            capClone.style.fontSize = (7 * scalePt) + "pt";
            capClone.style.lineHeight = "1.2";
            capClone.removeAttribute("title");
            clone.appendChild(capClone);
        } else {
            const foot = document.createElement("div");
            foot.className = "form-field-sig-attestation";
            foot.style.flex = "0 0 auto";
            foot.style.padding = (2 * scalePt) + "pt " + (4 * scalePt) + "pt";
            foot.style.fontSize = (7 * scalePt) + "pt";
            foot.style.lineHeight = "1.2";
            foot.style.borderTop = "1px solid rgba(15,23,42,0.12)";
            let att = null;
            try {
                if (overlay.dataset.sigAttestation) att = JSON.parse(overlay.dataset.sigAttestation);
            } catch (_) { att = null; }
            const nm = (att && att.signedName) || overlay.dataset.defaultValue || "Signed";
            const when = (att && att.signedAt && typeof window.formatSignatureCaptionTime === "function")
                ? window.formatSignatureCaptionTime(att.signedAt)
                : "";
            foot.innerHTML = "<span class=\"sig-att-primary\"><span class=\"sig-att-name\"></span> "
                + "<span class=\"sig-att-confirm\">✓</span>"
                + (when ? " <span class=\"sig-att-when\"></span>" : "")
                + "</span>";
            const nameEl = foot.querySelector(".sig-att-name");
            if (nameEl) nameEl.textContent = nm;
            const whenEl = foot.querySelector(".sig-att-when");
            if (whenEl) whenEl.textContent = when;
            clone.appendChild(foot);
        }

        return clone;
    };

    /**
     * Clone a filled designer form field (text, multiline, dropdown, checkbox, radio) for print.
     */
    function cloneDesignerFormFieldForPrint(overlay, containerW, containerH, ptPerPx) {
        if (!overlay) return null;
        const type = overlay.dataset.fieldType || "text";
        if (type === "signature") {
            return typeof window.cloneSignedFormSignatureForPrint === "function"
                ? window.cloneSignedFormSignatureForPrint(overlay, containerW, containerH, ptPerPx)
                : null;
        }

        const ctrl = overlay.querySelector(".form-field-fill-control");
        const leftPx = parseFloat(overlay.style.left) || 0;
        const topPx = parseFloat(overlay.style.top) || 0;
        const widthPx = parseFloat(overlay.style.width) || overlay.offsetWidth || 0;
        const heightPx = parseFloat(overlay.style.height) || overlay.offsetHeight || 0;
        if (!widthPx || !heightPx) return null;

        const out = document.createElement("div");
        out.className = "print-form-value";
        out.style.left = ((leftPx / containerW) * 100) + "%";
        out.style.top = ((topPx / containerH) * 100) + "%";
        out.style.width = ((widthPx / containerW) * 100) + "%";
        out.style.height = ((heightPx / containerH) * 100) + "%";

        const fontSizePx = Math.max(6, parseFloat(overlay.dataset.fontSize) || 12);

        if (type === "checkbox" || type === "radio") {
            const def = overlay.dataset.defaultValue || "";
            const checked = ctrl
                ? !!ctrl.checked
                : (def === "1" || def === "true" || def === "Yes");
            if (!checked) return null;
            out.style.display = "flex";
            out.style.alignItems = "center";
            out.style.justifyContent = "center";
            out.style.fontWeight = "bold";
            out.style.fontSize = (Math.min(widthPx, heightPx) * 0.78 * ptPerPx) + "pt";
            out.style.lineHeight = "1";
            out.textContent = type === "radio" ? "●" : "✓";
            return out;
        }

        let val = "";
        if (ctrl && typeof ctrl.value === "string") {
            val = ctrl.value;
        } else {
            val = overlay.dataset.defaultValue || "";
        }
        if (!val) return null;

        const multi = overlay.dataset.multiline === "1" || type === "multiline";
        out.style.fontSize = (fontSizePx * ptPerPx) + "pt";
        out.style.padding = (2 * ptPerPx) + "pt " + (4 * ptPerPx) + "pt";
        if (multi) {
            out.style.whiteSpace = "pre-wrap";
            out.style.wordBreak = "break-word";
        } else {
            out.style.display = "flex";
            out.style.alignItems = "center";
            out.style.whiteSpace = "nowrap";
        }
        out.textContent = val;
        return out;
    }

    /**
     * Clone filled native PDF.js AnnotationLayer form widgets (not hidden by a designer twin) for print.
     */
    function appendNativeFormValuesForPrint(container, pageWrapper, ptPerPx) {
        const layer = container.querySelector(".annotationLayer");
        if (!layer) return;

        const cRect = container.getBoundingClientRect();
        if (!cRect || cRect.width <= 0 || cRect.height <= 0) return;

        const sections = layer.querySelectorAll("section");
        sections.forEach((sec) => {
            if (sec.hidden || sec.dataset.hiddenByDesigner === "1" || sec.dataset.formRemoved === "1") return;
            const secStyle = window.getComputedStyle(sec);
            if (secStyle.display === "none" || secStyle.visibility === "hidden") return;

            const ctrl = sec.querySelector("input, textarea, select");
            if (!ctrl) return;
            const ctrlStyle = window.getComputedStyle(ctrl);
            if (ctrlStyle.display === "none" || ctrlStyle.visibility === "hidden") return;

            const r = ctrl.getBoundingClientRect();
            if (!r || r.width <= 0 || r.height <= 0) return;

            const tag = ctrl.tagName.toLowerCase();
            const inputType = (ctrl.type || "").toLowerCase();

            const out = document.createElement("div");
            out.className = "print-form-value";
            out.style.left = (((r.left - cRect.left) / cRect.width) * 100) + "%";
            out.style.top = (((r.top - cRect.top) / cRect.height) * 100) + "%";
            out.style.width = ((r.width / cRect.width) * 100) + "%";
            out.style.height = ((r.height / cRect.height) * 100) + "%";

            if (tag === "input" && (inputType === "checkbox" || inputType === "radio")) {
                if (!ctrl.checked) return;
                const zoomScale = cRect.width / (container.offsetWidth || cRect.width);
                const unscaledMin = Math.min(r.width, r.height) / (zoomScale || 1);
                out.style.display = "flex";
                out.style.alignItems = "center";
                out.style.justifyContent = "center";
                out.style.fontWeight = "bold";
                out.style.fontSize = (Math.max(6, unscaledMin * 0.78) * ptPerPx) + "pt";
                out.style.lineHeight = "1";
                out.textContent = inputType === "radio" ? "●" : "✓";
                pageWrapper.appendChild(out);
                return;
            }

            let val = "";
            if (tag === "select") {
                const opt = ctrl.options && ctrl.selectedIndex >= 0 ? ctrl.options[ctrl.selectedIndex] : null;
                val = opt ? (opt.textContent || opt.value || "") : (ctrl.value || "");
            } else {
                val = ctrl.value || "";
            }
            if (!val) return;

            const computedFontPx = parseFloat(ctrlStyle.fontSize) || 12;
            out.style.fontSize = (computedFontPx * ptPerPx) + "pt";
            out.style.color = ctrlStyle.color || "#111";
            out.style.textAlign = ctrlStyle.textAlign || "left";
            out.style.padding = (1 * ptPerPx) + "pt " + (3 * ptPerPx) + "pt";
            if (tag === "textarea") {
                out.style.whiteSpace = "pre-wrap";
                out.style.wordBreak = "break-word";
            } else {
                out.style.display = "flex";
                out.style.alignItems = "center";
                out.style.whiteSpace = "nowrap";
            }
            out.textContent = val;
            pageWrapper.appendChild(out);
        });
    }

    /**
     * Build a single printable page wrapper containing the page bitmap + all annotations & form values.
     */
    function populatePrintPageOverlays(container, pageWrapper, containerW, containerH, ptPerPx) {
        // 1. Native PDF form values (AnnotationLayer)
        appendNativeFormValuesForPrint(container, pageWrapper, ptPerPx);

        // 2. Designer form fields (text, checkbox, radio, dropdown, signed signatures)
        container.querySelectorAll(".formFieldOverlay").forEach((overlay) => {
            const fieldClone = cloneDesignerFormFieldForPrint(overlay, containerW, containerH, ptPerPx);
            if (fieldClone) pageWrapper.appendChild(fieldClone);
        });

        // 3. Annotations at full opacity (images, text boxes, shapes, redactions)
        container.querySelectorAll(".overlayImg, .textOverlay, .shapeOverlay").forEach((overlay) => {
            const clone = overlay.cloneNode(true);
            const controls = clone.querySelector(".textControls");
            if (controls) controls.remove();
            clone.querySelectorAll(".textDragHandle, .resizeHandle, .deleteHandle, .rotateHandle").forEach(h => h.remove());
            clone.classList.remove("overlay-active");
            clone.style.opacity = "1";
            clone.style.webkitPrintColorAdjust = "exact";
            clone.style.printColorAdjust = "exact";

            const contentDiv = clone.querySelector(".textContent");
            if (contentDiv) {
                contentDiv.contentEditable = "false";
                contentDiv.style.padding = (2 * ptPerPx) + "pt";
            }
            const leftPx = parseFloat(overlay.style.left) || 0;
            const topPx = parseFloat(overlay.style.top) || 0;
            clone.style.left = ((leftPx / containerW) * 100) + "%";
            clone.style.top = ((topPx / containerH) * 100) + "%";

            const widthPx = parseFloat(overlay.style.width) || 0;
            if (widthPx) clone.style.width = ((widthPx / containerW) * 100) + "%";

            const heightPx = parseFloat(overlay.style.height) || 0;
            if (heightPx) clone.style.height = ((heightPx / containerH) * 100) + "%";

            if (overlay.classList.contains("textOverlay")) {
                const fontPx = parseFloat(overlay.style.fontSize) || 12;
                clone.style.fontSize = (fontPx * ptPerPx) + "pt";
            }

            pageWrapper.appendChild(clone);
        });
    }

    function updateDynamicPrintStyle(firstPage) {
        const isLandscape = firstPage.offsetWidth > firstPage.offsetHeight;
        const orientationStr = isLandscape ? "landscape" : "portrait";

        let dynamicPrintStyle = document.getElementById("dynamicPrintStyle");
        if (!dynamicPrintStyle) {
            dynamicPrintStyle = document.createElement("style");
            dynamicPrintStyle.id = "dynamicPrintStyle";
            document.head.appendChild(dynamicPrintStyle);
        }
        dynamicPrintStyle.textContent = `@media print { @page { size: ${orientationStr}; margin: 0; } }`;
    }

    function getPageDimensionsPt(container) {
        const containerW = container.offsetWidth || 612;
        const containerH = container.offsetHeight || 792;
        const wrapperEl = container.closest(".pageWrapper");
        const pageWpt = parseFloat(wrapperEl && wrapperEl.dataset && wrapperEl.dataset.baseWidth) || containerW;
        const pageHpt = parseFloat(wrapperEl && wrapperEl.dataset && wrapperEl.dataset.baseHeight) || containerH;
        const ptPerPx = pageWpt / containerW;
        return { containerW, containerH, pageWpt, pageHpt, ptPerPx };
    }

    /**
     * Synchronous fallback for browser-initiated print (e.g. right-click -> Print)
     * when #printArea was not prepared via window.printBtn().
     */
    function populatePrintAreaSyncFallback() {
        if (!APP || !APP.DOM || !APP.DOM.viewer || !APP.DOM.printArea) return;
        if (APP.DOM.printArea.children.length > 0) return;

        const pages = APP.DOM.viewer.querySelectorAll(".pageContainer");
        if (pages.length === 0) return;

        updateDynamicPrintStyle(pages[0]);

        for (let i = 0; i < pages.length; i++) {
            const container = pages[i];
            const canvas = container.querySelector("canvas.pageCanvas");
            if (!canvas) continue;

            const { containerW, containerH, pageWpt, pageHpt, ptPerPx } = getPageDimensionsPt(container);
            const pageWrapper = document.createElement("div");
            pageWrapper.className = "print-page-wrapper";
            pageWrapper.style.width = pageWpt + "pt";
            pageWrapper.style.height = pageHpt + "pt";

            const printImg = document.createElement("img");
            printImg.className = "print-page-img";
            printImg.src = canvas.toDataURL("image/png");
            pageWrapper.appendChild(printImg);

            populatePrintPageOverlays(container, pageWrapper, containerW, containerH, ptPerPx);
            APP.DOM.printArea.appendChild(pageWrapper);
        }
    }

    window.addEventListener("beforeprint", () => {
        if (APP && APP.DOM && APP.DOM.printArea && APP.DOM.printArea.children.length === 0) {
            populatePrintAreaSyncFallback();
        }
    });

    window.addEventListener("afterprint", () => {
        if (activeBlobUrls.length > 0) {
            scheduleCleanupAfterPrint(activeBlobUrls);
        }
    });

    window.printBtn = async function() {
        if (isPreparingPrint) return;
        if (window.isAppBusy && window.isAppBusy()) {
            return window.customAlert(
                "Please wait for the document to finish loading before printing.",
                "⏳ Still working"
            );
        }
        const pages = APP.DOM.viewer.querySelectorAll(".pageContainer");
        if (pages.length === 0) { window.customAlert("No pages loaded."); return; }

        isPreparingPrint = true;
        try {
            // Commit any focused form input or text box edit before snapshotting
            if (document.activeElement && typeof document.activeElement.blur === "function") {
                document.activeElement.blur();
            }

            const doPrint = async () => {
                updateDynamicPrintStyle(pages[0]);

                if (typeof window.clearActiveOverlay === "function") {
                    window.clearActiveOverlay();
                }
                if (typeof window.hideSigAttestationPopover === "function") {
                    window.hideSigAttestationPopover(true);
                }

                resetActivePrintArea();

                const urlsForThisPrint = [];
                const imageReadyPromises = [];

                for (let i = 0; i < pages.length; i++) {
                    const container = pages[i];
                    const canvas = container.querySelector("canvas.pageCanvas");
                    if (!canvas) continue;

                    const { containerW, containerH, pageWpt, pageHpt, ptPerPx } = getPageDimensionsPt(container);

                    const pageWrapper = document.createElement("div");
                    pageWrapper.className = "print-page-wrapper";
                    pageWrapper.style.width = pageWpt + "pt";
                    pageWrapper.style.height = pageHpt + "pt";

                    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
                    const srcUrl = blob ? URL.createObjectURL(blob) : canvas.toDataURL("image/png");
                    if (blob) urlsForThisPrint.push(srcUrl);

                    const printImg = new Image();
                    printImg.className = "print-page-img";

                    const readyPromise = new Promise((resolve) => {
                        printImg.onload = () => {
                            if (typeof printImg.decode === "function") {
                                printImg.decode().then(resolve, resolve);
                            } else {
                                resolve();
                            }
                        };
                        printImg.onerror = () => resolve();
                    });
                    printImg.src = srcUrl;
                    imageReadyPromises.push(readyPromise);

                    pageWrapper.appendChild(printImg);
                    populatePrintPageOverlays(container, pageWrapper, containerW, containerH, ptPerPx);
                    APP.DOM.printArea.appendChild(pageWrapper);
                }

                activeBlobUrls = urlsForThisPrint;

                // Ensure every page bitmap is fully decoded before invoking the print dialog
                await Promise.all(imageReadyPromises);
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

                // Keep capture-safe appearance active while print dialog opens
                await new Promise((resolve) => {
                    let settled = false;
                    const done = () => {
                        if (settled) return;
                        settled = true;
                        resolve();
                    };
                    window.addEventListener("afterprint", done, { once: true });
                    window.print();
                    // Fallback in case print() is non-blocking and user leaves dialog open
                    setTimeout(done, 500);
                });
            };

            if (window.withCaptureSafeAppearance) {
                await window.withCaptureSafeAppearance(doPrint);
            } else {
                await doPrint();
            }
        } finally {
            isPreparingPrint = false;
        }
    };
})();
