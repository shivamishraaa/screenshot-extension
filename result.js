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

    // A modest quality increase sharpens UI text while keeping JPG output
    // compressed. PNG copy remains lossless and unaffected.
    const JPEG_QUALITY = 0.9;


    const imgEl = document.getElementById('screenshot-img');
    const loader = document.getElementById('loader');
    const main = document.getElementById('main');
    const downloadBtn = document.getElementById('downloadPngBtn');
    const copyBtn = document.getElementById('copyBtn');
    const pdfBtn = document.getElementById('pdfBtn');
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

        const jpegBlob = await toBlob(canvas, 'image/jpeg', JPEG_QUALITY);

        if (!jpegBlob) {
            throw new Error('Could not encode the screenshot.');
        }

        const jpegUrl = URL.createObjectURL(jpegBlob);

        imgEl.onload = () => {
            loader.style.display = 'none';
            main.style.display = 'flex';
        };

        imgEl.src = jpegUrl;

        if (result.shrink < 1) {
            toast(
                `Very large page: image scaled to ${Math.round(result.shrink * 100)}% ` +
                'to fit browser limits.',
                6000
            );
        }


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

                // The clipboard only reliably supports PNG.
                const png = await toBlob(canvas, 'image/png');

                if (!png) {
                    throw new Error('Could not create PNG');
                }

                await navigator.clipboard.write([
                    new ClipboardItem({ 'image/png': png })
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
                const pageWidthPt = result.cssWidth;
                const chunkPx = Math.floor(MAX_PDF_PAGE_PT * result.pxPerCss);

                let pdf = null;

                for (let y = 0; y < canvas.height; y += chunkPx) {

                    const h = Math.min(chunkPx, canvas.height - y);
                    const pageHeightPt = h / result.pxPerCss;
                    const orientation = pageWidthPt > pageHeightPt ? 'landscape' : 'portrait';

                    let imageSource = canvas;
                    let dataUrl;

                    if (canvas.height > chunkPx) {
                        const part = document.createElement('canvas');
                        part.width = canvas.width;
                        part.height = h;
                        part.getContext('2d').drawImage(canvas, 0, -y);
                        imageSource = part;
                    }

                    dataUrl = imageSource.toDataURL('image/jpeg', JPEG_QUALITY);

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

                    pdf.addImage(dataUrl, 'JPEG', 0, 0, pageWidthPt, pageHeightPt);
                }

                pdf.save(fileBase(capture) + '.pdf');

            } catch (error) {
                console.error('PDF failed:', error);
                toast('PDF generation failed.', 4000);
            }
        });

        [downloadBtn, copyBtn, pdfBtn].forEach(b => { b.disabled = false; });

    } catch (error) {

        console.error('Result page error:', error);

        loader.textContent = 'Error: ' + (error?.message || 'Unknown error');
    }

});
