# Changelog — v1.6.10 Port (1.5.14 → 1.6.10)

**Product:** `1.6.10`  
**Cache-bust:** `app/config.js` → `1.6.10-ga-port`  
**Date:** 2026-12-12  
**Owner:** Give Academy LLC

Complete release notes for the **GA PDF Editor v1.6.10** feature & bug-fix port (from `1.5.14`).

---

## 1.6.10 — Security escaping, export/Find fixes, Undo/Redo rebinding & rotate polish

- **Security (`innerHTML` escaping):** escaped untrusted query/filename strings before passing them into `customAlert` / `customConfirm` in `find.js` and `host-bridge.js`.
- **Export & multi-tab Find fixes:** hid temporary `.ga-find-hit` and `.selection-marquee` boxes during `html2canvas` PDF and JPEG snip exports (`io.js`, `snippet.js`), and refreshed/scoped active Find matches when switching tabs (`workspace.js`, `find.js`).
- **Undo/Redo overlay rebinding:** updated `processor.js` (`insertFromSnapshot`) to call `rebindOverlayChrome` on reconstructed overlays (restoring `.deleteHandle` and `.textControls` listeners after Undo/Redo) while keeping `.shape-erase` non-draggable.
- **Duplicate & Rotate page polish:** prevented `rebindOverlayChrome` (`clipboard.js`) from adding interactive handles to `.shape-erase` patches during Duplicate Page (`⧉`), preserved `customPageName` on duplicated pages (`thumbnails.js`), and rotated directional overlays (`arrow`, `ink`, `line`) and swapped axis-aligned `erase`/`highlight`/`redact` dimensions on 90°/270° page rotation (`renderer.js`).

## 1.6.8 — Erase Area (`W`), Header/Footer Logo & modal fixes

- **Erase Area (`W`) tool:** drags a selection box, samples the surrounding background color from the page canvas, and places a locked, non-interactive patch (`z-index: 5`, `pointer-events: none`) underneath interactive overlays so you can type, draw, or place form fields right over erased areas (removable via `Ctrl+Z`, persisted in `.gapdf`, flattened on Save PDF/Print, and included in **Erase text behind whiteout / blackout boxes**).
- **Header / Footer Logo & Page 1 only scope:** added **Add Header / Footer Logo** (with **Choose Logo…**, device-local IndexedDB persistence + **Clear**, 6 header/footer positions defaulting to Top Right, height/margin controls, and `.gapdf` `pageDecoration` preservation for **Remove Existing**) and a **Page 1 only** scope option inside **Page Numbers, Headers & Watermark…**.
- **Menu label cleanup:** shortened **New Blank Document** and **Add Blank Page** labels in the File menu and Pages sidebar.
- **Modal fixes:** disabled accidental dragging of full-screen backdrop modals (`makeModalDraggable` skips `.drop-modal-content` overlays) and raised `#alertModal`, `#confirmModal`, `#passwordModal`, and `#saveAsModal` (`z-index: 1000010`) so alerts spawned from modals never open behind them.

## 1.6.7 — Find bar, Plain Text stamp, rotate handles & cleaner badges

- **Find bar positioning & toggle (`Ctrl+F`):** raised `#findBar` and `#zoomMenuPopover` above the top bar (`z-index: 100005`), positioned `#findBar` dynamically below `#headerBar`/`#docTabBar`, and made pressing `Ctrl+F` while `#findBar` is open toggle it closed.
- **Plain text stamp style:** added **Plain text (no border)** (`#stampPlainCheck`) and a `Plain Text` preset in **Stamp / Date (`K`)**, defaulting to `#000000` unangled clean text without a box border.
- **Arrow / Line / Ink rotate handle:** moved `.shape-arrow .rotateHandle`, `.shape-line .rotateHandle`, and `.shape-ink .rotateHandle` to the right midline so the rotate handle no longer overlaps the top thickness/color controls.
- **Extract / Split Pages & cleaner page badges:** shortened `#splitPagesList` (`max-height: 112px`, ~3–4 rows) and simplified page labels so thumbnails and chips show clean `Page N` badges (double-click `Page N` to add or clear an optional custom label).

## 1.6.6 — Find (`Ctrl+F`), Arrow/Ink, Rubber Stamps, Headers/Watermark, Combine & Zoom Fit

- **Find in Document (`Ctrl+F`):** added a floating search bar (`js/features/find.js`) with case-sensitive toggle, Next/Prev (`Enter`/`Shift+Enter`, `Esc`), and one-click **Highlight All** and **Redact All** across every page (with single-step undo).
- **Arrow (`A`) & Pen / Ink (`P`) tools:** added directional arrows and freehand ink markup (`js/overlays/shapes.js`) with color/thickness controls, resize, rotate, copy/paste, `.gapdf` persistence, and PDF export.
- **Rubber Stamps & Date Stamps (`K`):** added `js/features/stamps.js` with presets (`APPROVED`, `DRAFT`, `CONFIDENTIAL`, `COPY`, `PAID`, `VOID`, `FINAL`, `REVIEWED`, `✓ Check`, `✗ Cross`, `Today's Date`), custom text, optional today's date line, color picker, and `-12°` angle toggle.
- **Page Numbers, Headers & Footers, and Watermark:** added **File → 🔖 Page Numbers, Headers & Watermark…** supporting `{page}` / `{total}` tokens, font size/color, diagonal watermark text & opacity, all-or-selected pages, and single-step undo.
- **Combine Selected Pages & bulk page actions:** added **Combine selected pages into a single `.pdf` file** in **Extract / Split Pages…**, plus per-page **Duplicate (`⧉`)** and bulk **Delete Selected (`🗑️`)** in the Pages sidebar.
- **Zoom Fit & Jump-to-Page:** added a clickable zoom percentage menu (**Fit Width `0`**, **Fit Page `Shift+0`**, presets) and **Jump to Page (`Ctrl+G`)** via popover or clicking the bottom-right `Page X / Y` indicator.
- **Cleanup:** removed the unused **Toggle Smoothing** option and silenced the benign missing-project-state console notice on newly created blank documents.

