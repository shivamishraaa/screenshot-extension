# ScrollFrame (v1.9.9)

ScrollFrame captures and crops full-page screenshots by scrolling the tab, capturing each viewport with
`chrome.tabs.captureVisibleTab`, and stitching the slices on a canvas. Native browser
pixels, no DOM re-rendering. For more info visit: https://heyshivamishra.com/lab/scrollframe

## Install in Chrome

This extension is not currently published in the Chrome Web Store. To install a local
copy:

1. Download the repository using **Code → Download ZIP** and extract it, or clone it
   with Git.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
3. Choose **Load unpacked** and select the extracted/cloned folder containing
   `manifest.json`.
4. Pin the extension from Chrome's Extensions menu, open a page, and click the
   extension icon to capture it.

To update a Git clone, pull the latest changes and use the **Reload** button on the
extension card. For a ZIP download, download and extract the updated repository, then
load that folder in Chrome.

The GitHub repository is currently private. Other people need to be granted repository
access before they can download it. The project does not yet include a license for its
own source code, so publishing the repository alone does not grant permission to reuse,
modify, or redistribute that code. See [Third-party notices](THIRD_PARTY_NOTICES.md) for
the bundled library and font licenses.

## Files
- `manifest.json`: permissions `activeTab`, `scripting`, `clipboardWrite` only. No host permissions, no always-on content script.
- `background.js`: orchestrator. Injects `content.js`, runs the capture loop, saves slices to IndexedDB, opens the result tab.
- `content.js`: executor. Normalizes page overflow, detects document and open-shadow-root scrollers, detects repeating top headers and anchored side panels across scrolls, and restores page styles and position.
- `store.js`: IndexedDB helper shared by the service worker and the result page.
- `popup.html` / `popup.js`: starts a capture when opened, shows progress and errors.
- `result.html` / `result.js`: stitches slices, previews and crops the capture, copies PNG, downloads high-quality JPG at 0.98, and exports a lossless PNG-based PDF.
- `libs/jspdf.umd.min.js`: jsPDF 2.5.1.
- `assets/fonts/`: locally bundled Inter and DM Mono fonts used by the extension UI.
- `assets/capture-logo.png`: full transparent camera-and-page logo supplied for this project.
- `assets/icons/`: compact camera mark on a tile, used for the Chrome icon and UI.
- `assets/capture-sprite-sheet.webp`: optimized pixel-character animation sheet supplied for this project.

## Third-party code

The bundled third-party library is jsPDF 2.5.1. Its upstream copyright and MIT license
notice are preserved in the bundled file and documented in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The Inter and DM Mono font files are
distributed under the SIL Open Font License; their license texts are included alongside
the fonts.

## How it works
1. Popup sends `START_CAPTURE` with the active tab id.
2. Background injects `content.js` and calls `FPS_PREPARE`. The content script finds the scroller (document or a full-height inner container), hides scrollbars, disables smooth scroll and snapping.
3. Loop: `FPS_SCROLL` (returns the actual offset), capture overlapping viewport slices, and store `{blob, offset}`. Page height is re-measured after each capture; the popup shows slice and scroll diagnostics. Stops when the actual scroll position stops advancing or after 80 slices.
4. `FPS_RESTORE` puts back every style and the user's original scroll position.
5. Result page draws each slice at its actual offset and crops the portion already covered by the previous slice. This prevents repeated fixed headers and blank gaps at slice boundaries. Anchored side panels are shown in the first slice and suppressed in later slices. Canvas is white-filled and scaled down only if it would exceed browser canvas limits.
6. PDF page width equals the page width in CSS px. Very tall pages are split across several pages (jsPDF page size limit).

## Known limitations
- Fixed sidebars and independently scrolling panels can still vary by site; closed shadow roots and iframe scrollers are not accessible to the current detector.
- Only the viewport width is captured (horizontal scrolling pages are not stitched sideways).
- Content inside iframes does not scroll independently.
- Browser pages (`chrome://`), the Chrome Web Store and the PDF viewer cannot be captured.
