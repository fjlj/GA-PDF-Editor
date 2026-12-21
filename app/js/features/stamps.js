// ==========================================
// stamps.js: RUBBER STAMPS, DATE STAMP,
// PAGE NUMBERS, HEADERS/FOOTERS & WATERMARKS
// ==========================================

(function (global) {
    "use strict";

    const STAMP_PRESETS = [
        { label: "APPROVED", text: "APPROVED", color: "#15803d", angled: true },
        { label: "DRAFT", text: "DRAFT", color: "#475569", angled: true },
        { label: "CONFIDENTIAL", text: "CONFIDENTIAL", color: "#b91c1c", angled: true },
        { label: "COPY", text: "COPY", color: "#1d4ed8", angled: true },
        { label: "PAID", text: "PAID", color: "#047857", angled: true },
        { label: "VOID", text: "VOID", color: "#dc2626", angled: true },
        { label: "FINAL", text: "FINAL", color: "#4338ca", angled: true },
        { label: "REVIEWED", text: "REVIEWED", color: "#0f766e", angled: true },
        { label: "✓ Check", text: "✓", color: "#15803d", angled: false, symbol: true },
        { label: "✗ Cross", text: "✗", color: "#dc2626", angled: false, symbol: true },
        { label: "Today's Date", text: "__TODAY__", color: "#1e3a8a", angled: false },
        { label: "Plain Text", text: "TEXT", color: "#000000", angled: false, plain: true }
    ];

    function formatToday() {
        try {
            return new Date().toLocaleDateString();
        } catch (_) {
            const d = new Date();
            return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
        }
    }

    function hexToRgbTuple(hex) {
        const clean = String(hex || "#dc2626").trim().replace(/^#/, "");
        const full = clean.length === 3
            ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
            : clean;
        const r = parseInt(full.slice(0, 2), 16) || 0;
        const g = parseInt(full.slice(2, 4), 16) || 0;
        const b = parseInt(full.slice(4, 6), 16) || 0;
        return { r, g, b };
    }

    function renderRubberStampDataUrl(opts) {
        const text = String((opts && opts.text) || "APPROVED").trim() || "APPROVED";
        const subText = opts && opts.subText ? String(opts.subText).trim() : "";
        const color = (opts && opts.color) || "#15803d";
        const angled = !!(opts && opts.angled);
        const plain = !!(opts && opts.plain);
        const isSymbol = text === "✓" || text === "✗";

        const scale = 3;
        const measureCanvas = document.createElement("canvas");
        const mCtx = measureCanvas.getContext("2d");

        if (isSymbol) {
            const size = 56;
            const c = document.createElement("canvas");
            c.width = size * scale;
            c.height = size * scale;
            const ctx = c.getContext("2d");
            ctx.scale(scale, scale);
            ctx.fillStyle = color;
            ctx.font = "900 44px system-ui, Segoe UI, Arial, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(text, size / 2, size / 2 + 2);
            return c.toDataURL("image/png");
        }

        const mainFont = plain
            ? "600 18px system-ui, Segoe UI, Arial, sans-serif"
            : "900 22px 'Trebuchet MS', Arial, sans-serif";
        const subFont = plain
            ? "400 11px system-ui, Segoe UI, Arial, sans-serif"
            : "700 11px system-ui, Arial, sans-serif";
        mCtx.font = mainFont;
        const mainW = mCtx.measureText(text).width;
        mCtx.font = subFont;
        const subW = subText ? mCtx.measureText(subText).width : 0;

        const padX = plain ? 6 : 18;
        const boxW = plain
            ? Math.max(24, Math.ceil(Math.max(mainW, subW) + padX * 2))
            : Math.max(88, Math.ceil(Math.max(mainW, subW) + padX * 2));
        const boxH = plain ? (subText ? 38 : 26) : (subText ? 54 : 38);

        const rad = angled ? (-12 * Math.PI) / 180 : 0;
        const cos = Math.abs(Math.cos(rad));
        const sin = Math.abs(Math.sin(rad));
        const outW = Math.ceil(boxW * cos + boxH * sin) + 8;
        const outH = Math.ceil(boxW * sin + boxH * cos) + 8;

        const c = document.createElement("canvas");
        c.width = outW * scale;
        c.height = outH * scale;
        const ctx = c.getContext("2d");
        ctx.scale(scale, scale);
        ctx.translate(outW / 2, outH / 2);
        if (rad) ctx.rotate(rad);

        const x0 = -boxW / 2;
        const y0 = -boxH / 2;
        const drawRoundRect = (x, y, w, h, r) => {
            ctx.beginPath();
            ctx.moveTo(x + r, y);
            ctx.lineTo(x + w - r, y);
            ctx.quadraticCurveTo(x + w, y, x + w, y + r);
            ctx.lineTo(x + w, y + h - r);
            ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
            ctx.lineTo(x + r, y + h);
            ctx.quadraticCurveTo(x, y + h, x, y + h - r);
            ctx.lineTo(x, y + r);
            ctx.quadraticCurveTo(x, y, x + r, y);
            ctx.closePath();
        };

        if (!plain) {
            ctx.strokeStyle = color;
            ctx.lineWidth = 3;
            drawRoundRect(x0, y0, boxW, boxH, 6);
            ctx.stroke();

            ctx.lineWidth = 1;
            drawRoundRect(x0 + 4, y0 + 4, boxW - 8, boxH - 8, 4);
            ctx.stroke();
        }

        ctx.fillStyle = color;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = mainFont;
        ctx.fillText(text, 0, subText ? (plain ? -6 : -7) : 1);

        if (subText) {
            ctx.font = subFont;
            ctx.fillText(subText, 0, plain ? 11 : 14);
        }

        return c.toDataURL("image/png");
    }

    function armPendingStamp(dataUrl) {
        if (!dataUrl || !global.APP) return;
        global.APP.pendingImageSrc = dataUrl;
        global.APP.pendingSignatureSrc = null;
        const viewer = (typeof global.getActiveViewer === "function" && global.getActiveViewer())
            || (global.APP.DOM && global.APP.DOM.viewer)
            || document.getElementById("viewer");
        if (viewer) viewer.style.cursor = "crosshair";
    }

    function openStampModal() {
        const modal = document.getElementById("stampModal");
        if (!modal) return;

        const grid = document.getElementById("stampPresetGrid");
        const textInput = document.getElementById("stampCustomText");
        const colorInput = document.getElementById("stampColorInput");
        const includeDateChk = document.getElementById("stampIncludeDate");
        const angledChk = document.getElementById("stampAngledCheck");
        const plainChk = document.getElementById("stampPlainCheck");
        const previewImg = document.getElementById("stampPreviewImg");
        const placeBtn = document.getElementById("stampPlaceBtn");
        const cancelBtn = document.getElementById("stampCancelBtn");

        let prevBorderColor = (colorInput && colorInput.value && colorInput.value.toLowerCase() !== "#000000")
            ? colorInput.value
            : "#15803d";

        const refreshPreview = () => {
            if (!previewImg) return;
            const rawText = (textInput && textInput.value.trim()) || "APPROVED";
            const color = (colorInput && colorInput.value) || "#15803d";
            const subText = (includeDateChk && includeDateChk.checked) ? formatToday() : "";
            const angled = !!(angledChk && angledChk.checked);
            const plain = !!(plainChk && plainChk.checked);
            previewImg.src = renderRubberStampDataUrl({ text: rawText, subText, color, angled, plain });
        };

        if (grid && !grid.dataset.wired) {
            grid.dataset.wired = "1";
            grid.innerHTML = "";
            STAMP_PRESETS.forEach((p) => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "stamp-preset-btn";
                btn.textContent = p.label;
                btn.style.color = p.color;
                btn.style.borderColor = p.color;
                btn.addEventListener("click", () => {
                    if (textInput) textInput.value = p.text === "__TODAY__" ? formatToday() : p.text;
                    if (colorInput) colorInput.value = p.color;
                    if (!p.plain && p.color.toLowerCase() !== "#000000") prevBorderColor = p.color;
                    if (angledChk) angledChk.checked = !!p.angled;
                    if (plainChk) plainChk.checked = !!p.plain;
                    if (p.symbol && includeDateChk) includeDateChk.checked = false;
                    refreshPreview();
                });
                btn.addEventListener("dblclick", () => {
                    const t = p.text === "__TODAY__" ? formatToday() : p.text;
                    const sub = (!p.symbol && includeDateChk && includeDateChk.checked) ? formatToday() : "";
                    const dataUrl = renderRubberStampDataUrl({ text: t, subText: sub, color: p.color, angled: !!p.angled, plain: !!p.plain });
                    modal.style.display = "none";
                    armPendingStamp(dataUrl);
                });
                grid.appendChild(btn);
            });
        }

        if (textInput && !textInput.value) textInput.value = "APPROVED";
        if (colorInput && !colorInput.value) colorInput.value = "#15803d";
        refreshPreview();

        if (textInput) textInput.oninput = refreshPreview;
        if (colorInput) colorInput.oninput = () => {
            if (plainChk && !plainChk.checked && colorInput.value.toLowerCase() !== "#000000") {
                prevBorderColor = colorInput.value;
            }
            refreshPreview();
        };
        if (includeDateChk) includeDateChk.onchange = refreshPreview;
        if (angledChk) angledChk.onchange = refreshPreview;
        if (plainChk) {
            plainChk.onchange = () => {
                if (plainChk.checked) {
                    if (colorInput && colorInput.value.toLowerCase() !== "#000000") {
                        prevBorderColor = colorInput.value;
                        colorInput.value = "#000000";
                    }
                    if (angledChk) angledChk.checked = false;
                } else if (colorInput && colorInput.value.toLowerCase() === "#000000" && prevBorderColor) {
                    colorInput.value = prevBorderColor;
                }
                refreshPreview();
            };
        }

        if (cancelBtn) {
            cancelBtn.onclick = () => { modal.style.display = "none"; };
        }
        if (placeBtn) {
            placeBtn.onclick = () => {
                const rawText = (textInput && textInput.value.trim()) || "APPROVED";
                const color = (colorInput && colorInput.value) || "#15803d";
                const subText = (includeDateChk && includeDateChk.checked) ? formatToday() : "";
                const angled = !!(angledChk && angledChk.checked);
                const plain = !!(plainChk && plainChk.checked);
                const dataUrl = renderRubberStampDataUrl({ text: rawText, subText, color, angled, plain });
                modal.style.display = "none";
                armPendingStamp(dataUrl);
            };
        }

        modal.style.left = "";
        modal.style.top = "";
        modal.style.width = "";
        modal.style.transform = "";
        modal.style.display = "flex";
    }

    const SAVED_LOGO_KEY = "saved-header-logo-v1";
    let savedLogo = null;
    let savedLogoLoaded = false;

    function prefsKv() {
        return (global.GaIdb && typeof global.GaIdb.prefsStore === "function")
            ? global.GaIdb.prefsStore()
            : null;
    }

    async function loadSavedHeaderLogo() {
        if (savedLogoLoaded) return savedLogo;
        savedLogoLoaded = true;
        try {
            const store = prefsKv();
            if (!store) return null;
            const raw = await store.get(SAVED_LOGO_KEY);
            if (raw && typeof raw.dataUrl === "string" && raw.dataUrl.indexOf("data:image") === 0) {
                savedLogo = {
                    dataUrl: raw.dataUrl,
                    width: Number(raw.width) || 0,
                    height: Number(raw.height) || 0,
                    name: String(raw.name || "Saved logo")
                };
            }
        } catch (_) {
            savedLogo = null;
        }
        return savedLogo;
    }

    async function saveHeaderLogo(rec) {
        savedLogo = rec;
        savedLogoLoaded = true;
        try {
            const store = prefsKv();
            if (store) await store.set(SAVED_LOGO_KEY, rec);
        } catch (_) {
            // Ignore storage errors (private browsing / quota)
        }
    }

    async function clearHeaderLogo() {
        savedLogo = null;
        savedLogoLoaded = true;
        try {
            const store = prefsKv();
            if (store) await store.del(SAVED_LOGO_KEY);
        } catch (_) {
            // Ignore storage errors
        }
    }

    function prepareLogoImageFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error("Failed to read logo file."));
            reader.onload = () => {
                const rawUrl = String(reader.result || "");
                const img = new Image();
                img.onerror = () => reject(new Error("Invalid image file."));
                img.onload = () => {
                    const natW = img.naturalWidth || img.width || 100;
                    const natH = img.naturalHeight || img.height || 50;
                    const maxDim = 900;
                    if (Math.max(natW, natH) <= maxDim) {
                        resolve({ dataUrl: rawUrl, width: natW, height: natH, name: file.name || "Logo" });
                        return;
                    }
                    const scale = maxDim / Math.max(natW, natH);
                    const outW = Math.max(1, Math.round(natW * scale));
                    const outH = Math.max(1, Math.round(natH * scale));
                    const c = document.createElement("canvas");
                    c.width = outW;
                    c.height = outH;
                    const ctx = c.getContext("2d");
                    ctx.drawImage(img, 0, 0, outW, outH);
                    resolve({
                        dataUrl: c.toDataURL("image/png"),
                        width: outW,
                        height: outH,
                        name: file.name || "Logo"
                    });
                };
                img.src = rawUrl;
            };
            reader.readAsDataURL(file);
        });
    }

    function createStaticImageOverlay(container, opts) {
        const overlay = document.createElement("div");
        overlay.className = "overlayImg";
        overlay.dataset.pageDecoration = opts.kind || "headerLogo";
        overlay.style.left = (opts.left || 0) + "px";
        overlay.style.top = (opts.top || 0) + "px";
        overlay.style.width = Math.max(12, Math.round(opts.width || 96)) + "px";
        overlay.style.height = Math.max(12, Math.round(opts.height || 48)) + "px";

        const innerImg = document.createElement("img");
        innerImg.src = opts.src;
        innerImg.style.width = "100%";
        innerImg.style.height = "100%";
        innerImg.style.display = "block";
        innerImg.style.pointerEvents = "none";

        const dragHandle = document.createElement("div");
        dragHandle.className = "textDragHandle";
        dragHandle.innerHTML = "⠿";
        const rotateHandle = document.createElement("div");
        rotateHandle.className = "rotateHandle";
        rotateHandle.innerHTML = "&#8635;";
        rotateHandle.style.cursor = "grab";
        const resizeHandle = document.createElement("div");
        resizeHandle.className = "resizeHandle";
        const deleteHandle = typeof global.createDeleteHandle === "function"
            ? global.createDeleteHandle(overlay)
            : document.createElement("div");

        overlay.append(innerImg, dragHandle, rotateHandle, resizeHandle, deleteHandle);
        container.appendChild(overlay);
        if (typeof global.syncOverlayChrome === "function") global.syncOverlayChrome(overlay);
        if (typeof global.makeDraggable === "function") global.makeDraggable(overlay, resizeHandle, dragHandle);
        return overlay;
    }

    function createStaticTextOverlay(container, opts) {
        const fontSize = Math.max(8, Number(opts.fontSize) || 10);
        const lineHeight = opts.lineHeight || "1.2";

        const overlay = document.createElement("div");
        overlay.className = "textOverlay";
        overlay.dataset.pageDecoration = opts.kind || "headerFooter";
        overlay.style.position = "absolute";
        overlay.style.left = (opts.left || 0) + "px";
        overlay.style.top = (opts.top || 0) + "px";
        overlay.style.width = opts.width || "max-content";
        overlay.style.height = "auto";
        overlay.style.fontFamily = "Roboto";
        overlay.style.fontSize = fontSize + "px";
        overlay.style.color = opts.color || "#334155";
        overlay.style.fontWeight = opts.fontWeight || "600";
        overlay.style.lineHeight = String(lineHeight);
        overlay.style.backgroundColor = "transparent";
        overlay.style.border = "none";
        overlay.style.boxSizing = "border-box";
        if (opts.transform) overlay.style.transform = opts.transform;

        const textContent = document.createElement("div");
        textContent.className = "textContent";
        textContent.contentEditable = "true";
        textContent.style.width = "100%";
        textContent.style.outline = "none";
        textContent.style.whiteSpace = "nowrap";
        textContent.style.overflowWrap = "normal";
        if (opts.textAlign) textContent.style.textAlign = opts.textAlign;
        textContent.textContent = opts.text || "";

        const controls = document.createElement("div");
        controls.className = "textControls";
        controls.addEventListener("mousedown", (e) => e.stopPropagation());
        if (typeof global.createRichTextToolbar === "function") {
            const toolbarObj = global.createRichTextToolbar(textContent, overlay);
            controls.appendChild(toolbarObj.element);
            toolbarObj.sync("Roboto", fontSize, opts.color || "#334155", opts.fontWeight || "600", String(lineHeight));
        }

        const dragHandle = document.createElement("div");
        dragHandle.className = "textDragHandle";
        dragHandle.innerHTML = "⠿";
        dragHandle.addEventListener("mousedown", () => textContent.blur());
        const rotateHandle = document.createElement("div");
        rotateHandle.className = "rotateHandle";
        rotateHandle.innerHTML = "&#8635;";
        rotateHandle.style.cursor = "grab";
        const resizeHandle = document.createElement("div");
        resizeHandle.className = "resizeHandle";
        const deleteHandle = typeof global.createDeleteHandle === "function"
            ? global.createDeleteHandle(overlay)
            : document.createElement("div");

        overlay.append(controls, dragHandle, rotateHandle, deleteHandle, textContent, resizeHandle);
        container.appendChild(overlay);
        if (typeof global.syncOverlayChrome === "function") global.syncOverlayChrome(overlay);
        if (typeof global.makeDraggable === "function") global.makeDraggable(overlay, resizeHandle, dragHandle);
        return overlay;
    }

    function openPageDecorationModal() {
        const viewer = (typeof global.getActiveViewer === "function" && global.getActiveViewer())
            || (global.APP && global.APP.DOM && global.APP.DOM.viewer)
            || document.getElementById("viewer");
        const wrappers = viewer ? Array.from(viewer.querySelectorAll(".pageWrapper")) : [];
        if (!wrappers.length) {
            if (typeof global.customAlert === "function") global.customAlert("No PDF pages found.");
            return;
        }

        const modal = document.getElementById("pageDecorationModal");
        if (!modal) return;

        const scopeAll = document.getElementById("decoScopeAll");
        const scopeFirst = document.getElementById("decoScopeFirst");
        const scopeSel = document.getElementById("decoScopeSelected");
        const skipFirstChk = document.getElementById("decoSkipFirst");

        const wmEnable = document.getElementById("decoWmEnable");
        const wmText = document.getElementById("decoWmText");
        const wmColor = document.getElementById("decoWmColor");
        const wmOpacity = document.getElementById("decoWmOpacity");
        const wmOpacityVal = document.getElementById("decoWmOpacityVal");
        const wmSize = document.getElementById("decoWmSize");
        const wmDiag = document.getElementById("decoWmDiag");

        const hfEnable = document.getElementById("decoHfEnable");
        const hfSize = document.getElementById("decoHfSize");
        const hfColor = document.getElementById("decoHfColor");
        const hfMargin = document.getElementById("decoHfMargin");
        const hfStartNum = document.getElementById("decoHfStartNum");
        const hfHeadL = document.getElementById("decoHeadLeft");
        const hfHeadC = document.getElementById("decoHeadCenter");
        const hfHeadR = document.getElementById("decoHeadRight");
        const hfFootL = document.getElementById("decoFootLeft");
        const hfFootC = document.getElementById("decoFootCenter");
        const hfFootR = document.getElementById("decoFootRight");

        const logoEnable = document.getElementById("decoLogoEnable");
        const logoChooseBtn = document.getElementById("decoLogoChooseBtn");
        const logoFile = document.getElementById("decoLogoFile");
        const logoClearBtn = document.getElementById("decoLogoClearBtn");
        const logoPreview = document.getElementById("decoLogoPreview");
        const logoName = document.getElementById("decoLogoName");
        const logoPos = document.getElementById("decoLogoPosition");
        const logoHeight = document.getElementById("decoLogoHeight");
        const logoMargin = document.getElementById("decoLogoMargin");

        const removeBtn = document.getElementById("decoRemoveBtn");
        const applyBtn = document.getElementById("decoApplyBtn");
        const cancelBtn = document.getElementById("decoCancelBtn");

        const selSet = global.APP && global.APP.selectedPages;
        const selectedCount = selSet ? wrappers.filter((w) => selSet.has(w)).length : 0;
        if (scopeSel) {
            scopeSel.disabled = selectedCount === 0;
            scopeSel.checked = selectedCount > 0;
        }
        if (scopeAll) scopeAll.checked = selectedCount === 0;
        if (scopeFirst && selectedCount > 0) scopeFirst.checked = false;

        const syncLogoUI = () => {
            if (savedLogo && savedLogo.dataUrl) {
                if (logoPreview) {
                    logoPreview.src = savedLogo.dataUrl;
                    logoPreview.style.display = "inline-block";
                }
                if (logoClearBtn) logoClearBtn.style.display = "inline-block";
                if (logoName) logoName.textContent = savedLogo.name || "Saved logo";
            } else {
                if (logoPreview) {
                    logoPreview.removeAttribute("src");
                    logoPreview.style.display = "none";
                }
                if (logoClearBtn) logoClearBtn.style.display = "none";
                if (logoName) logoName.textContent = "No logo selected (remembered on this device once chosen)";
            }
        };
        syncLogoUI();
        loadSavedHeaderLogo().then(syncLogoUI);

        if (logoChooseBtn && logoFile) {
            logoChooseBtn.onclick = () => logoFile.click();
            logoFile.onchange = async () => {
                const file = logoFile.files && logoFile.files[0];
                if (!file) return;
                try {
                    const rec = await prepareLogoImageFile(file);
                    await saveHeaderLogo(rec);
                    if (logoEnable) logoEnable.checked = true;
                    syncLogoUI();
                } catch (err) {
                    if (typeof global.customAlert === "function") {
                        global.customAlert("Could not load logo image: " + (err && err.message ? err.message : err));
                    }
                } finally {
                    logoFile.value = "";
                }
            };
        }
        if (logoClearBtn) {
            logoClearBtn.onclick = async () => {
                await clearHeaderLogo();
                if (logoEnable) logoEnable.checked = false;
                if (logoFile) logoFile.value = "";
                syncLogoUI();
            };
        }

        if (wmOpacity && wmOpacityVal) {
            wmOpacityVal.textContent = Math.round((parseFloat(wmOpacity.value) || 0.18) * 100) + "%";
            wmOpacity.oninput = () => {
                wmOpacityVal.textContent = Math.round((parseFloat(wmOpacity.value) || 0.18) * 100) + "%";
            };
        }

        modal.querySelectorAll(".deco-wm-chip").forEach((chip) => {
            chip.onclick = () => {
                if (wmText) wmText.value = chip.dataset.wm || chip.textContent;
                if (wmEnable) wmEnable.checked = true;
            };
        });
        modal.querySelectorAll(".deco-hf-preset").forEach((btn) => {
            btn.onclick = () => {
                if (hfEnable) hfEnable.checked = true;
                if (hfFootC) hfFootC.value = btn.dataset.hf || "";
            };
        });

        if (cancelBtn) cancelBtn.onclick = () => { modal.style.display = "none"; };

        if (removeBtn) {
            removeBtn.onclick = () => {
                const existing = Array.from(viewer.querySelectorAll(".textOverlay[data-page-decoration], .overlayImg[data-page-decoration]"));
                if (!existing.length) {
                    if (typeof global.customAlert === "function") {
                        global.customAlert("No watermarks, headers, logos, or page numbers found to remove.");
                    }
                    return;
                }
                if (typeof global.clearActiveOverlay === "function") global.clearActiveOverlay(true);
                const steps = global.GaProcessor
                    ? existing.map((el) => global.GaProcessor.build.deleteNode(el, "Remove Decoration"))
                    : [];
                existing.forEach((el) => el.remove());
                if (global.GaProcessor && steps.length) {
                    global.GaProcessor.commit(
                        steps.length === 1 ? steps[0] : global.GaProcessor.build.compound(steps, "Remove Watermarks & Headers")
                    );
                }
                modal.style.display = "none";
            };
        }

        if (applyBtn) {
            applyBtn.onclick = () => {
                const useWm = !!(wmEnable && wmEnable.checked && wmText && wmText.value.trim());
                const useHf = !!(hfEnable && hfEnable.checked);
                const wantLogo = !!(logoEnable && logoEnable.checked);
                if (wantLogo && (!savedLogo || !savedLogo.dataUrl)) {
                    if (typeof global.customAlert === "function") {
                        global.customAlert("Choose a logo image first (or uncheck Add Header / Footer Logo).");
                    }
                    return;
                }
                const useLogo = wantLogo && !!(savedLogo && savedLogo.dataUrl);
                if (!useWm && !useHf && !useLogo) {
                    if (typeof global.customAlert === "function") {
                        global.customAlert("Enable Watermark, Page Numbers / Header & Footer, or Header / Footer Logo first.");
                    }
                    return;
                }

                let targets = (scopeFirst && scopeFirst.checked)
                    ? [wrappers[0]]
                    : ((scopeSel && scopeSel.checked && selSet)
                        ? wrappers.filter((w) => selSet.has(w))
                        : wrappers.slice());
                if (!(scopeFirst && scopeFirst.checked) && skipFirstChk && skipFirstChk.checked && targets.length > 0 && targets[0] === wrappers[0]) {
                    targets = targets.slice(1);
                }
                if (!targets.length) {
                    if (typeof global.customAlert === "function") global.customAlert("No target pages matched.");
                    return;
                }

                if (typeof global.clearActiveOverlay === "function") global.clearActiveOverlay(true);

                const created = [];
                const today = formatToday();
                const startNum = Math.max(1, parseInt(hfStartNum && hfStartNum.value, 10) || 1);
                const totalPages = wrappers.length;

                targets.forEach((wrapper) => {
                    const container = wrapper.querySelector(".pageContainer");
                    if (!container) return;
                    const pageIdx = wrappers.indexOf(wrapper);
                    const pageW = parseFloat(wrapper.dataset.baseWidth) || container.offsetWidth || 612;
                    const pageH = parseFloat(wrapper.dataset.baseHeight) || container.offsetHeight || 792;

                    if (useWm) {
                        const { r, g, b } = hexToRgbTuple(wmColor ? wmColor.value : "#dc2626");
                        const alpha = Math.max(0.08, Math.min(0.55, parseFloat(wmOpacity && wmOpacity.value) || 0.18));
                        const fs = Math.max(18, Math.min(140, parseInt(wmSize && wmSize.value, 10) || 64));
                        const diag = !!(wmDiag && wmDiag.checked);
                        const wmEl = createStaticTextOverlay(container, {
                            kind: "watermark",
                            text: wmText.value.trim(),
                            fontSize: fs,
                            fontWeight: "900",
                            color: `rgba(${r}, ${g}, ${b}, ${alpha})`,
                            left: pageW / 2,
                            top: pageH / 2,
                            transform: diag ? "translate(-50%, -50%) rotate(-35deg)" : "translate(-50%, -50%)"
                        });
                        // Center accurately after measurement
                        const wPx = wmEl.offsetWidth || (wmText.value.trim().length * fs * 0.6);
                        const hPx = wmEl.offsetHeight || fs * 1.2;
                        wmEl.style.left = Math.round((pageW - wPx) / 2) + "px";
                        wmEl.style.top = Math.round((pageH - hPx) / 2) + "px";
                        wmEl.style.transform = diag ? "rotate(-35deg)" : "";
                        if (typeof global.syncOverlayChrome === "function") global.syncOverlayChrome(wmEl);
                        created.push(wmEl);
                    }

                    if (useHf) {
                        const fs = Math.max(7, Math.min(24, parseInt(hfSize && hfSize.value, 10) || 10));
                        const col = (hfColor && hfColor.value) || "#334155";
                        const margin = Math.max(6, Math.min(80, parseInt(hfMargin && hfMargin.value, 10) || 20));
                        const pageNum = pageIdx + startNum;
                        const expand = (tpl) => String(tpl || "")
                            .replace(/\{page\}/gi, String(pageNum))
                            .replace(/\{total\}/gi, String(totalPages + startNum - 1))
                            .replace(/\{date\}/gi, today)
                            .trim();

                        const slots = [
                            { tpl: hfHeadL && hfHeadL.value, v: "top", h: "left" },
                            { tpl: hfHeadC && hfHeadC.value, v: "top", h: "center" },
                            { tpl: hfHeadR && hfHeadR.value, v: "top", h: "right" },
                            { tpl: hfFootL && hfFootL.value, v: "bottom", h: "left" },
                            { tpl: hfFootC && hfFootC.value, v: "bottom", h: "center" },
                            { tpl: hfFootR && hfFootR.value, v: "bottom", h: "right" }
                        ];

                        slots.forEach((s) => {
                            const txt = expand(s.tpl);
                            if (!txt) return;
                            const el = createStaticTextOverlay(container, {
                                kind: "headerFooter",
                                text: txt,
                                fontSize: fs,
                                fontWeight: "500",
                                color: col,
                                left: margin,
                                top: margin,
                                textAlign: s.h
                            });
                            const wPx = el.offsetWidth || (txt.length * fs * 0.55);
                            const hPx = el.offsetHeight || (fs * 1.3);
                            if (s.h === "left") el.style.left = margin + "px";
                            else if (s.h === "center") el.style.left = Math.round((pageW - wPx) / 2) + "px";
                            else el.style.left = Math.max(margin, Math.round(pageW - wPx - margin)) + "px";

                            if (s.v === "top") el.style.top = margin + "px";
                            else el.style.top = Math.max(margin, Math.round(pageH - hPx - margin)) + "px";
                            created.push(el);
                        });
                    }

                    if (useLogo) {
                        const aspect = (savedLogo.width && savedLogo.height) ? (savedLogo.width / savedLogo.height) : 2;
                        let h = Math.max(16, Math.min(240, parseInt(logoHeight && logoHeight.value, 10) || 48));
                        let w = Math.round(h * aspect);
                        const margin = Math.max(4, Math.min(80, parseInt(logoMargin && logoMargin.value, 10) || 16));
                        const maxW = Math.max(24, pageW - margin * 2);
                        if (w > maxW) {
                            w = maxW;
                            h = Math.max(12, Math.round(w / aspect));
                        }
                        const pos = (logoPos && logoPos.value) || "top-right";
                        const parts = pos.split("-");
                        const vPos = parts[0] === "bottom" ? "bottom" : "top";
                        const hPos = parts[1] || "right";

                        let left = margin;
                        if (hPos === "center") left = Math.round((pageW - w) / 2);
                        else if (hPos === "right") left = Math.max(margin, Math.round(pageW - w - margin));

                        const top = vPos === "bottom"
                            ? Math.max(margin, Math.round(pageH - h - margin))
                            : margin;

                        const logoEl = createStaticImageOverlay(container, {
                            kind: "headerLogo",
                            src: savedLogo.dataUrl,
                            left,
                            top,
                            width: w,
                            height: h
                        });
                        created.push(logoEl);
                    }
                });

                if (created.length && global.GaProcessor) {
                    const steps = created.map((el) => global.GaProcessor.build.createNode(el, "Page Decoration"));
                    global.GaProcessor.commit(
                        steps.length === 1 ? steps[0] : global.GaProcessor.build.compound(steps, "Add Page Decorations")
                    );
                }
                modal.style.display = "none";
            };
        }

        modal.style.left = "";
        modal.style.top = "";
        modal.style.width = "";
        modal.style.transform = "";
        modal.style.display = "flex";
    }

    global.openStampModal = openStampModal;
    global.openPageDecorationModal = openPageDecorationModal;
    global.renderRubberStampDataUrl = renderRubberStampDataUrl;
})(typeof window !== "undefined" ? window : globalThis);
