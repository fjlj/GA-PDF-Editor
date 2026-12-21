// ==========================================
// form-detect.js: OFFLINE SCANNED FORM FIELD AUTO-DETECTOR
// Analyzes pageCanvas pixels at 1x CSS resolution to detect:
//   1) Large hollow multiline boxes
//   2) Hollow square & circle checkboxes (+ bracketed [ ] checkboxes)
//   3) Horizontal underline text fields (with empty writing space above)
// ==========================================

(function () {
    const yieldToMain = () => new Promise((r) => setTimeout(r, 10));

    /**
     * Downsample RGBA imageData (srcW x srcH) into a 1x CSS pixel binary ink mask (W x H).
     * Uses cell-average luminance across opaque pixels to avoid anti-aliased fringe dilation.
     */
    function buildInkMask(rgba, srcW, srcH, cssW, cssH) {
        const W = Math.max(1, Math.round(cssW));
        const H = Math.max(1, Math.round(cssH));
        const mask = new Uint8Array(W * H);
        const chromaMask = new Uint8Array(W * H);
        const scaleX = srcW / W;
        const scaleY = srcH / H;

        for (let y = 0; y < H; y++) {
            const sy0 = Math.min(srcH - 1, Math.floor(y * scaleY));
            const sy1 = Math.min(srcH - 1, Math.max(sy0, Math.floor((y + 1) * scaleY) - 1));
            for (let x = 0; x < W; x++) {
                const sx0 = Math.min(srcW - 1, Math.floor(x * scaleX));
                const sx1 = Math.min(srcW - 1, Math.max(sx0, Math.floor((x + 1) * scaleX) - 1));

                let rSum = 0;
                let gSum = 0;
                let bSum = 0;
                let opaqueCount = 0;
                for (let sy = sy0; sy <= sy1; sy++) {
                    const rowOff = sy * srcW;
                    for (let sx = sx0; sx <= sx1; sx++) {
                        const idx = (rowOff + sx) * 4;
                        const a = rgba[idx + 3];
                        if (a < 20) continue;
                        rSum += rgba[idx];
                        gSum += rgba[idx + 1];
                        bSum += rgba[idx + 2];
                        opaqueCount++;
                    }
                }
                if (opaqueCount > 0) {
                    const avgR = rSum / opaqueCount;
                    const avgG = gSum / opaqueCount;
                    const avgB = bSum / opaqueCount;
                    const avgLum = (avgR + avgG + avgB) / 3;
                    if (avgLum < 226) {
                        mask[y * W + x] = 1;
                        const maxC = Math.max(avgR, avgG, avgB);
                        const minC = Math.min(avgR, avgG, avgB);
                        if ((maxC - minC) > 40) {
                            chromaMask[y * W + x] = 1;
                        }
                    }
                }
            }
        }
        return { mask, chromaMask, W, H };
    }

    function rectOverlapRatio(a, b) {
        const ix0 = Math.max(a.x, b.x);
        const iy0 = Math.max(a.y, b.y);
        const ix1 = Math.min(a.x + a.w, b.x + b.w);
        const iy1 = Math.min(a.y + a.h, b.y + b.h);
        if (ix1 <= ix0 || iy1 <= iy0) return 0;
        const inter = (ix1 - ix0) * (iy1 - iy0);
        const minArea = Math.max(1, Math.min(a.w * a.h, b.w * b.h));
        return inter / minArea;
    }

    function regionWhiteRatio(mask, W, H, x0, y0, x1, y1) {
        const cx0 = Math.max(0, Math.floor(x0));
        const cy0 = Math.max(0, Math.floor(y0));
        const cx1 = Math.min(W - 1, Math.floor(x1));
        const cy1 = Math.min(H - 1, Math.floor(y1));
        if (cx1 < cx0 || cy1 < cy0) return 1;
        let total = 0;
        let white = 0;
        for (let y = cy0; y <= cy1; y++) {
            const off = y * W;
            for (let x = cx0; x <= cx1; x++) {
                total++;
                if (mask[off + x] === 0) white++;
            }
        }
        return total > 0 ? (white / total) : 1;
    }

    /**
     * Find horizontal ink segments across all rows, merging vertically adjacent rows (dy <= 3).
     */
    function findHorizontalRuns(mask, W, H, minLen) {
        const raw = [];
        for (let y = 0; y < H; y++) {
            const off = y * W;
            let x = 0;
            while (x < W) {
                if (mask[off + x] === 0) { x++; continue; }
                const startX = x;
                let endX = x;
                let inkCount = 0;
                let gap = 0;
                while (x < W) {
                    if (mask[off + x] === 1) {
                        inkCount++;
                        endX = x;
                        gap = 0;
                    } else {
                        gap++;
                        if (gap > 2) break;
                    }
                    x++;
                }
                const len = endX - startX + 1;
                if (len >= minLen && (inkCount / len) >= 0.72) {
                    raw.push({ y, x0: startX, x1: endX });
                }
            }
        }

        // Merge vertically adjacent runs with similar horizontal span
        const merged = [];
        for (const r of raw) {
            let matched = false;
            for (let i = merged.length - 1; i >= 0; i--) {
                const m = merged[i];
                if (r.y - m.yEnd > 3) break;
                const ov = Math.min(r.x1, m.x1) - Math.max(r.x0, m.x0);
                if (ov >= Math.min(r.x1 - r.x0, m.x1 - m.x0) * 0.6 && Math.abs(r.x0 - m.x0) <= 10 && Math.abs(r.x1 - m.x1) <= 10) {
                    m.yEnd = r.y;
                    m.x0 = Math.min(m.x0, r.x0);
                    m.x1 = Math.max(m.x1, r.x1);
                    matched = true;
                    break;
                }
            }
            if (!matched) {
                merged.push({ yStart: r.y, yEnd: r.y, y: r.y, x0: r.x0, x1: r.x1 });
            }
        }
        return merged;
    }

    /**
     * Detector 1: Large hollow multiline boxes.
     */
    function detectMultilineBoxes(mask, W, H) {
        const runs = findHorizontalRuns(mask, W, H, 100);
        const boxes = [];
        const minH = 38;
        const maxH = Math.round(H * 0.45);

        for (let i = 0; i < runs.length; i++) {
            const top = runs[i];
            for (let j = i + 1; j < runs.length; j++) {
                const bot = runs[j];
                const dy = bot.yStart - top.yEnd;
                if (dy < minH) continue;
                if (dy > maxH) break;

                const x0 = Math.max(top.x0, bot.x0);
                const x1 = Math.min(top.x1, bot.x1);
                if (x1 - x0 < 110) continue;

                // Check left and right vertical border coverage
                const checkVert = (vx) => {
                    let hits = 0;
                    const total = bot.yStart - top.yEnd + 1;
                    for (let y = top.yEnd; y <= bot.yStart; y++) {
                        let found = false;
                        for (let dx = -2; dx <= 2; dx++) {
                            const px = vx + dx;
                            if (px >= 0 && px < W && mask[y * W + px] === 1) {
                                found = true;
                                break;
                            }
                        }
                        if (found) hits++;
                    }
                    return total > 0 ? (hits / total) : 0;
                };

                if (checkVert(x0) < 0.6 || checkVert(x1) < 0.6) continue;

                // Interior must be mostly blank
                const interiorWhite = regionWhiteRatio(mask, W, H, x0 + 6, top.yEnd + 6, x1 - 6, bot.yStart - 6);
                if (interiorWhite < 0.96) continue;

                boxes.push({
                    type: "text",
                    multiline: true,
                    x: x0 + 3,
                    y: top.yEnd + 3,
                    w: (x1 - x0) - 6,
                    h: (bot.yStart - top.yEnd) - 6,
                    borderTopY: top.yStart,
                    borderBotY: bot.yEnd,
                    borderX0: x0,
                    borderX1: x1
                });
                break; // pair top with nearest valid bottom
            }
        }
        return boxes;
    }

    /**
     * Detector 2: Hollow square & circle checkboxes (+ bracketed [ ] checkboxes).
     */
    function detectCheckboxes(mask, W, H, chromaMask) {
        const visited = new Uint8Array(W * H);
        const queue = new Int32Array(W * H);
        const boxes = [];

        const isColoredRegion = (x0, y0, x1, y1) => {
            if (!chromaMask) return false;
            const cx0 = Math.max(0, Math.floor(x0));
            const cy0 = Math.max(0, Math.floor(y0));
            const cx1 = Math.min(W - 1, Math.floor(x1));
            const cy1 = Math.min(H - 1, Math.floor(y1));
            let inkPx = 0;
            let chromaPx = 0;
            for (let py = cy0; py <= cy1; py++) {
                const off = py * W;
                for (let px = cx0; px <= cx1; px++) {
                    if (mask[off + px] === 1) {
                        inkPx++;
                        if (chromaMask[off + px] === 1) chromaPx++;
                    }
                }
            }
            return inkPx > 0 && (chromaPx / inkPx) >= 0.45;
        };

        const hasInkBand = (x0, y0, x1, y1) => {
            const cx0 = Math.max(0, Math.floor(x0));
            const cy0 = Math.max(0, Math.floor(y0));
            const cx1 = Math.min(W - 1, Math.floor(x1));
            const cy1 = Math.min(H - 1, Math.floor(y1));
            for (let y = cy0; y <= cy1; y++) {
                const off = y * W;
                for (let x = cx0; x <= cx1; x++) {
                    if (mask[off + x] === 1) return true;
                }
            }
            return false;
        };

        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const startIdx = y * W + x;
                if (mask[startIdx] === 0 || visited[startIdx]) continue;

                let head = 0;
                let tail = 0;
                queue[tail++] = startIdx;
                visited[startIdx] = 1;

                let minX = x, maxX = x, minY = y, maxY = y;
                let area = 0;

                while (head < tail) {
                    const idx = queue[head++];
                    const cy = (idx / W) | 0;
                    const cx = idx - cy * W;
                    area++;
                    if (cx < minX) minX = cx;
                    if (cx > maxX) maxX = cx;
                    if (cy < minY) minY = cy;
                    if (cy > maxY) maxY = cy;

                    if (cx + 1 < W && mask[idx + 1] && !visited[idx + 1]) { visited[idx + 1] = 1; queue[tail++] = idx + 1; }
                    if (cx - 1 >= 0 && mask[idx - 1] && !visited[idx - 1]) { visited[idx - 1] = 1; queue[tail++] = idx - 1; }
                    if (cy + 1 < H && mask[idx + W] && !visited[idx + W]) { visited[idx + W] = 1; queue[tail++] = idx + W; }
                    if (cy - 1 >= 0 && mask[idx - W] && !visited[idx - W]) { visited[idx - W] = 1; queue[tail++] = idx - W; }
                }

                const bw = maxX - minX + 1;
                const bh = maxY - minY + 1;
                if (bw < 8 || bw > 34 || bh < 8 || bh > 34) continue;
                const aspect = bw / bh;
                if (aspect < 0.72 || aspect > 1.38) continue;

                const fillRatio = area / (bw * bh);
                const maxFill = (bw <= 13 && bh <= 13) ? 0.74 : 0.68;
                if (fillRatio < 0.09 || fillRatio > maxFill) continue;

                // Hollow center check (inner 44% must be mostly white; relaxed for tiny 8-12px circles)
                const ix0 = minX + Math.max(2, Math.round(bw * 0.28));
                const iy0 = minY + Math.max(2, Math.round(bh * 0.28));
                const ix1 = maxX - Math.max(2, Math.round(bw * 0.28));
                const iy1 = maxY - Math.max(2, Math.round(bh * 0.28));
                const minInnerWhite = (bw <= 12 || bh <= 12) ? 0.65 : 0.85;
                if (regionWhiteRatio(mask, W, H, ix0, iy0, ix1, iy1) < minInnerWhite) continue;

                // All 4 perimeter sides must have ink
                const midX0 = minX + Math.floor(bw * 0.25);
                const midX1 = maxX - Math.floor(bw * 0.25);
                const midY0 = minY + Math.floor(bh * 0.25);
                const midY1 = maxY - Math.floor(bh * 0.25);
                if (!hasInkBand(midX0, minY, midX1, minY + 2)) continue;
                if (!hasInkBand(midX0, maxY - 2, midX1, maxY)) continue;
                if (!hasInkBand(minX, midY0, minX + 2, midY1)) continue;
                if (!hasInkBand(maxX - 2, midY0, maxX, midY1)) continue;

                // Classify hollow circles by checking if at least 3 of the 4 bounding corners are white
                const cornerWhiteCount =
                    (mask[minY * W + minX] === 0 ? 1 : 0) +
                    (mask[minY * W + maxX] === 0 ? 1 : 0) +
                    (mask[maxY * W + minX] === 0 ? 1 : 0) +
                    (mask[maxY * W + maxX] === 0 ? 1 : 0);
                const isCircle = cornerWhiteCount >= 3;

                // Reject letters like 'O' tightly packed inside a word (at any size for circles), or small leading letters like 'D' in 'Date'
                const tightLeft = hasInkBand(minX - 2, midY0, minX - 1, midY1);
                const tightRight = hasInkBand(maxX + 1, midY0, maxX + 2, midY1);
                if ((isCircle || (bw <= 14 && bh <= 14)) && tightLeft && tightRight) continue;
                if (bw <= 13 && bh <= 13 && tightRight) continue;
                if (isColoredRegion(minX, minY, maxX, maxY)) continue;

                boxes.push({
                    type: "checkbox",
                    isCircle,
                    x: minX,
                    y: minY,
                    w: bw,
                    h: bh
                });
            }
        }

        // Also detect bracketed/faded checkboxes [ ] (two vertical bars 10..24px apart with empty interior)
        const vBars = [];
        for (let x = 0; x < W; x++) {
            let y = 0;
            while (y < H) {
                if (mask[y * W + x] === 0) { y++; continue; }
                const sy = y;
                while (y < H && mask[y * W + x] === 1) y++;
                const len = y - sy;
                if (len >= 10 && len <= 34) {
                    vBars.push({ x, y0: sy, y1: y - 1, h: len });
                }
            }
        }
        // Group adjacent x columns into single vertical bars
        const mergedBars = [];
        vBars.sort((a, b) => a.x - b.x || a.y0 - b.y0);
        for (const b of vBars) {
            const prev = mergedBars.find((m) => Math.abs(m.x1 - b.x) <= 2 && Math.abs(m.y0 - b.y0) <= 3 && Math.abs(m.y1 - b.y1) <= 3);
            if (prev) {
                prev.x1 = Math.max(prev.x1, b.x);
                prev.y0 = Math.min(prev.y0, b.y0);
                prev.y1 = Math.max(prev.y1, b.y1);
                prev.h = prev.y1 - prev.y0 + 1;
            } else {
                mergedBars.push({ x0: b.x, x1: b.x, y0: b.y0, y1: b.y1, h: b.h });
            }
        }

        for (let i = 0; i < mergedBars.length; i++) {
            const left = mergedBars[i];
            if (left.x1 - left.x0 > 5) continue;
            for (let j = i + 1; j < mergedBars.length; j++) {
                const right = mergedBars[j];
                if (right.x1 - right.x0 > 5) continue;
                const gapW = right.x0 - left.x1 - 1;
                if (gapW < 8) continue;
                if (gapW > 32) break;
                if (Math.abs(left.y0 - right.y0) > 3 || Math.abs(left.y1 - right.y1) > 3) continue;
                const bh = Math.max(left.h, right.h);
                const bw = right.x1 - left.x0 + 1;
                if (bw < 10 || bw > 36) continue;

                const whiteInt = regionWhiteRatio(mask, W, H, left.x1 + 2, Math.max(left.y0, right.y0) + 2, right.x0 - 2, Math.min(left.y1, right.y1) - 2);
                if (whiteInt < 0.90) continue;

                const yTop = Math.max(left.y0, right.y0);
                const yBot = Math.min(left.y1, right.y1);
                const midY0 = yTop + Math.floor(bh * 0.25);
                const midY1 = yBot - Math.floor(bh * 0.25);
                const tightLeft = hasInkBand(left.x0 - 2, midY0, left.x0 - 1, midY1);
                const tightRight = hasInkBand(right.x1 + 1, midY0, right.x1 + 2, midY1);
                if (bw <= 14 && bh <= 14 && tightLeft && tightRight) continue;
                if (bw <= 13 && bh <= 13 && tightRight) continue;
                if (isColoredRegion(left.x0, yTop, right.x1, yBot)) continue;

                const cand = {
                    type: "checkbox",
                    x: left.x0,
                    y: Math.min(left.y0, right.y0),
                    w: bw,
                    h: bh
                };
                if (!boxes.some((ex) => rectOverlapRatio(ex, cand) > 0.3)) {
                    boxes.push(cand);
                }
                break;
            }
        }

        return boxes;
    }

    /**
     * Detector 3: Horizontal underline text fields.
     * Splits long table/grid rules wherever text or vertical dividers sit in the writing zone above.
     */
    function detectUnderlineFields(mask, W, H, multilineBoxes) {
        const runs = findHorizontalRuns(mask, W, H, 45);
        const fields = [];
        const minSegW = 45;

        for (const run of runs) {
            if (run.yStart < 24 || run.yStart > H - 16) continue;
            if ((run.yEnd - run.yStart) > 5) continue; // too thick to be a normal form line

            // Skip lines that are the top or bottom border of an already-detected multiline box
            const isBoxBorder = (multilineBoxes || []).some((mb) => {
                const nearTop = Math.abs(run.yStart - mb.borderTopY) <= 4;
                const nearBot = Math.abs(run.yStart - mb.borderBotY) <= 4;
                const xOv = Math.min(run.x1, mb.borderX1) - Math.max(run.x0, mb.borderX0);
                return (nearTop || nearBot) && xOv > 40;
            });
            if (isBoxBorder) continue;

            // Scan writing band directly above the line [yStart - 17, yStart - 3]
            const bandY0 = Math.max(0, run.yStart - 17);
            const bandY1 = Math.max(0, run.yStart - 3);
            if (bandY1 <= bandY0) continue;

            // Fast-path for mostly-blank lines with thin separators (e.g., date slashes "  /  /  ")
            const runW = run.x1 - run.x0 + 1;
            if (runW >= 55) {
                const bandWhite = regionWhiteRatio(mask, W, H, run.x0 + 2, bandY0, run.x1 - 2, bandY1);
                let maxDirtyStreak = 0;
                let curDirtyStreak = 0;
                for (let x = run.x0; x <= run.x1; x++) {
                    let hasInk = false;
                    for (let y = bandY0; y <= bandY1; y++) {
                        if (mask[y * W + x] === 1) {
                            hasInk = true;
                            break;
                        }
                    }
                    if (hasInk) {
                        curDirtyStreak++;
                        if (curDirtyStreak > maxDirtyStreak) maxDirtyStreak = curDirtyStreak;
                    } else {
                        curDirtyStreak = 0;
                    }
                }
                if (bandWhite >= 0.90 && maxDirtyStreak <= 10) {
                    fields.push({
                        type: "text",
                        multiline: false,
                        x: run.x0 + 2,
                        y: Math.max(0, run.yStart - 20),
                        w: runW - 4,
                        h: 19,
                        lineY: run.yStart
                    });
                    continue;
                }
            }

            let segStart = null;
            let dirtyStreak = 0;

            const flushSegment = (segEnd) => {
                if (segStart === null) return;
                const sw = segEnd - segStart + 1;
                if (sw >= minSegW) {
                    const white = regionWhiteRatio(mask, W, H, segStart + 2, bandY0, segEnd - 2, bandY1);
                    if (white >= 0.95) {
                        fields.push({
                            type: "text",
                            multiline: false,
                            x: segStart + 2,
                            y: Math.max(0, run.yStart - 20),
                            w: sw - 4,
                            h: 19,
                            lineY: run.yStart
                        });
                    }
                }
                segStart = null;
                dirtyStreak = 0;
            };

            for (let x = run.x0; x <= run.x1; x++) {
                let colInk = 0;
                for (let y = bandY0; y <= bandY1; y++) {
                    if (mask[y * W + x] === 1) colInk++;
                }
                if (colInk === 0) {
                    if (segStart === null) segStart = x;
                    dirtyStreak = 0;
                } else {
                    dirtyStreak++;
                    if (dirtyStreak >= 2 && segStart !== null) {
                        flushSegment(x - dirtyStreak);
                    }
                }
            }
            flushSegment(run.x1);
        }

        return fields;
    }

    function dedupeCandidates(candidates, existingRects) {
        const accepted = [];
        const existing = existingRects || [];
        // Priority: checkbox > multiline > underline
        const priority = (c) => (c.type === "checkbox" ? 3 : (c.multiline ? 2 : 1));
        const sorted = candidates.slice().sort((a, b) => priority(b) - priority(a));

        for (const c of sorted) {
            if (c.w < 8 || c.h < 8) continue;
            if (existing.some((ex) => rectOverlapRatio(ex, c) > 0.35)) continue;
            if (accepted.some((ac) => rectOverlapRatio(ac, c) > 0.35)) continue;
            accepted.push(c);
        }
        return accepted;
    }

    function groupCirclesIntoRadios(candidates) {
        const circles = candidates.filter((c) => c.type === "checkbox" && c.isCircle);
        if (circles.length < 2) return candidates;

        // Cluster circles into horizontal rows
        const sortedByY = circles.slice().sort((a, b) => (a.y + a.h * 0.5) - (b.y + b.h * 0.5));
        const rows = [];
        for (const c of sortedByY) {
            const cy = c.y + c.h * 0.5;
            const row = rows.find((r) => Math.abs(r.avgY - cy) <= 8);
            if (row) {
                row.items.push(c);
                row.avgY = row.items.reduce((s, it) => s + it.y + it.h * 0.5, 0) / row.items.length;
            } else {
                rows.push({ avgY: cy, items: [c] });
            }
        }

        let groupIdx = 0;
        for (const row of rows) {
            if (row.items.length < 2) continue;
            row.items.sort((a, b) => a.x - b.x);

            // Split row items into groups whenever horizontal gap exceeds 110px
            const groups = [];
            let curGroup = [row.items[0]];
            for (let i = 1; i < row.items.length; i++) {
                const prev = row.items[i - 1];
                const curr = row.items[i];
                const gap = curr.x - (prev.x + prev.w);
                if (gap <= 110 && Math.abs(curr.w - prev.w) <= 4 && Math.abs(curr.h - prev.h) <= 4) {
                    curGroup.push(curr);
                } else {
                    groups.push(curGroup);
                    curGroup = [curr];
                }
            }
            groups.push(curGroup);

            for (const grp of groups) {
                if (grp.length < 2 || grp.length > 4) continue;
                groupIdx++;
                const radioGroupId = `rg_${groupIdx}`;
                for (let k = 0; k < grp.length; k++) {
                    grp[k].type = "radio";
                    grp[k].radioGroupId = radioGroupId;
                    grp[k].optionValue = `opt_${k + 1}`;
                }
            }
        }

        return candidates;
    }

    function inferFieldNameFromTextLayer(cand, textItems) {
        if (!textItems || !textItems.length) return null;
        let best = null;
        let bestScore = Infinity;

        for (const t of textItems) {
            if (cand.type === "checkbox") {
                // Label immediately to the left on roughly the same baseline
                const dy = Math.abs((t.y + t.h / 2) - (cand.y + cand.h / 2));
                const dx = cand.x - (t.x + t.w);
                if (dy <= 14 && dx >= -4 && dx <= 110) {
                    const score = dx + dy * 2;
                    if (score < bestScore) { bestScore = score; best = t.text; }
                }
            } else {
                // Underline: label directly below the line, or immediately to the left
                const lineY = cand.lineY || (cand.y + cand.h);
                const belowDy = t.y - lineY;
                const xOverlap = Math.min(cand.x + cand.w, t.x + t.w) - Math.max(cand.x, t.x);
                if (belowDy >= 0 && belowDy <= 18 && xOverlap > 10) {
                    const score = belowDy;
                    if (score < bestScore) { bestScore = score; best = t.text; }
                } else {
                    const dy = Math.abs((t.y + t.h / 2) - (cand.y + cand.h / 2));
                    const dx = cand.x - (t.x + t.w);
                    if (dy <= 12 && dx >= -2 && dx <= 90) {
                        const score = dx + 10;
                        if (score < bestScore) { bestScore = score; best = t.text; }
                    }
                }
            }
        }
        return best;
    }

    function collectTextLayerBoxes(container) {
        const out = [];
        if (!container) return out;
        const cRect = container.getBoundingClientRect();
        if (!cRect || cRect.width <= 0 || cRect.height <= 0) return out;
        const zoom = window.currentZoom || 1;
        container.querySelectorAll(".textLayer span").forEach((sp) => {
            const text = (sp.textContent || "").replace(/\u200B/g, "").trim();
            if (!text) return;
            const r = sp.getBoundingClientRect();
            if (!r || r.width <= 0 || r.height <= 0) return;
            out.push({
                x: (r.left - cRect.left) / zoom,
                y: (r.top - cRect.top) / zoom,
                w: r.width / zoom,
                h: r.height / zoom,
                text
            });
        });
        return out;
    }

    function detectFieldsOnPageWrapper(wrapper) {
        const container = wrapper ? wrapper.querySelector(".pageContainer") : null;
        const canvas = container ? container.querySelector(".pageCanvas") : null;
        if (!container || !canvas || !canvas.width || !canvas.height) return [];

        const cssW = parseFloat(wrapper.dataset.baseWidth) || parseFloat(container.style.width) || canvas.width;
        const cssH = parseFloat(wrapper.dataset.baseHeight) || parseFloat(container.style.height) || canvas.height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return [];

        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const { mask, chromaMask, W, H } = buildInkMask(imgData.data, canvas.width, canvas.height, cssW, cssH);

        const multiline = detectMultilineBoxes(mask, W, H);
        const checkboxes = detectCheckboxes(mask, W, H, chromaMask);
        const underlines = detectUnderlineFields(mask, W, H, multiline);

        const existingRects = [];
        container.querySelectorAll(".formFieldOverlay").forEach((el) => {
            existingRects.push({
                x: parseFloat(el.style.left) || 0,
                y: parseFloat(el.style.top) || 0,
                w: parseFloat(el.style.width) || 20,
                h: parseFloat(el.style.height) || 20
            });
        });

        const deduped = dedupeCandidates([...checkboxes, ...multiline, ...underlines], existingRects);
        return groupCirclesIntoRadios(deduped);
    }

    function getCurrentVisiblePageWrapper(viewer) {
        const wrappers = Array.from(viewer.querySelectorAll(".pageWrapper"));
        if (!wrappers.length) return null;
        const vRect = viewer.getBoundingClientRect();
        const targetY = vRect.top + vRect.height / 3;
        let best = wrappers[0];
        let minDiff = Infinity;
        for (const w of wrappers) {
            const r = w.getBoundingClientRect();
            const d = Math.abs((r.top + r.height / 3) - targetY);
            if (d < minDiff) { minDiff = d; best = w; }
        }
        return best;
    }

    window.runAutoDetectFormFields = async function () {
        if (window.isAppBusy && window.isAppBusy()) {
            return window.customAlert("Please wait for the current operation to finish first.", "⏳ Still working");
        }
        if (typeof window.createFormFieldOverlay !== "function") {
            return window.customAlert("Form field designer is not loaded.");
        }

        const viewer = (typeof window.getActiveViewer === "function" && window.getActiveViewer())
            || (window.APP && APP.DOM && APP.DOM.viewer)
            || document.getElementById("viewer");
        if (!viewer) return;

        const allWrappers = Array.from(viewer.querySelectorAll(".pageWrapper"));
        if (!allWrappers.length) {
            return window.customAlert("Open a PDF first, then run Auto-detect Form Fields.");
        }

        let targetWrappers = allWrappers;
        if (allWrappers.length > 1 && typeof window.customConfirm === "function") {
            const scanAll = await window.customConfirm(
                `This document has ${allWrappers.length} pages. Scan all pages for form fields, or only the current page?`,
                "✨ Auto-detect Form Fields",
                { yesLabel: "All pages", noLabel: "Current page" }
            );
            if (!scanAll) {
                const cur = getCurrentVisiblePageWrapper(viewer);
                targetWrappers = cur ? [cur] : [allWrappers[0]];
            }
        }

        const createdSteps = [];
        let textCount = 0;
        let checkCount = 0;
        let radioCount = 0;
        let multiCount = 0;

        try {
            if (typeof window.showLoading === "function") {
                window.showLoading("Scanning page(s) for form fields…");
            }
            await yieldToMain();

            const usedNames = new Set(
                Array.from(viewer.querySelectorAll(".formFieldOverlay"))
                    .map((el) => el.dataset.fieldName)
                    .filter(Boolean)
            );

            const makeUniqueName = (raw, type) => {
                let base = raw && typeof window.sanitizeFormFieldName === "function"
                    ? window.sanitizeFormFieldName(raw)
                    : null;
                if (!base) {
                    base = typeof window.generateFormFieldName === "function"
                        ? window.generateFormFieldName(type)
                        : `${type}_1`;
                }
                let name = base;
                let n = 2;
                while (usedNames.has(name)) {
                    name = `${base}_${n++}`;
                }
                usedNames.add(name);
                return name;
            };

            for (let i = 0; i < targetWrappers.length; i++) {
                if (typeof window.showLoading === "function") {
                    window.showLoading(`Detecting form fields (page ${i + 1} of ${targetWrappers.length})…`);
                }
                await yieldToMain();

                const wrapper = targetWrappers[i];
                const container = wrapper.querySelector(".pageContainer");
                if (!container) continue;

                const candidates = detectFieldsOnPageWrapper(wrapper);
                if (!candidates.length) continue;

                const textItems = collectTextLayerBoxes(container);
                const radioGroupNames = new Map();

                for (const c of candidates) {
                    let fieldName;
                    if (c.type === "radio" && c.radioGroupId) {
                        if (radioGroupNames.has(c.radioGroupId)) {
                            fieldName = radioGroupNames.get(c.radioGroupId);
                        } else {
                            const guessedLabel = inferFieldNameFromTextLayer(c, textItems);
                            fieldName = makeUniqueName(guessedLabel, "radio");
                            radioGroupNames.set(c.radioGroupId, fieldName);
                        }
                    } else {
                        const guessedLabel = inferFieldNameFromTextLayer(c, textItems);
                        fieldName = makeUniqueName(guessedLabel, c.type);
                    }
                    const el = window.createFormFieldOverlay(container, {
                        type: c.type,
                        multiline: !!c.multiline,
                        fieldName,
                        optionValue: c.optionValue,
                        x: Math.round(c.x),
                        y: Math.round(c.y),
                        w: Math.round(c.w),
                        h: Math.round(c.h),
                        fontSize: (c.type === "checkbox" || c.type === "radio") ? 12 : Math.max(9, Math.min(13, Math.round(c.h * 0.65))),
                        activate: false,
                        pushHistory: false
                    });
                    if (el) {
                        if (c.type === "checkbox") checkCount++;
                        else if (c.type === "radio") radioCount++;
                        else if (c.multiline) multiCount++;
                        else textCount++;

                        if (window.GaProcessor && window.GaProcessor.build) {
                            createdSteps.push(
                                window.GaProcessor.build.createNode(el, `Auto-detect ${c.type}`)
                            );
                        }
                    }
                }
            }

            if (createdSteps.length > 0 && window.GaProcessor) {
                window.GaProcessor.commit(
                    window.GaProcessor.build.compound(
                        createdSteps,
                        `Auto-detect ${createdSteps.length} form field(s)`
                    )
                );
            }
        } finally {
            if (typeof window.hideLoading === "function") window.hideLoading();
        }

        const total = textCount + checkCount + radioCount + multiCount;
        if (typeof window.customAlert === "function") {
            if (total === 0) {
                await window.customAlert(
                    "No obvious blank lines, checkboxes, or boxes were detected on the scanned page(s).",
                    "✨ Auto-detect Form Fields"
                );
            } else {
                const parts = [];
                if (textCount) parts.push(`${textCount} text field(s)`);
                if (checkCount) parts.push(`${checkCount} checkbox(es)`);
                if (radioCount) parts.push(`${radioCount} radio button(s)`);
                if (multiCount) parts.push(`${multiCount} multiline box(es)`);
                await window.customAlert(
                    `Created ${parts.join(", ")}.\n\nReview or adjust them in Form mode, or press Ctrl+Z to undo all.`,
                    "✨ Auto-detect Complete"
                );
            }
        }
    };

    window.__gaFormDetectHelpers = {
        buildInkMask,
        detectMultilineBoxes,
        detectCheckboxes,
        detectUnderlineFields,
        dedupeCandidates,
        groupCirclesIntoRadios
    };
})();
