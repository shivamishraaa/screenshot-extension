/**
 * background.js - The Orchestrator
 *
 * Injects content.js, walks down the page in viewport-sized steps and
 * captures each step. The ACTUAL scroll position is stored with every
 * screenshot so result.js can stitch them without gaps or duplicates.
 *
 * Slices are saved to IndexedDB (see store.js), not kept in memory or
 * sent through messaging.
 */

importScripts('store.js');


// chrome.tabs.captureVisibleTab is limited to 2 calls per second.
const MIN_CAPTURE_INTERVAL_MS = 600;

// Safety limit for infinite-scroll pages.
const MAX_SLICES = 80;

let capturing = false;
let lastCaptureAt = 0;


chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

    if (request.action === 'START_CAPTURE') {
        startCapture(request.tabId, request.windowId).then(sendResponse);
        return true;
    }

});


const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));


function sendToTab(tabId, message) {
    return chrome.tabs.sendMessage(tabId, message).then(response => {
        if (!response || response.error) {
            throw new Error(response?.error || 'No response from page');
        }
        return response;
    });
}


async function injectContentScript(tabId) {
    try {
        await chrome.scripting.executeScript({
            target: { tabId },
            files: ['content.js']
        });
    } catch (error) {
        throw new Error(
            'This page cannot be captured. Browser pages (chrome://), the ' +
            'Chrome Web Store and the built-in PDF viewer are restricted.'
        );
    }
}


async function captureTab(tabId, windowId) {

    // If the user switched tabs, captureVisibleTab would photograph the
    // wrong page.
    const tab = await chrome.tabs.get(tabId);

    if (!tab.active) {
        throw new Error('The tab was switched during capture. Please try again.');
    }

    const wait = MIN_CAPTURE_INTERVAL_MS - (Date.now() - lastCaptureAt);

    if (wait > 0) {
        await sleep(wait);
    }

    for (let attempt = 0; ; attempt++) {

        try {
            lastCaptureAt = Date.now();
            return await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
        }

        catch (error) {

            const quota = /quota|MAX_CAPTURE/i.test(error?.message || '');

            if (!quota || attempt >= 3) {
                throw error;
            }

            await sleep(1000);
        }
    }
}


async function startCapture(tabId, windowId) {

    if (capturing) {
        return { success: false, error: 'A capture is already running.' };
    }

    capturing = true;

    let prepared = false;

    try {

        if (!tabId) {
            throw new Error('No active tab found');
        }

        // ----------------------------------------------------
        // 1. Inject + prepare
        // ----------------------------------------------------

        await injectContentScript(tabId);

        const info = await sendToTab(tabId, { action: 'FPS_PREPARE' });
        prepared = true;

        const viewportHeight = Number(info.viewportHeight);
        let height = Number(info.height);

        if (!viewportHeight || !height) {
            throw new Error('Invalid page dimensions');
        }


        // ----------------------------------------------------
        // 2. Capture loop
        // ----------------------------------------------------

        const slices = [];
        let offset = 0;
        let previousActual = -1;
        const overlap = Math.min(200, Math.floor(viewportHeight * 0.2));
        const scrollStep = Math.max(1, viewportHeight - overlap);

        for (let i = 0; i < MAX_SLICES; i++) {

            const scrolled = await sendToTab(tabId, { action: 'FPS_SCROLL', offset });

            const actualOffset = scrolled.actualOffset;

            // Trust the actual scroll position, not the page's reported
            // height. Some app pages under-report their height until they
            // have been scrolled or lazily rendered. If this request did not
            // advance the page, the previous slice was the last one.
            if (i > 0 && actualOffset <= previousActual + 1) {
                break;
            }

            const dataUrl = await captureTab(tabId, windowId);
            const blob = await (await fetch(dataUrl)).blob();

            slices.push({ blob, offset: actualOffset });

            // Re-measure AFTER the capture: lazy-loaded pages grow.
            height = (await sendToTab(tabId, { action: 'FPS_MEASURE' })).height;

            chrome.runtime.sendMessage({
                action: 'CAPTURE_PROGRESS',
                progress: Math.min(99, Math.round(((actualOffset + viewportHeight) / height) * 100)),
                slice: slices.length,
                offset: actualOffset,
                height,
                scrollerType: info.scrollerType,
                scrollerTag: info.scrollerTag
            }).catch(() => {});

            previousActual = actualOffset;
            // Keep a deliberate overlap so seams can be covered and fixed
            // UI is not duplicated at every exact viewport boundary.
            offset = actualOffset + scrollStep;
        }


        // ----------------------------------------------------
        // 3. Restore the page before anything else happens
        // ----------------------------------------------------

        await sendToTab(tabId, { action: 'FPS_RESTORE' }).catch(error =>
            console.warn('Could not restore page:', error)
        );
        prepared = false;


        // ----------------------------------------------------
        // 4. Save + open result page
        // ----------------------------------------------------

        const lastOffset = slices[slices.length - 1].offset;

        await FPStore.save({
            slices,
            width: info.width,
            viewportHeight,
            // Exactly what the slices cover.
            height: lastOffset + viewportHeight,
            dpr: info.dpr,
            url: info.url,
            title: info.title,
            createdAt: Date.now()
        });

        console.log('[Full Page Screenshot] Capture complete:', {
            slices: slices.length,
            viewportHeight,
            offsets: slices.map(s => s.offset)
        });

        const tab = await chrome.tabs.get(tabId);

        await chrome.tabs.create({
            url: chrome.runtime.getURL('result.html'),
            index: tab.index + 1
        });

        return { success: true };
    }

    catch (error) {

        console.error('Capture Orchestrator Error:', error);

        if (prepared) {
            await sendToTab(tabId, { action: 'FPS_RESTORE' }).catch(() => {});
        }

        return { success: false, error: error?.message || 'Capture failed' };
    }

    finally {
        capturing = false;
    }
}
