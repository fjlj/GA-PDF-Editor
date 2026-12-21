// ==========================================
// pdf-optimize.js: CLIENT-SIDE PDF FILE SIZE REDUCER
// 1) In-place embedded /Image downsampling & JPEG recompression (keeps vector text & forms sharp)
// 2) pdf-lib object stream packing + QPDF lossless flate/resource optimization
// ==========================================

(function () {
    const PRESETS = {
        balanced:     { label: "Balanced",      maxDim: 1600, quality: 0.72, recompressImages: true },
        compact:      { label: "Compact",       maxDim: 1200, quality: 0.55, recompressImages: true },
        ultracompact: { label: "Ultra-Compact", maxDim: 950,  quality: 0.42, recompressImages: true },
        high:         { label: "High",          maxDim: 2000, quality: 0.85, recompressImages: true },
        lossless:     { label: "Lossless",      maxDim: 0,    quality: 1.0,  recompressImages: false }
    };

    function formatBytes(bytes) {
        const n = Number(bytes) || 0;
        if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + " MB";
        if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
        return n + " B";
    }

    async function decodeJpegToCanvas(jpegBytes, maxDim, grayscale) {
        const blob = new Blob([jpegBytes], { type: "image/jpeg" });
        let bmp = null;
        let img = null;
        let objUrl = null;
        try {
            let srcW, srcH, source;
            if (typeof createImageBitmap === "function") {
                bmp = await createImageBitmap(blob);
                srcW = bmp.width;
                srcH = bmp.height;
                source = bmp;
            } else {
                objUrl = URL.createObjectURL(blob);
                img = await new Promise((resolve, reject) => {
                    const el = new Image();
                    el.onload = () => resolve(el);
                    el.onerror = () => reject(new Error("Image decode failed"));
                    el.src = objUrl;
                });
                srcW = img.naturalWidth || img.width;
                srcH = img.naturalHeight || img.height;
                source = img;
            }
            if (!srcW || !srcH) return null;

            let dstW = srcW;
            let dstH = srcH;
            if (maxDim > 0 && Math.max(srcW, srcH) > maxDim) {
                const scale = maxDim / Math.max(srcW, srcH);
                dstW = Math.max(1, Math.round(srcW * scale));
                dstH = Math.max(1, Math.round(srcH * scale));
            }

            const canvas = document.createElement("canvas");
            canvas.width = dstW;
            canvas.height = dstH;
            const ctx = canvas.getContext("2d", { alpha: false });
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, dstW, dstH);
            if (grayscale) {
                ctx.filter = "grayscale(100%)";
            }
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(source, 0, 0, dstW, dstH);
            return { canvas, width: dstW, height: dstH };
        } finally {
            if (bmp && typeof bmp.close === "function") bmp.close();
            if (objUrl) URL.revokeObjectURL(objUrl);
        }
    }

    async function deflateBytes(raw) {
        if (typeof CompressionStream !== "function") return null;
        try {
            const cs = new CompressionStream("deflate");
            const writer = cs.writable.getWriter();
            writer.write(raw);
            writer.close();
            const chunks = [];
            const reader = cs.readable.getReader();
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value) chunks.push(value);
            }
            const total = chunks.reduce((s, c) => s + c.length, 0);
            const out = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) {
                out.set(c, off);
                off += c.length;
            }
            return out;
        } catch (_) {
            return null;
        }
    }

    /**
     * Find tight bounding boxes around colored regions using a 32x32 tile grid + BFS clustering.
     * Returns { boxes: [{x0,y0,x1,y1}], colorAreaRatio } in canvas pixel coordinates.
     */
    function findColorPatchBoxes(canvas) {
        const w = canvas.width;
        const h = canvas.height;
        const tile = 32;
        const cols = Math.ceil(w / tile);
        const rows = Math.ceil(h / tile);
        const grid = new Uint8Array(cols * rows);

        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const data = ctx.getImageData(0, 0, w, h).data;

        // Sample every 2nd pixel in X and Y for speed (~1-2ms per page)
        let colorTiles = 0;
        for (let ty = 0; ty < rows; ty++) {
            const yStart = ty * tile;
            const yEnd = Math.min(h, yStart + tile);
            for (let tx = 0; tx < cols; tx++) {
                const xStart = tx * tile;
                const xEnd = Math.min(w, xStart + tile);
                let found = false;
                for (let y = yStart; y < yEnd && !found; y += 2) {
                    const rowOff = y * w * 4;
                    for (let x = xStart; x < xEnd; x += 2) {
                        const p = rowOff + x * 4;
                        const r = data[p], g = data[p + 1], b = data[p + 2];
                        if (Math.abs(r - g) > 22 || Math.abs(g - b) > 22 || Math.abs(r - b) > 22) {
                            found = true;
                            break;
                        }
                    }
                }
                if (found) {
                    grid[ty * cols + tx] = 1;
                    colorTiles++;
                }
            }
        }

        const totalTiles = cols * rows;
        if (colorTiles === 0) return { boxes: [], colorAreaRatio: 0 };

        // Connected components (8-neighbor + 1-tile gap bridge) so nearby logo/text fragments merge cleanly
        const visited = new Uint8Array(cols * rows);
        const boxes = [];
        for (let ty = 0; ty < rows; ty++) {
            for (let tx = 0; tx < cols; tx++) {
                const idx = ty * cols + tx;
                if (!grid[idx] || visited[idx]) continue;
                visited[idx] = 1;
                const queue = [[tx, ty]];
                let minTx = tx, maxTx = tx, minTy = ty, maxTy = ty;

                while (queue.length) {
                    const [cx, cy] = queue.pop();
                    if (cx < minTx) minTx = cx;
                    if (cx > maxTx) maxTx = cx;
                    if (cy < minTy) minTy = cy;
                    if (cy > maxTy) maxTy = cy;

                    for (let dy = -1; dy <= 1; dy++) {
                        for (let dx = -1; dx <= 1; dx++) {
                            const nx = cx + dx, ny = cy + dy;
                            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
                            const nIdx = ny * cols + nx;
                            if (grid[nIdx] && !visited[nIdx]) {
                                visited[nIdx] = 1;
                                queue.push([nx, ny]);
                            }
                        }
                    }
                }

                // Pad by 8px for clean anti-aliased borders
                const x0 = Math.max(0, minTx * tile - 8);
                const y0 = Math.max(0, minTy * tile - 8);
                const x1 = Math.min(w, (maxTx + 1) * tile + 8);
                const y1 = Math.min(h, (maxTy + 1) * tile + 8);
                boxes.push({ x0, y0, x1, y1 });
            }
        }

        let boxArea = 0;
        for (const b of boxes) boxArea += (b.x1 - b.x0) * (b.y1 - b.y0);
        return {
            boxes,
            colorAreaRatio: (w * h) > 0 ? boxArea / (w * h) : 1
        };
    }

    /**
     * Map single-full-page image XObject refs -> their owning PDFPage (for Smart B&W + Color Patches).
     */
    function mapFullPageImageRefs(doc) {
        const { PDFName, PDFDict, PDFRef } = window.PDFLib;
        const map = new Map();
        const pages = doc.getPages();
        for (const page of pages) {
            try {
                // Skip rotated pages so media-box overlay math stays 100% exact
                const rot = page.getRotation ? (page.getRotation().angle % 360) : 0;
                if (rot !== 0) continue;

                const res = page.node.Resources();
                if (!res) continue;
                const xobjs = res.lookupMaybe(PDFName.of("XObject"), PDFDict);
                if (!xobjs) continue;

                const imgRefs = [];
                for (const [, val] of xobjs.entries()) {
                    if (!(val instanceof PDFRef)) continue;
                    const obj = doc.context.lookup(val);
                    if (obj && obj.dict && obj.dict.get(PDFName.of("Subtype"))?.toString() === "/Image") {
                        imgRefs.push({ ref: val, obj });
                    }
                }
                if (imgRefs.length !== 1) continue;

                const { ref, obj } = imgRefs[0];
                const iw = Number(obj.dict.get(PDFName.of("Width"))?.toString() || 0);
                const ih = Number(obj.dict.get(PDFName.of("Height"))?.toString() || 0);
                const { width: pw, height: ph } = page.getSize();
                if (!iw || !ih || !pw || !ph) continue;

                // Must match the page aspect ratio (within 6%) to be a full-page raster
                const imgAspect = iw / ih;
                const pageAspect = pw / ph;
                if (Math.abs(imgAspect - pageAspect) / pageAspect <= 0.06) {
                    const key = ref.toString();
                    if (!map.has(key)) map.set(key, page);
                    else map.set(key, null); // shared across multiple pages -> skip
                }
            } catch (_) { /* ignore */ }
        }
        return map;
    }

    /**
     * Inspect a canvas to classify it as:
     *  - hasColor: true if meaningful color pixels exist (keep full color)
     *  - isBilevelText: true if pure B&W high-contrast text (safe for crisp 1-bit Flate)
     */
    function analyzeCanvasColor(canvas) {
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const w = canvas.width;
        const h = canvas.height;
        const data = ctx.getImageData(0, 0, w, h).data;
        const totalPixels = w * h;
        const step = Math.max(1, Math.floor(totalPixels / 60000));

        let sampled = 0;
        let colorHits = 0;
        let midToneHits = 0;

        for (let idx = 0; idx < totalPixels; idx += step) {
            const p = idx * 4;
            const r = data[p];
            const g = data[p + 1];
            const b = data[p + 2];
            sampled++;
            if (Math.abs(r - g) > 14 || Math.abs(g - b) > 14 || Math.abs(r - b) > 14) {
                colorHits++;
            }
            const lum = (r * 77 + g * 150 + b * 29) >> 8;
            if (lum > 70 && lum < 210) {
                midToneHits++;
            }
        }

        const colorRatio = sampled > 0 ? colorHits / sampled : 0;
        const midRatio = sampled > 0 ? midToneHits / sampled : 0;
        return {
            hasColor: colorRatio > 0.0008,
            // Pure B&W text pages have very few mid-gray pixels (unlike grayscale photos/gradients)
            isBilevelText: colorRatio <= 0.0008 && midRatio < 0.08
        };
    }

    /**
     * Encode a B&W/grayscale text canvas as smooth 2-bit (4-level anti-aliased) DeviceGray Flate stream
     * (4 pixels per byte). Keeps serif text crisp & anti-aliased and preserves gray headers/footers
     * without jagged 1-bit thresholding artifacts.
     */
    async function encodeCanvasAs2BitFlate(canvas) {
        const w = canvas.width;
        const h = canvas.height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const data = ctx.getImageData(0, 0, w, h).data;
        const rowBytes = (w + 3) >> 2;
        const packed = new Uint8Array(rowBytes * h);

        for (let y = 0; y < h; y++) {
            const rowOff = y * rowBytes;
            const pixRow = y * w * 4;
            for (let x = 0; x < w; x++) {
                const p = pixRow + x * 4;
                const lum = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
                // 2-bit levels: 0=black (0..63), 1=dark gray (64..145), 2=light gray (146..220), 3=white (221..255)
                let q;
                if (lum >= 221) q = 3;
                else if (lum >= 146) q = 2;
                else if (lum >= 64) q = 1;
                else q = 0;
                packed[rowOff + (x >> 2)] |= (q << (6 - ((x & 3) << 1)));
            }
        }
        return await deflateBytes(packed);
    }

    async function inflateBytes(compressed) {
        if (typeof DecompressionStream !== "function") return null;
        try {
            const ds = new DecompressionStream("deflate");
            const writer = ds.writable.getWriter();
            writer.write(compressed);
            writer.close();
            const chunks = [];
            const reader = ds.readable.getReader();
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value) chunks.push(value);
            }
            const total = chunks.reduce((s, c) => s + c.length, 0);
            const out = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) {
                out.set(c, off);
                off += c.length;
            }
            return out;
        } catch (_) {
            return null;
        }
    }

    function resolveImageChannels(doc, csObj) {
        if (!csObj) return 0;
        const { PDFName, PDFArray, PDFRef } = window.PDFLib;
        let resolved = csObj;
        if (resolved instanceof PDFRef) {
            resolved = doc.context.lookup(resolved);
        }
        if (resolved instanceof PDFName) {
            const s = resolved.toString();
            if (s === "/DeviceRGB") return 3;
            if (s === "/DeviceGray") return 1;
            return 0;
        }
        if (resolved instanceof PDFArray && resolved.size() > 0) {
            const first = resolved.get(0)?.toString() || "";
            if (first === "/CalRGB") return 3;
            if (first === "/CalGray") return 1;
            if (first === "/ICCBased" && resolved.size() > 1) {
                const prof = doc.context.lookup(resolved.get(1));
                const nObj = prof && prof.dict && prof.dict.get(PDFName.of("N"));
                const n = nObj ? Number(nObj.toString()) : 0;
                if (n === 3 || n === 1) return n;
            }
        }
        return 0;
    }

    async function decodeFlateImageToCanvas(rawBytes, w, h, channels, maxDim, grayscale) {
        if (!channels || !w || !h) return null;

        const inflated = await inflateBytes(rawBytes);
        if (!inflated || inflated.length < w * h * channels) return null;

        const srcCanvas = document.createElement("canvas");
        srcCanvas.width = w;
        srcCanvas.height = h;
        const sctx = srcCanvas.getContext("2d");
        const imgData = sctx.createImageData(w, h);
        const dst = imgData.data;

        if (channels === 3) {
            for (let i = 0, p = 0; p < dst.length; i += 3, p += 4) {
                dst[p] = inflated[i];
                dst[p + 1] = inflated[i + 1];
                dst[p + 2] = inflated[i + 2];
                dst[p + 3] = 255;
            }
        } else {
            for (let i = 0, p = 0; p < dst.length; i++, p += 4) {
                const v = inflated[i];
                dst[p] = v;
                dst[p + 1] = v;
                dst[p + 2] = v;
                dst[p + 3] = 255;
            }
        }
        sctx.putImageData(imgData, 0, 0);

        let dstW = w;
        let dstH = h;
        if (maxDim > 0 && Math.max(w, h) > maxDim) {
            const scale = maxDim / Math.max(w, h);
            dstW = Math.max(1, Math.round(w * scale));
            dstH = Math.max(1, Math.round(h * scale));
        }

        const outCanvas = document.createElement("canvas");
        outCanvas.width = dstW;
        outCanvas.height = dstH;
        const octx = outCanvas.getContext("2d", { alpha: false });
        octx.fillStyle = "#ffffff";
        octx.fillRect(0, 0, dstW, dstH);
        if (grayscale) octx.filter = "grayscale(100%)";
        octx.imageSmoothingEnabled = true;
        octx.imageSmoothingQuality = "high";
        octx.drawImage(srcCanvas, 0, 0, dstW, dstH);
        return { canvas: outCanvas, width: dstW, height: dstH };
    }

    async function runQpdfLosslessOptimize(pdfBytes) {
        if (typeof window.getQpdfInstance !== "function") return null;
        try {
            const qpdf = await window.getQpdfInstance();
            const inPath = "/ga_opt_in.pdf";
            const outPath = "/ga_opt_out.pdf";
            try { qpdf.FS.unlink(inPath); } catch (_) { }
            try { qpdf.FS.unlink(outPath); } catch (_) { }

            qpdf.FS.writeFile(inPath, pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes));
            const args = [
                "--object-streams=generate",
                "--recompress-flate",
                "--compression-level=9",
                "--remove-unreferenced-resources=yes",
                "--",
                inPath,
                outPath
            ];
            const code = qpdf.callMain(args);
            if (code !== 0 && code !== undefined && code !== null && Number(code) !== 0) {
                return null;
            }
            const out = qpdf.FS.readFile(outPath);
            try { qpdf.FS.unlink(inPath); } catch (_) { }
            try { qpdf.FS.unlink(outPath); } catch (_) { }
            return out && out.length > 0 ? out : null;
        } catch (err) {
            console.warn("[pdf-optimize] QPDF lossless pass skipped:", err && err.message ? err.message : err);
            return null;
        }
    }

    /**
     * Optimize PDF bytes in-memory.
     * @param {Uint8Array|ArrayBuffer} inputBytes
     * @param {{ preset?: "balanced"|"compact"|"high"|"lossless", grayscale?: boolean, onProgress?: (msg:string)=>void }} [opts]
     */
    window.optimizePdfBytes = async function (inputBytes, opts = {}) {
        if (!window.PDFLib || !window.PDFLib.PDFDocument) {
            throw new Error("pdf-lib is not loaded.");
        }
        const { PDFDocument, PDFName, PDFNumber, PDFRawStream } = window.PDFLib;
        const preset = PRESETS[opts.preset] || PRESETS.balanced;
        const grayscale = !!opts.grayscale;
        const smartColorPatch = opts.smartColorPatch !== false && !grayscale;
        const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;

        const origBytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
        const origSize = origBytes.length;

        if (onProgress) onProgress("Analyzing PDF structure…");
        const doc = await PDFDocument.load(origBytes, { ignoreEncryption: true });
        const fullPageMap = (preset.recompressImages && smartColorPatch) ? mapFullPageImageRefs(doc) : new Map();

        let imagesFound = 0;
        let imagesOptimized = 0;
        let colorKept = 0;
        let bwTextOptimized = 0;
        let colorPatchPages = 0;

        if (preset.recompressImages) {
            const imageEntries = [];
            for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
                if (!(obj instanceof PDFRawStream)) continue;
                const subtype = obj.dict.get(PDFName.of("Subtype"));
                if (!subtype || subtype.toString() !== "/Image") continue;
                imagesFound++;
                // Skip tiny images (<12 KB), masks, or images with alpha SMasks
                if (obj.contents.length < 12 * 1024) continue;
                if (obj.dict.get(PDFName.of("ImageMask")) || obj.dict.get(PDFName.of("SMask")) || obj.dict.get(PDFName.of("Mask"))) {
                    continue;
                }
                const filterObj = obj.dict.get(PDFName.of("Filter"));
                const filterStr = filterObj ? filterObj.toString() : "";
                if (filterStr !== "/DCTDecode" && filterStr !== "/FlateDecode") continue;
                imageEntries.push({ ref, obj, filterStr });
            }

            for (let i = 0; i < imageEntries.length; i++) {
                const { ref, obj, filterStr } = imageEntries[i];
                if (onProgress) {
                    onProgress(`Optimizing image ${i + 1} of ${imageEntries.length}…`);
                }
                try {
                    let decoded = null;
                    if (filterStr === "/DCTDecode") {
                        decoded = await decodeJpegToCanvas(obj.contents, preset.maxDim, grayscale);
                    } else if (filterStr === "/FlateDecode") {
                        // Skip predictor-encoded Flate streams we can't trivially unpack
                        if (obj.dict.get(PDFName.of("DecodeParms"))) continue;
                        const bpc = obj.dict.get(PDFName.of("BitsPerComponent"));
                        if (bpc && Number(bpc.toString()) !== 8) continue;
                        const csObj = obj.dict.get(PDFName.of("ColorSpace"));
                        const channels = resolveImageChannels(doc, csObj);
                        const w = Number(obj.dict.get(PDFName.of("Width"))?.toString() || 0);
                        const h = Number(obj.dict.get(PDFName.of("Height"))?.toString() || 0);
                        decoded = await decodeFlateImageToCanvas(obj.contents, w, h, channels, preset.maxDim, grayscale);
                    }

                    if (!decoded || !decoded.canvas) continue;

                    // Smart Auto-Color + Mini-MRC (1-bit B&W base + full-color patches for logos/headers)
                    const analysis = grayscale
                        ? { hasColor: false, isBilevelText: analyzeCanvasColor(decoded.canvas).isBilevelText }
                        : analyzeCanvasColor(decoded.canvas);

                    const owningPage = smartColorPatch ? fullPageMap.get(ref.toString()) : null;
                    if (owningPage && analysis.hasColor) {
                        const patchInfo = findColorPatchBoxes(decoded.canvas);
                        // Only apply Mini-MRC when colored areas are <25% of the page and <= 6 clean patches
                        if (patchInfo.boxes.length > 0 && patchInfo.boxes.length <= 6 && patchInfo.colorAreaRatio < 0.25) {
                            const bwBase = await encodeCanvasAs2BitFlate(decoded.canvas);
                            if (bwBase && bwBase.length > 0) {
                                const patchSpecs = [];
                                let totalPatchBytes = 0;
                                for (const b of patchInfo.boxes) {
                                    const pwPx = b.x1 - b.x0;
                                    const phPx = b.y1 - b.y0;
                                    if (pwPx < 2 || phPx < 2) continue;
                                    const pCanvas = document.createElement("canvas");
                                    pCanvas.width = pwPx;
                                    pCanvas.height = phPx;
                                    const pctx = pCanvas.getContext("2d", { alpha: false });
                                    pctx.drawImage(decoded.canvas, b.x0, b.y0, pwPx, phPx, 0, 0, pwPx, phPx);
                                    const pBlob = await new Promise((r) => pCanvas.toBlob(r, "image/jpeg", 0.82));
                                    if (!pBlob) continue;
                                    const pBytes = new Uint8Array(await pBlob.arrayBuffer());
                                    totalPatchBytes += pBytes.length;
                                    patchSpecs.push({ box: b, bytes: pBytes });
                                }

                                if (patchSpecs.length > 0 && (bwBase.length + totalPatchBytes) < obj.contents.length * 0.90) {
                                    const newDict = obj.dict.clone(doc.context);
                                    newDict.set(PDFName.of("Width"), PDFNumber.of(decoded.width));
                                    newDict.set(PDFName.of("Height"), PDFNumber.of(decoded.height));
                                    newDict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceGray"));
                                    newDict.set(PDFName.of("BitsPerComponent"), PDFNumber.of(2));
                                    newDict.set(PDFName.of("Filter"), PDFName.of("FlateDecode"));
                                    newDict.set(PDFName.of("Length"), PDFNumber.of(bwBase.length));
                                    newDict.delete(PDFName.of("DecodeParms"));
                                    doc.context.assign(ref, PDFRawStream.of(newDict, bwBase));

                                    const { width: pageW, height: pageH } = owningPage.getSize();
                                    for (const ps of patchSpecs) {
                                        const embedded = await doc.embedJpg(ps.bytes);
                                        const x = (ps.box.x0 / decoded.width) * pageW;
                                        const width = ((ps.box.x1 - ps.box.x0) / decoded.width) * pageW;
                                        const height = ((ps.box.y1 - ps.box.y0) / decoded.height) * pageH;
                                        const y = pageH - ((ps.box.y1 / decoded.height) * pageH);
                                        owningPage.drawImage(embedded, { x, y, width, height });
                                    }

                                    imagesOptimized++;
                                    colorPatchPages++;
                                    colorKept++;
                                    continue;
                                }
                            }
                        }
                    }

                    if (analysis.hasColor) colorKept++;

                    const jpegBlob = await new Promise((resolve) =>
                        decoded.canvas.toBlob(resolve, "image/jpeg", preset.quality)
                    );
                    const jpegBytes = jpegBlob ? new Uint8Array(await jpegBlob.arrayBuffer()) : null;

                    let flate2BitBytes = null;
                    if (analysis.isBilevelText) {
                        flate2BitBytes = await encodeCanvasAs2BitFlate(decoded.canvas);
                    }

                    const use2Bit = !!(flate2BitBytes && (!jpegBytes || flate2BitBytes.length < jpegBytes.length));
                    const bestNewBytes = use2Bit ? flate2BitBytes : jpegBytes;

                    // Only replace if we saved at least 5%
                    if (bestNewBytes && bestNewBytes.length > 0 && bestNewBytes.length < obj.contents.length * 0.95) {
                        const newDict = obj.dict.clone(doc.context);
                        newDict.set(PDFName.of("Width"), PDFNumber.of(decoded.width));
                        newDict.set(PDFName.of("Height"), PDFNumber.of(decoded.height));
                        if (use2Bit) {
                            newDict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceGray"));
                            newDict.set(PDFName.of("BitsPerComponent"), PDFNumber.of(2));
                            newDict.set(PDFName.of("Filter"), PDFName.of("FlateDecode"));
                            bwTextOptimized++;
                        } else {
                            newDict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceRGB"));
                            newDict.set(PDFName.of("BitsPerComponent"), PDFNumber.of(8));
                            newDict.set(PDFName.of("Filter"), PDFName.of("DCTDecode"));
                        }
                        newDict.set(PDFName.of("Length"), PDFNumber.of(bestNewBytes.length));
                        newDict.delete(PDFName.of("DecodeParms"));

                        const replacement = PDFRawStream.of(newDict, bestNewBytes);
                        doc.context.assign(ref, replacement);
                        imagesOptimized++;
                    }
                } catch (e) {
                    console.warn("[pdf-optimize] skipped image", i + 1, e && e.message ? e.message : e);
                }

                // Yield occasionally so the browser stays responsive on 100+ page docs
                if (i % 4 === 3) {
                    await new Promise((r) => setTimeout(r, 0));
                }
            }
        }

        if (onProgress) onProgress("Packing PDF streams…");
        let bestBytes = await doc.save({ useObjectStreams: true });

        if (onProgress) onProgress("Running lossless QPDF compression…");
        const qpdfBytes = await runQpdfLosslessOptimize(bestBytes);
        if (qpdfBytes && qpdfBytes.length < bestBytes.length) {
            bestBytes = qpdfBytes;
        }

        // Never return a larger file than the input
        if (bestBytes.length >= origSize) {
            bestBytes = origBytes;
        }

        return {
            bytes: bestBytes,
            origSize,
            newSize: bestBytes.length,
            imagesFound,
            imagesOptimized,
            colorKept,
            bwTextOptimized,
            colorPatchPages
        };
    };

    /**
     * Build a merged PDF from the currently open pages (preserving page order & rotations)
     * and run optimizePdfBytes + Save As.
     */
    window.runOptimizeActivePdf = async function (presetKey, grayscale, smartColorPatch) {
        if (window.isAppBusy && window.isAppBusy()) {
            return window.customAlert(
                "Please wait for the document to finish loading before optimizing.",
                "⏳ Still working"
            );
        }
        const viewer = (window.APP && APP.DOM && APP.DOM.viewer) || document.getElementById("viewer");
        const wrappers = viewer ? Array.from(viewer.querySelectorAll(".pageWrapper")) : [];
        if (!wrappers.length) {
            return window.customAlert("No pages loaded to optimize.");
        }

        // Warn if there are unsaved overlays that should be exported first
        const hasOverlays = wrappers.some((w) =>
            w.querySelector(".overlayImg, .textOverlay, .shapeOverlay, .formFieldOverlay")
        );
        if (hasOverlays && typeof window.customConfirm === "function") {
            const ok = await window.customConfirm(
                "Reduce File Size optimizes the underlying PDF pages (order & rotations are kept), " +
                "but does not flatten un-exported stamps/text boxes.\n\n" +
                "Continue optimizing the PDF pages? (Tip: Export PDF first if you want annotations burned in.)",
                "🗜️ Reduce File Size"
            );
            if (!ok) return;
        }

        const baseName = (window.currentPdfName || "document.pdf").replace(/\.(pdf|gapdf)$/i, "");
        const defaultName = `${baseName}_optimized.pdf`;

        const dest = await window.acquireSaveDestination({
            defaultFileName: defaultName,
            extension: ".pdf",
            description: "Optimized PDF Document",
            accept: { "application/pdf": [".pdf"] },
            modalTitle: "🗜️ Save Optimized PDF As"
        });
        if (!dest) return;

        if (typeof window.showLoading === "function") {
            window.showLoading("Preparing PDF for optimization…");
        }

        try {
            const { PDFDocument, degrees } = window.PDFLib;
            const fps = wrappers.map((w) => w.dataset.pdfFingerprint).filter(Boolean);
            const uniqueFps = Array.from(new Set(fps));

            let baseBytes = null;
            let trueOrigSize = 0;

            // Fast path: single source PDF with all pages in original order -> avoid copyPages resource duplication
            if (uniqueFps.length === 1 && fps.length === wrappers.length && window.sourcePdfBuffers && window.sourcePdfBuffers[uniqueFps[0]]) {
                const fp = uniqueFps[0];
                const rawBuf = window.sourcePdfBuffers[fp];
                const rawU8 = rawBuf instanceof Uint8Array ? rawBuf : new Uint8Array(rawBuf);
                trueOrigSize = rawU8.length;

                const srcDoc = typeof window.loadSourcePdfDocForExport === "function"
                    ? await window.loadSourcePdfDocForExport(rawBuf, fp)
                    : await PDFDocument.load(rawBuf, { ignoreEncryption: true });

                const sameOrder = srcDoc.getPageCount() === wrappers.length &&
                    wrappers.every((w, idx) => (parseInt(w.dataset.originalPageNum, 10) - 1) === idx);

                if (sameOrder) {
                    const pages = srcDoc.getPages();
                    let rotChanged = false;
                    for (let i = 0; i < wrappers.length; i++) {
                        const desiredRot = parseInt(wrappers[i].dataset.pageRotate, 10);
                        if (Number.isFinite(desiredRot) && typeof pages[i].setRotation === "function") {
                            const norm = ((desiredRot % 360) + 360) % 360;
                            const cur = pages[i].getRotation ? pages[i].getRotation().angle : 0;
                            if (cur !== norm) {
                                pages[i].setRotation(degrees(norm));
                                rotChanged = true;
                            }
                        }
                    }
                    baseBytes = rotChanged ? await srcDoc.save({ useObjectStreams: true }) : rawU8;
                }
            }

            if (!baseBytes) {
                // Multi-doc or reordered: batch copyPages ONCE per source doc so shared fonts/ICC profiles aren't duplicated
                const mergedPdf = await PDFDocument.create();
                const loadedSourceDocs = {};
                const indicesByFp = {};

                for (let i = 0; i < wrappers.length; i++) {
                    const fp = wrappers[i].dataset.pdfFingerprint;
                    const origIdx = parseInt(wrappers[i].dataset.originalPageNum, 10) - 1;
                    if (!fp || origIdx < 0) continue;
                    if (!indicesByFp[fp]) indicesByFp[fp] = [];
                    indicesByFp[fp].push({ slot: i, origIdx });
                }

                const copiedSlots = new Array(wrappers.length);
                for (const fp of Object.keys(indicesByFp)) {
                    if (!window.sourcePdfBuffers || !window.sourcePdfBuffers[fp]) continue;
                    const rawBuf = window.sourcePdfBuffers[fp];
                    trueOrigSize += (rawBuf.byteLength || rawBuf.length || 0);
                    loadedSourceDocs[fp] = typeof window.loadSourcePdfDocForExport === "function"
                        ? await window.loadSourcePdfDocForExport(rawBuf, fp)
                        : await PDFDocument.load(rawBuf, { ignoreEncryption: true });
                    const entries = indicesByFp[fp];
                    const copied = await mergedPdf.copyPages(loadedSourceDocs[fp], entries.map((e) => e.origIdx));
                    for (let k = 0; k < entries.length; k++) {
                        copiedSlots[entries[k].slot] = copied[k];
                    }
                }

                for (let i = 0; i < wrappers.length; i++) {
                    const copiedPage = copiedSlots[i];
                    if (!copiedPage) continue;
                    const desiredRot = parseInt(wrappers[i].dataset.pageRotate, 10);
                    if (Number.isFinite(desiredRot) && typeof copiedPage.setRotation === "function") {
                        copiedPage.setRotation(degrees(((desiredRot % 360) + 360) % 360));
                    }
                    mergedPdf.addPage(copiedPage);
                }

                baseBytes = await mergedPdf.save({ useObjectStreams: true });
                if (!trueOrigSize) trueOrigSize = baseBytes.length;
            }

            const result = await window.optimizePdfBytes(baseBytes, {
                preset: presetKey || "balanced",
                grayscale: !!grayscale,
                smartColorPatch: smartColorPatch !== false,
                onProgress: (msg) => {
                    if (typeof window.showLoading === "function") window.showLoading(msg);
                }
            });

            if (typeof window.showLoading === "function") window.showLoading("Writing optimized PDF…");
            const blob = new Blob([result.bytes], { type: "application/pdf" });
            await window.writeSaveDestination(dest, blob);

            const compareOrig = trueOrigSize || result.origSize;
            const savedPct = compareOrig > 0
                ? Math.max(0, Math.round((1 - result.newSize / compareOrig) * 100))
                : 0;

            if (typeof window.hideLoading === "function") window.hideLoading();

            const detailParts = [];
            if (result.colorPatchPages > 0) detailParts.push(`${result.colorPatchPages} Smart B&W+Color`);
            if (result.bwTextOptimized > 0) detailParts.push(`${result.bwTextOptimized} crisp B&W`);
            if (result.colorKept > result.colorPatchPages) detailParts.push(`${result.colorKept - result.colorPatchPages} full color`);
            const detailStr = detailParts.length ? ` (${detailParts.join(", ")})` : "";

            const summary =
                `Original size: ${formatBytes(compareOrig)}\n` +
                `Optimized size: ${formatBytes(result.newSize)} (${savedPct}% smaller)\n` +
                `Images optimized: ${result.imagesOptimized} of ${result.imagesFound}${detailStr}`;
            await window.customAlert(summary, "✅ PDF Optimized");
        } catch (err) {
            console.error("[pdf-optimize] failed:", err);
            if (typeof window.hideLoading === "function") window.hideLoading();
            await window.customAlert(
                "Could not optimize PDF:\n" + (err && err.message ? err.message : String(err)),
                "⚠️ Optimization Failed"
            );
        }
    };

    // Wire up modal buttons once DOM is ready
    const modal = document.getElementById("optimizePdfModal");
    const confirmBtn = document.getElementById("optimizePdfConfirmBtn");
    const cancelBtn = document.getElementById("optimizePdfCancelBtn");
    if (confirmBtn && modal) {
        confirmBtn.addEventListener("click", async () => {
            const presetEl = document.getElementById("optimizePresetSelect");
            const grayEl = document.getElementById("optimizeGrayscaleCheck");
            const smartEl = document.getElementById("optimizeSmartColorPatchCheck");
            const preset = presetEl ? presetEl.value : "balanced";
            const grayscale = !!(grayEl && grayEl.checked);
            const smartColorPatch = !smartEl || smartEl.checked;
            modal.style.display = "none";
            await window.runOptimizeActivePdf(preset, grayscale, smartColorPatch);
        });
    }
    if (cancelBtn && modal) {
        cancelBtn.addEventListener("click", () => {
            modal.style.display = "none";
        });
    }
})();
