# GA PDF Editor — Changelog (v1.7.1)

**Product version:** `1.7.1`  
**Runtime cache-bust:** `app/config.js` → `1.7.1-ga-port`  
**Date:** `2026-12-20`  
**Owner:** Give Academy LLC

---

## 1.7.1 (GA port of upstream 1.7.0–1.7.1 web/PWA features)

- **Browser-style draggable tabs (`app/js/ui/tab-drag.js`, `app/js/core/workspace.js`, `app/assets/css/style.css`):**
  - Reorder open document tabs within `#docTabBar` with a live drop-position indicator.
  - Drag a tab out of the window to detach it into a new window (with pop-up blocker toast fallback), preserving unsaved edits, overlays, and form fields via lossless `.gapdf` handoff (`buildProjectPackageBytes` in `app/js/core/io.js`).
  - Drag a tab from one window into another window's `#docTabBar` to re-dock it, or use the right-click tab context menu (**Move Tab to New Window**, **Move Tab to Window**, **Close Tab**, **Close Other Tabs**).
- **Reopen closed tab (`Ctrl+Shift+T`):**
  - Added cross-window closed-tab history in `app/js/core/workspace.js`, shortcut binding in `app/js/interaction/keyboard.js`, and entry in `app/js/ui/hotkeys.js`.
- **Fast-boot parallel loader (`app/index.html`):**
  - Static `<link>` tags for `fonts.css` and `style.css` (cache-busted on `?updated=`).
  - Parallel script download via `Promise.all` (preserving execution order via `async = false`).
  - Deferred loading of heavy optional vendor libraries (`qpdf.js`, `tesseract.min.js`, `html2canvas.min.js`, `jszip.min.js`, `docx-preview.min.js`) until after `ga-scripts-loaded`.
