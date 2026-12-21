// ==========================================
// find.js: IN-APP FIND BAR + HIGHLIGHT/REDACT ALL
// ==========================================

(function (global) {
    "use strict";

    let matches = []; // [{ container, rects: [{ x, y, w, h }], hitEls: HTMLElement[], queryText }]
    let currentIdx = -1;
    let caseSensitive = false;
    let searchDebounce = null;

    function activeViewer() {
        if (typeof global.getActiveViewer === "function") return global.getActiveViewer();
        return (global.APP && global.APP.DOM && global.APP.DOM.viewer) || document.getElementById("viewer");
    }

    function clearFindHits() {
        document.querySelectorAll(".ga-find-hit").forEach((el) => el.remove());
        matches = [];
        currentIdx = -1;
    }

    function updateFindCountUI() {
        const countEl = document.getElementById("findCount");
        const hlBtn = document.getElementById("findHighlightAllBtn");
        const redBtn = document.getElementById("findRedactAllBtn");
        const prevBtn = document.getElementById("findPrevBtn");
        const nextBtn = document.getElementById("findNextBtn");

        const total = matches.length;
        if (countEl) {
            countEl.textContent = total > 0 ? `${currentIdx + 1} / ${total}` : "0 / 0";
        }
        const disabled = total === 0;
        if (hlBtn) hlBtn.disabled = disabled;
        if (redBtn) redBtn.disabled = disabled;
        if (prevBtn) prevBtn.disabled = disabled;
        if (nextBtn) nextBtn.disabled = disabled;
    }

    function goToMatch(idx) {
        if (!matches.length) {
            currentIdx = -1;
            updateFindCountUI();
            return;
        }
        const n = matches.length;
        currentIdx = ((idx % n) + n) % n;

        document.querySelectorAll(".ga-find-hit.is-current").forEach((el) => el.classList.remove("is-current"));
        const m = matches[currentIdx];
        if (m && m.hitEls && m.hitEls.length) {
            m.hitEls.forEach((el) => el.classList.add("is-current"));
            const firstEl = m.hitEls[0];
            const viewer = activeViewer();
            if (viewer && firstEl && viewer.contains(firstEl)) {
                const r = firstEl.getBoundingClientRect();
                const vr = viewer.getBoundingClientRect();
                const targetY = r.top + r.height / 2;
                const viewerY = vr.top + vr.height / 2;
                viewer.scrollTo({
                    top: viewer.scrollTop + (targetY - viewerY),
                    behavior: "smooth"
                });
            }
        }
        updateFindCountUI();
    }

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

    function runFindInDocument() {
        const input = document.getElementById("findInput");
        const query = input ? input.value : "";
        clearFindHits();

        if (!query) {
            updateFindCountUI();
            return;
        }

        const viewer = activeViewer();
        if (!viewer) {
            updateFindCountUI();
            return;
        }

        const needle = caseSensitive ? query : query.toLowerCase();
        const z = global.currentZoom || 1;
        const range = document.createRange();

        viewer.querySelectorAll(".pageWrapper .pageContainer").forEach((container) => {
            const cRect = container.getBoundingClientRect();
            const textLayer = container.querySelector(".textLayer");
            if (!textLayer) return;

            textLayer.querySelectorAll("span").forEach((span) => {
                const textNodes = collectTextNodes(span);
                textNodes.forEach((node) => {
                    const raw = node.nodeValue || "";
                    const hay = caseSensitive ? raw : raw.toLowerCase();
                    let pos = 0;
                    while (pos <= hay.length - needle.length) {
                        const hitIdx = hay.indexOf(needle, pos);
                        if (hitIdx < 0) break;
                        pos = hitIdx + Math.max(1, needle.length);
                        try {
                            range.setStart(node, hitIdx);
                            range.setEnd(node, hitIdx + needle.length);
                            const clientRects = range.getClientRects();
                            const boxRects = [];
                            const hitEls = [];
                            for (let i = 0; i < clientRects.length; i++) {
                                const r = clientRects[i];
                                if (!r || r.width <= 0.5 || r.height <= 0.5) continue;
                                const x = (r.left - cRect.left) / z - 1.5;
                                const y = (r.top - cRect.top) / z - 1;
                                const w = r.width / z + 3;
                                const h = r.height / z + 2;
                                boxRects.push({ x, y, w, h });

                                const hitDiv = document.createElement("div");
                                hitDiv.className = "ga-find-hit";
                                hitDiv.style.left = x + "px";
                                hitDiv.style.top = y + "px";
                                hitDiv.style.width = w + "px";
                                hitDiv.style.height = h + "px";
                                container.appendChild(hitDiv);
                                hitEls.push(hitDiv);
                            }
                            if (boxRects.length) {
                                matches.push({ container, rects: boxRects, hitEls, queryText: raw.substr(hitIdx, needle.length) });
                            }
                        } catch (_) { /* ignore range errors */ }
                    }
                });
            });
        });

        if (matches.length > 0) {
            goToMatch(0);
        } else {
            updateFindCountUI();
        }
    }

    function escapeHtml(s) {
        return String(s || "").replace(/[&<>"']/g, (c) => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        }[c]));
    }

    async function applyBatchToAllMatches(kind) {
        if (!matches.length) return;
        const isRedact = kind === "redact";
        const creator = isRedact ? global.createRedactBox : global.createHighlightBox;
        if (typeof creator !== "function") return;

        const viewer = activeViewer();
        const activeMatches = viewer
            ? matches.filter((m) => m && m.container && viewer.contains(m.container))
            : matches;
        if (!activeMatches.length) return;

        const count = activeMatches.length;
        const input = document.getElementById("findInput");
        const q = (input && input.value) || "";
        if (isRedact && count > 1 && typeof global.customConfirm === "function") {
            const ok = await global.customConfirm(
                `Cover all ${count} matches of "${escapeHtml(q)}" with black redaction boxes?`,
                "⬛ Redact All Matches"
            );
            if (!ok) return;
        }

        if (typeof global.clearActiveOverlay === "function") global.clearActiveOverlay(true);
        const created = [];
        activeMatches.forEach((m) => {
            m.rects.forEach((b) => {
                const el = creator(m.container, b.x, b.y, b.w, b.h);
                if (el) created.push(el);
            });
        });

        if (created.length && global.GaProcessor) {
            const label = isRedact ? "Redact All Matches" : "Highlight All Matches";
            const steps = created.map((el) => global.GaProcessor.build.createNode(el, isRedact ? "Redact" : "Highlight"));
            global.GaProcessor.commit(
                steps.length === 1 ? steps[0] : global.GaProcessor.build.compound(steps, label)
            );
        }

        clearFindHits();
        updateFindCountUI();
    }

    function openFindBar() {
        const bar = document.getElementById("findBar");
        const input = document.getElementById("findInput");
        if (!bar || !input) return;
        const hdr = document.getElementById("headerBar");
        if (hdr) {
            const r = hdr.getBoundingClientRect();
            if (r && r.bottom > 0) bar.style.top = (Math.ceil(r.bottom) + 8) + "px";
        }
        bar.style.display = "flex";
        input.focus();
        input.select();
        if (input.value) runFindInDocument();
    }

    function closeFindBar() {
        const bar = document.getElementById("findBar");
        if (bar) bar.style.display = "none";
        clearFindHits();
        updateFindCountUI();
    }

    function wireFindBar() {
        const input = document.getElementById("findInput");
        const caseBtn = document.getElementById("findCaseBtn");
        const prevBtn = document.getElementById("findPrevBtn");
        const nextBtn = document.getElementById("findNextBtn");
        const hlBtn = document.getElementById("findHighlightAllBtn");
        const redBtn = document.getElementById("findRedactAllBtn");
        const closeBtn = document.getElementById("findCloseBtn");

        if (input) {
            input.addEventListener("input", () => {
                clearTimeout(searchDebounce);
                searchDebounce = setTimeout(runFindInDocument, 120);
            });
            input.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    if (!matches.length) runFindInDocument();
                    else goToMatch(currentIdx + (e.shiftKey ? -1 : 1));
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    closeFindBar();
                }
            });
        }
        if (caseBtn) {
            caseBtn.addEventListener("click", () => {
                caseSensitive = !caseSensitive;
                caseBtn.classList.toggle("is-active", caseSensitive);
                runFindInDocument();
            });
        }
        if (prevBtn) prevBtn.addEventListener("click", () => goToMatch(currentIdx - 1));
        if (nextBtn) nextBtn.addEventListener("click", () => goToMatch(currentIdx + 1));
        if (hlBtn) hlBtn.addEventListener("click", () => applyBatchToAllMatches("highlight"));
        if (redBtn) redBtn.addEventListener("click", () => applyBatchToAllMatches("redact"));
        if (closeBtn) closeBtn.addEventListener("click", closeFindBar);

        updateFindCountUI();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", wireFindBar);
    } else {
        wireFindBar();
    }

    global.openFindBar = openFindBar;
    global.closeFindBar = closeFindBar;
    global.runFindInDocument = runFindInDocument;
})(typeof window !== "undefined" ? window : globalThis);