## 1.6.5 — Smart word/value highlight & Blank Documents / Pages

- **Smart single-click word/value highlight:** single-clicking in **Highlight (`H`)** smart-highlights the clicked word or structured value (e.g., `$123,000.23`, dates, emails); click-and-drag highlights all words in the selection.
- **New Blank Document & Add Blank Page:** added **File → New Blank Document**, **File → Add Blank Page**, and **+ Add Blank Page** in the Pages sidebar.

## 1.6.3–1.6.4 — Highlight (`H`), Extract / Split Pages & cache fixes

- **Highlight tool (`H`):** added a semi-transparent text highlighter with customizable color and opacity, undo/redo, `.gapdf` persistence, and PDF export.
- **Extract / Split Pages:** added page selection checkboxes (`Shift+Click` range) in the Pages sidebar and **File → Extract / Split Pages…** modal supporting page ranges (`1-3, 5, 8-10`), folder output, and `.zip` archive export (via vendored `JSZip`).
- **Bug fixes:** fixed blank canvas when undoing page deletion, fixed Split Pages modal centering/scrolling, and tightened `sw.js` `no-cache` GET pass-through.

## 1.6.2 — Offline Auto-detect Form Fields

- **Offline Auto-detect Form Fields:** added `js/features/form-detect.js` to scan flat/scanned PDFs locally and auto-place text boxes, date lines, checkboxes, linked radio groups, and multiline boxes with single-step `Ctrl+Z` undo.
- **Form toolbar stacking fix:** kept the active form field options toolbar above sibling fields in Form mode.

## 1.6.0–1.6.1 — Excel/CSV import, Snip to JPEG, Shared Form IDs & Borderless Whiteout

- **Excel / CSV import & combine:** File → Open / Append, Pages → Insert, and drag-and-drop now accept `.xlsx`, `.xlsm`, `.xls`, and `.csv` alongside PDF and `.docx` (offline conversion via `JSZip` + `html2canvas` + `pdf-lib` with searchable invisible text layer).
- **Snip to JPEG (`J`):** added **📷 Snip to JPEG (J)** to crop any region of a page (including annotations) and save directly as a `.jpg` file.
- **Auto-populating shared form field IDs:** fillable text, checkbox, and dropdown fields sharing the same field name within a document now auto-populate together while filling and export as a single shared AcroForm field in the saved PDF.
- **Borderless whiteout & covered-text removal:** newly drawn rectangles now default to **white fill with No Border**; added a **No Border** toggle and `0` stroke width support; fixed transparent-PNG alpha-fringe halos (`defringeTransparentCanvas`); preserved blank **Stamp Edit** whiteout boxes; and added **"Erase text behind whiteout / blackout boxes"** (checked by default) on Save PDF so covered native text cannot be highlighted or copied.
- **Page navigation polish:** added a bottom-right floating `Page X / Y` indicator that fades in/out while scrolling, `Page N` badges on thumbnails in the **Pages** sidebar, and `(p. N)` page badges in the **History** list.

## 1.5.50–1.5.57 — Reduce File Size (client-side PDF optimizer) & Save UX

- **Reduce File Size (`js/features/pdf-optimize.js`):** added **File → 🗜️ Reduce File Size (.pdf)** with **Balanced**, **Compact**, **Ultra-Compact**, **High Quality**, and **Lossless Only** presets, **Smart B&W + Color Patches (Mini-MRC)** (2-bit anti-aliased Flate text + tight color JPEG patches), **Smart Auto-Color**, `/ICCBased` color-space support, **Force grayscale**, object stream packing, and QPDF lossless optimization with a Before → After size report.
- **File menu & modal polish:** centered `#optimizePdfModal`, renamed **Save PDF (.pdf)** and **Export Project (.gapdf) (Ctrl+S)**, and streamlined Save PDF defaults (Standard 2x).

## 1.5.46–1.5.49 — Page Rotation, DOCX Import, Print Fix, Saved Signatures & `/GAProject`

- **Page rotation:** added per-page **↺ / ↻** 90° buttons and **↺ Rotate All / ↻ Rotate All** in the Pages sidebar, updating geometry, overlays, text/annotation layers, and `/Rotate` on export/print.
- **Offline Word (`.docx`) import & combine:** File → Open / Append, Pages → Insert, and drag-and-drop accept `.docx` files (converted locally via vendored `docx-preview` + `html2canvas` + `pdf-lib` with searchable text layer).
- **PWA "Open as New Tab" deadlock fix:** eliminated startup session-restore `requestPermission()` hangs so **Open as New Tab** works reliably.
- **Print pipeline & scaling:** awaits image decode, keeps `blob:` URLs alive until `afterprint`, routes `Ctrl+P`, clones filled form fields, and sizes pages in exact PDF points (`pt`).
- **Saved ready-to-stamp signature:** remembers typed name + cursive ink in IndexedDB (`ga-pdf-editor-prefs`) for one-click **Insert Signature (`N`)**; `Shift+N` reopens the picker; **Clear saved signature** removes it.
- **`/GAProject` catalog state & seal:** added `js/core/project-state.js` and `js/core/project-crypto.js` for catalog-embedded `/GAProject` schema + cryptographic seal verification (with legacy `---GA-SAVE-STATE---` trailer fallback).
