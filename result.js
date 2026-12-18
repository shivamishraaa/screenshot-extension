/**
 * result.js - Result page, stitching and export.
 *
 * Each slice is drawn at its ACTUAL scroll offset (reported by
 * content.js) converted to physical pixels, so overlapping slices
 * simply overwrite each other: no gaps, no duplicated footer.
 */

document.addEventListener('DOMContentLoaded', async () => {

    // Chrome's canvas limits are 32767 px per side and about 268M pixels.
    // Stay below both so tall pages on HiDPI screens do not come out blank.
    const MAX_CANVAS_DIM = 32000;
    const MAX_CANVAS_AREA = 120 * 1000 * 1000;

    // jsPDF cannot create pages larger than 14400 units.
    const MAX_PDF_PAGE_PT = 14000;

    // Keep the JPG export high quality. The preview and PDF use PNG so text
    // and fine UI edges remain lossless.
    const JPEG_QUALITY = 0.98;


    const imgEl = document.getElementById('screenshot-img');
    const loader = document.getElementById('loader');
    const main = document.getElementById('main');
    const downloadBtn = document.getElementById('downloadPngBtn');
    const copyBtn = document.getElementById('copyBtn');
    const pdfBtn = document.getElementById('pdfBtn');
    const cropBtn = document.getElementById('cropBtn');
    const applyCropBtn = document.getElementById('applyCropBtn');
    const cancelCropBtn = document.getElementById('cancelCropBtn');
    const cropLayer = document.getElementById('cropLayer');
    const cropSelection = document.getElementById('cropSelection');
    const toastEl = document.getElementById('toast');

    let toastTimer = null;

    function toast(message, ms = 3000) {
        toastEl.textContent = message;
        toastEl.style.display = 'block';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toastEl.style.display = 'none'; }, ms);
    }

    const toBlob = (canvas, type, quality) =>
        new Promise(resolve => canvas.toBlob(resolve, type, quality));


    // ========================================================
    // STITCH
    // ========================================================

    async function stitch(capture) {

        const { slices, viewportHeight } = capture;

        if (!Array.isArray(slices) || slices.length === 0) {
            throw new Error('No screenshot slices found');
        }

        const bitmaps = [];

        try {

            for (const slice of slices) {
                bitmaps.push(await createImageBitmap(slice.blob));
            }

            const physicalWidth = bitmaps[0].width;
            const physicalHeight = bitmaps[0].height;

            // Physical pixels per CSS pixel, derived from the real image
            // size rather than assuming DPR = 1.
            const scale = physicalHeight / viewportHeight;

            const fullWidth = physicalWidth;
            const fullHeight = Math.ceil(capture.height * scale);

            // Shrink only when the browser could not make the canvas.
            const shrink = Math.min(
                1,
                MAX_CANVAS_DIM / fullWidth,
                MAX_CANVAS_DIM / fullHeight,
                Math.sqrt(MAX_CANVAS_AREA / (fullWidth * fullHeight))
            );

            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.floor(fullWidth * shrink));
            canvas.height = Math.max(1, Math.floor(fullHeight * shrink));

            const ctx = canvas.getContext('2d');

            // JPEG has no transparency: anything undrawn would be black.
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            // Each slice overlaps the previous viewport. Keep the earlier
            // pixels for that overlap and draw only the newly exposed lower
            // part of later slices. This prevents fixed app chrome from
            // being stamped into every segment and preserves the page pixels
            // hidden underneath sticky headers in the later viewports.
            slices.forEach((slice, i) => {

                const previousEnd = i > 0
                    ? slices[i - 1].offset + viewportHeight
                    : slice.offset;
                const cropTopCss = i > 0
                    ? Math.min(viewportHeight, Math.max(0, previousEnd - slice.offset))
                    : 0;
                const cropTop = Math.min(
                    bitmaps[i].height,
                    Math.floor(cropTopCss * scale)
                );
                const sourceHeight = bitmaps[i].height - cropTop;
                const y = Math.floor((slice.offset + cropTopCss) * scale * shrink);

                // +1 px overlap hides rounding seams when shrinking.
                const h = Math.ceil(sourceHeight * shrink) + 1;

                if (sourceHeight > 0) {
                    ctx.drawImage(
                        bitmaps[i],
                        0, cropTop, physicalWidth, sourceHeight,
                        0, y, canvas.width, h
                    );
                }
            });

            return {
                canvas,
                shrink,
                // CSS pixel size of the page, used for the PDF page size.
                cssWidth: canvas.width / (scale * shrink),
                pxPerCss: scale * shrink
            };

        } finally {
            bitmaps.forEach(b => b.close && b.close());
        }
    }


    // ========================================================
    // EXPORT HELPERS
    // ========================================================

    function fileBase(capture) {

        let host = 'page';

        try {
            host = new URL(capture.url).hostname || 'page';
        } catch (_) {}

        const d = new Date(capture.createdAt || Date.now());
        const pad = n => String(n).padStart(2, '0');

        const stamp =
            `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_` +
            `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;

        return `screenshot-${host.replace(/[^a-z0-9.-]/gi, '_')}-${stamp}`;
    }


    function saveBlob(blob, filename) {

        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');

        link.href = url;
        link.download = filename;
        link.click();

        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }


    // ========================================================
    // MAIN
    // ========================================================

    try {

        const capture = await FPStore.load();

        if (!capture || !Array.isArray(capture.slices)) {
            throw new Error('No screenshot data found. Please capture again.');
        }

        const result = await stitch(capture);
        const { canvas } = result;

        let activeCanvas = canvas;
        let pngBlob = await toBlob(activeCanvas, 'image/png');
        let jpegBlob = await toBlob(activeCanvas, 'image/jpeg', JPEG_QUALITY);

        if (!jpegBlob || !pngBlob) {
            throw new Error('Could not encode the screenshot.');
        }

        let previewUrl = URL.createObjectURL(pngBlob);

        imgEl.addEventListener('load', () => {
            loader.style.display = 'none';
            main.style.display = 'flex';
        }, { once: true });

        imgEl.src = previewUrl;

        if (result.shrink < 1) {
            toast(
                `Very large page: image scaled to ${Math.round(result.shrink * 100)}% ` +
                'to fit browser limits.',
                6000
            );
        }

        // ====================================================
        // CROP
        // ====================================================

        let cropMode = false;
        let cropApplied = false;
        let dragStart = null;
        let selectedRect = null;

        const normalActionButtons = [copyBtn, downloadBtn, pdfBtn];

        function setCropControls(active) {
            cropMode = active;
            cropLayer.classList.toggle('active', active);
            cropSelection.style.display = 'none';
            selectedRect = null;
            dragStart = null;
            normalActionButtons.forEach(button => {
                button.style.display = active ? 'none' : 'inline-flex';
            });
            cropBtn.style.display = active ? 'none' : 'inline-flex';
            applyCropBtn.style.display = active ? 'inline-flex' : 'none';
            cancelCropBtn.style.display = active ? 'inline-flex' : 'none';
            applyCropBtn.disabled = true;
        }

        function drawCropRect(x1, y1, x2, y2) {
            const left = Math.min(x1, x2);
            const top = Math.min(y1, y2);
            const width = Math.abs(x2 - x1);
            const height = Math.abs(y2 - y1);
            cropSelection.style.left = `${left}px`;
            cropSelection.style.top = `${top}px`;
            cropSelection.style.width = `${width}px`;
            cropSelection.style.height = `${height}px`;
            cropSelection.style.display = width > 0 && height > 0 ? 'block' : 'none';
            selectedRect = width >= 8 && height >= 8 ? { left, top, width, height } : null;
            applyCropBtn.disabled = !selectedRect;
        }

        function pointerPosition(event) {
            const bounds = cropLayer.getBoundingClientRect();
            return {
                x: Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)),
                y: Math.max(0, Math.min(bounds.height, event.clientY - bounds.top))
            };
        }

        cropLayer.addEventListener('pointerdown', event => {
            if (!cropMode || event.button !== 0) return;
            event.preventDefault();
            dragStart = pointerPosition(event);
            drawCropRect(dragStart.x, dragStart.y, dragStart.x, dragStart.y);
            cropLayer.setPointerCapture(event.pointerId);
        });

        cropLayer.addEventListener('pointermove', event => {
            if (!cropMode || !dragStart) return;
            const position = pointerPosition(event);
            drawCropRect(dragStart.x, dragStart.y, position.x, position.y);
        });

        cropLayer.addEventListener('pointerup', event => {
            if (!cropMode || !dragStart) return;
            const position = pointerPosition(event);
            drawCropRect(dragStart.x, dragStart.y, position.x, position.y);
            dragStart = null;
        });

        cropBtn.addEventListener('click', async () => {
            if (cropApplied) {
                try {
                    const originalPng = await toBlob(canvas, 'image/png');
                    const originalJpeg = await toBlob(canvas, 'image/jpeg', JPEG_QUALITY);
                    if (!originalPng || !originalJpeg) throw new Error('Could not restore the full screenshot.');
                    const oldPreviewUrl = previewUrl;
                    previewUrl = URL.createObjectURL(originalPng);
                    imgEl.addEventListener('load', () => URL.revokeObjectURL(oldPreviewUrl), { once: true });
                    imgEl.src = previewUrl;
                    activeCanvas = canvas;
                    pngBlob = originalPng;
                    jpegBlob = originalJpeg;
                    cropApplied = false;
                    cropBtn.querySelector('span').textContent = 'Crop';
                    cropBtn.setAttribute('aria-label', 'Crop screenshot');
                    toast('Full screenshot restored');
                } catch (error) {
                    console.error('Reset crop failed:', error);
                    toast('Could not restore the full screenshot.', 4000);
                }
                return;
            }

            setCropControls(true);
            toast('Drag across the screenshot to choose what to keep.');
        });

        cancelCropBtn.addEventListener('click', () => setCropControls(false));

        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && cropMode) setCropControls(false);
        });

        applyCropBtn.addEventListener('click', async () => {
            if (!selectedRect) return;
            applyCropBtn.disabled = true;

            try {
                const layerBounds = cropLayer.getBoundingClientRect();
                const imageBounds = imgEl.getBoundingClientRect();
                const displayOffsetX = imageBounds.left - layerBounds.left;
                const displayOffsetY = imageBounds.top - layerBounds.top;
                const scaleX = activeCanvas.width / imageBounds.width;
                const scaleY = activeCanvas.height / imageBounds.height;
                const sx = Math.max(0, Math.floor((selectedRect.left - displayOffsetX) * scaleX));
                const sy = Math.max(0, Math.floor((selectedRect.top - displayOffsetY) * scaleY));
                const sw = Math.min(activeCanvas.width - sx, Math.ceil(selectedRect.width * scaleX));
                const sh = Math.min(activeCanvas.height - sy, Math.ceil(selectedRect.height * scaleY));

                if (sw < 1 || sh < 1) throw new Error('Select a larger area of the screenshot.');

                const croppedCanvas = document.createElement('canvas');
                croppedCanvas.width = sw;
                croppedCanvas.height = sh;
                croppedCanvas.getContext('2d').drawImage(activeCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

                const croppedPng = await toBlob(croppedCanvas, 'image/png');
                const croppedJpeg = await toBlob(croppedCanvas, 'image/jpeg', JPEG_QUALITY);
                if (!croppedPng || !croppedJpeg) throw new Error('Could not create the cropped screenshot.');

                const oldPreviewUrl = previewUrl;
                previewUrl = URL.createObjectURL(croppedPng);
                imgEl.addEventListener('load', () => URL.revokeObjectURL(oldPreviewUrl), { once: true });
                imgEl.src = previewUrl;
                activeCanvas = croppedCanvas;
                pngBlob = croppedPng;
                jpegBlob = croppedJpeg;
                cropApplied = true;
                cropBtn.querySelector('span').textContent = 'Reset crop';
                cropBtn.setAttribute('aria-label', 'Restore full screenshot');
                setCropControls(false);
                toast('Crop applied to preview and exports');
            } catch (error) {
                console.error('Crop failed:', error);
                toast(error?.message || 'Could not crop the screenshot.', 4000);
                applyCropBtn.disabled = false;
            }
        });


        // ====================================================
        // DOWNLOAD
        // ====================================================

        downloadBtn.addEventListener('click', () => {
            saveBlob(jpegBlob, fileBase(capture) + '.jpg');
        });


        // ====================================================
        // COPY
        // ====================================================

        copyBtn.addEventListener('click', async () => {

            try {

                await navigator.clipboard.write([
                    new ClipboardItem({ 'image/png': pngBlob })
                ]);

                toast('Copied to clipboard');

            } catch (error) {
                console.error('Copy failed:', error);
                toast('Failed to copy image to clipboard.', 4000);
            }
        });


        // ====================================================
        // PDF
        // ====================================================

        pdfBtn.addEventListener('click', async () => {

            try {

                if (!window.jspdf || !window.jspdf.jsPDF) {
                    throw new Error('jsPDF is not available');
                }

                const { jsPDF } = window.jspdf;

                // One PDF page is as wide as the page was in CSS pixels.
                // A very tall screenshot is split over several pages.
                const pageWidthPt = activeCanvas.width / result.pxPerCss;
                const chunkPx = Math.floor(MAX_PDF_PAGE_PT * result.pxPerCss);

                let pdf = null;

                for (let y = 0; y < activeCanvas.height; y += chunkPx) {

                    const h = Math.min(chunkPx, activeCanvas.height - y);
                    const pageHeightPt = h / result.pxPerCss;
                    const orientation = pageWidthPt > pageHeightPt ? 'landscape' : 'portrait';

                    let imageSource = activeCanvas;
                    let dataUrl;

                    if (activeCanvas.height > chunkPx) {
                        const part = document.createElement('canvas');
                        part.width = activeCanvas.width;
                        part.height = h;
                        part.getContext('2d').drawImage(activeCanvas, 0, -y);
                        imageSource = part;
                    }

                    dataUrl = imageSource.toDataURL('image/png');

                    if (!pdf) {
                        pdf = new jsPDF({
                            orientation,
                            unit: 'pt',
                            format: [pageWidthPt, pageHeightPt],
                            compress: true
                        });
                    } else {
                        pdf.addPage([pageWidthPt, pageHeightPt], orientation);
                    }

                    pdf.addImage(dataUrl, 'PNG', 0, 0, pageWidthPt, pageHeightPt);
                }

                pdf.save(fileBase(capture) + '.pdf');

            } catch (error) {
                console.error('PDF failed:', error);
                toast('PDF generation failed.', 4000);
            }
        });

        [downloadBtn, copyBtn, pdfBtn, cropBtn].forEach(b => { b.disabled = false; });

    } catch (error) {

        console.error('Result page error:', error);

        loader.textContent = 'Error: ' + (error?.message || 'Unknown error');
    }

});
