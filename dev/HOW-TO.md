# How to use GA PDF Editor

Everyday stuff. Click **?** in the header for shortcuts. The SVC / PWA serve `app\`, so a small rendered slice lives at `app/docs/` (this page: `app/docs/dev/HOW-TO.html`).

---

## 30 seconds

1. **Open** a PDF (File menu, or drop it on the window).
2. Stay in **Editor** with **Pointer** to fill forms and move annotations.
3. Switch to **Form** only when you need to place or resize fillable fields.
4. **Export Project** (`.gapdf`) while you work. **Save PDF** when you are ready to share.

Editing happens **on this machine**. This app does not upload your documents to a server. Closing the tab without saving loses unsaved work.

---

## Open or create a document

| Do this | What happens |
|---------|----------------|
| **File → Open / Append (PDF / DOCX / Excel)** | Pick one or more PDF, Word (`.docx`), or Excel/CSV (`.xlsx`, `.xlsm`, `.xls`, `.csv`) files |
| **File → New Blank Document** | Start a brand-new blank PDF document |
| **File → Add Blank Page** | Append a blank page (also available as **+ Add Blank Page** in **Pages**) |
| Drag a PDF, `.gapdf`, `.docx`, or Excel/CSV onto the window | Same as Open |
| Already have pages open | Choose **append** or **new tab** |
| File asks for a password | Type it. Cancel aborts the open |

**Tips**

- `.gapdf` is the GA **project** file — the PDF plus your saved edits.
- You can open several PDFs, Word docs, or Excel spreadsheets at once and combine their pages.
- A rare DRM-locked file may need an authorized **Print to PDF** first.

---

## Editor or Form?

Header slider:

| Side | Use it when you want to… |
|------|---------------------------|
| **Editor** (blue) | Annotate **and fill** form fields. **Pointer** to click into a field. |
| **Form** (purple) | Place, move, resize, or rename fillable field boxes. Annotations are dimmed and locked. |

**Fill and mark up in Editor + Pointer. Design field layout only in Form.**

| Key | What it does |
|-----|----------------|
| **F** | Jump to **Form** (Pointer) |
| **E** in Form | Back to **Editor** (Pointer) |
| **E** in Editor | **Edit / Stamp** tool |
| **M** | Toggle Editor / Form (always lands on Pointer) |
| **V** or **Esc** | Pointer / deselect |

---

## Everyday editing (Editor)

Visible when the switch is on **Editor**.

| Tool | What it is for | Key |
|------|----------------|-----|
| **Pointer / Move** | Select, drag, **fill form fields** | **V** |
| **Edit / Stamp** | Edit existing PDF text, or clear the text to white out a line | **E** |
| **Add Text** | Click to place a text box | **T** |
| **Rectangle / Circle / Line / Arrow** | Draw shapes. **Rectangle** defaults to white fill with no border (ready for whiteout; uncheck **No Border** for an outline) | **R** / **O** / **L** / **A** |
| **Pen / Ink** | Draw freehand pen or ink markup | **P** |
| **Redact** | Click or drag over text to drop a black cover bar (visual only, not certified redaction) | **D** |
| **Highlight** | Single-click to smart-highlight a word or value (e.g. `$123,000.23`), or drag across multiple words | **H** |
| **Erase Area** | Drag over an area to erase it with a locked, background-matched patch (undo with **Ctrl+Z**) | **W** |
| **Table / Grid** | Place a simple table overlay | **G** |
| **Snip & Move** | Capture a region and place it as an image | **S** |
| **Snip to JPEG** | Drag over an area and save it as a `.jpg` image | **J** |
| **Insert Image** | Place a picture from your files | **I** |
| **Insert Signature** | Stamp a **picture** of a signature (saved style is reused; **Shift+N** to change) | **N** |
| **Stamp / Date** | Place rubber stamps (`APPROVED`, `CONFIDENTIAL`, etc.), today's date, custom text, or **Plain text (no border)** | **K** |

Select a shape to change stroke, **No Border**, or fill. **Undo** / **Redo** are in the header (**Ctrl+Z** / **Ctrl+Y**).

**Find, Page Numbers & Watermarks:**
- Press **Ctrl+F** (or **File → Find in Document**) to search text across all pages, with one-click **Highlight All** and **Redact All** (press **Ctrl+F** again or **Esc** to close).
- Use **File → Page Numbers, Headers & Watermark…** to stamp headers/footers (supports `{page}` and `{total}` tokens), a **Header / Footer Logo** (remembered on this device), or a diagonal watermark across all pages, **Page 1 only**, or selected pages (single-step **Ctrl+Z** undo).

**Navigation, Zoom & Pages:**
- Click the zoom percentage in the header to pick a preset, **Fit Width** (**0**), or **Fit Page** (**Shift+0**), or use `+` / `−` and **Ctrl + scroll**.
- Press **Ctrl+G** or click the bottom-right `Page X / Y` badge to **Jump to Page**.
- In **Pages & History**, use per-page **Duplicate (`⧉`)**, **Rotate (`↺` / `↻`)**, or check pages (`Shift+Click` for a range) to **Delete Selected (`🗑️`)**, **+ Add Blank Page**, or **Extract / Split Pages…** (double-click `Page N` if you want an optional custom label).

---

## Fill a form

1. Stay in **Editor** with **Pointer**.
2. Click the field and type, check, or pick from a list.
3. **Save PDF** (or Export Project) when you are done.

**Can't type in a field?** You are probably in Form mode, or not on Pointer. Press **E** then **V**, and click inside the field.

---

## Design a form (Form workspace)

1. Switch to **Form** (**F** or the header switch).
2. Choose a form tool and **click-drag** on the page to size the field.
3. Select a field to rename it, set options, or resize it.
4. **Export Project** to keep designing later, or **Save PDF** so others can fill it.

| Tool | Recipient gets |
|------|----------------|
| **Text field** | A type-in box |
| **Checkbox** | A clickable check box |
| **Radio button** | One option in a group — **same group name**, unique **option value** |
| **Dropdown** | A choice list (use **Options…**) |
| **Signature field** | A name-line widget in PDF readers |
| **✨ Auto-detect Form Fields** | Scans a flat/scanned form offline and auto-places text boxes, checkboxes, linked radio groups, and multiline boxes |

**Shared ID tip:** giving two text fields, checkboxes, or dropdowns the **same field name** makes them auto-populate together—both while filling here and in the saved PDF.

**Scanned form tip:** Run **✨ Auto-detect Form Fields** in Form mode to generate a first pass of fields on flat/scanned PDFs, then review, delete any extras, or press **Ctrl+Z** to undo all at once.

**Save PDF** keeps fields **fillable**. Editor annotations are flattened into the page.

---

## Export Project vs Save PDF

| | **Export Project** (`.gapdf`, `Ctrl+S`) | **Save PDF** (`.pdf`) |
|---|---|---|
| When | Still working; want to reopen edits | Sharing a finished file |
| Annotations | Stay editable | Flattened (burned in) |
| Form fields | Stay editable here | Stay **fillable** for others |
| Password | — | Optional protect on export (not recoverable if forgotten) |

**Save PDF** keeps **Erase text behind whiteout / blackout boxes** checked by default so covered text cannot be highlighted or copied. Need to split or extract pages? Use **File → Extract / Split Pages…** to save individual PDFs (to a folder or `.zip`) or **Combine selected pages into a single `.pdf` file**. Need a smaller file for email? Use **File → Reduce File Size (.pdf)**.

After **Export Project**, the editor tries to reopen the file you just wrote and park it in the same tab (Chromium / PWA File System Access). Firefox Downloads cannot be read back — we reopen the bytes we built instead.

There is no server autosave. Export Project often.

---

## OCR a scan

1. Open the scanned PDF.
2. Click **Scan OCR** (or **OCR** on a narrow window).
3. Wait it out; keep the tab open.
4. **Save PDF** so the recognized text is actually *in* the file (hidden, searchable). **Export Project** if you still want to edit and export later.

Runs on your machine (English). Pages that already have a text layer may be skipped; hold **Shift** and click to force a rescan.

---

## Signatures (two different things)

| Feature | Where | What it is |
|---------|-------|------------|
| **Insert Signature** | Editor | A **picture** of a signature (flattened on Save PDF) |
| **Form: Signature field** | Form to design, Editor to fill | A **name line** with a local attestation |

After you pick a cursive style, that **name + ink** is remembered on this device. **Insert Signature** / **N** then places it immediately. **Shift+N** opens the picker again. **Clear saved signature** is in the Tools menu (and **Clear saved** in the dialog).

---

## Print

**File → Print** (or **Ctrl+P**) prepares pages and opens the browser print dialog. Form designer chrome is not printed as purple boxes.

---

## If something is not working

| Symptom | Try |
|---------|-----|
| Cannot type in a form field | **Editor** + **Pointer**, click inside the field |
| Cannot move a form field box | Switch to **Form** |
| Cannot select a text box or shape | Switch to **Editor** |
| Edits missing after reopen | You saved a **PDF** (flattened) instead of a **Project** |
| Save dialog never appeared | Location is requested **before** long work; refresh and try again |

---

## Related

- Shortcuts: **?** in the app
- Multi-tab / PWA notes: [GUIDE-multi-doc-pwa.md](GUIDE-multi-doc-pwa.md)
- Changelog: [CHANGELOG-1.6.10.md](CHANGELOG-1.6.10.md)
- Repo overview: [README.md](../README.md)
