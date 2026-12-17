/**
 * popup.js - The Presenter
 * Starts the capture as soon as the popup opens and shows progress.
 */

document.addEventListener('DOMContentLoaded', () => {

    const pageContent = document.getElementById('pageContent');
    const troubleshootDiv = document.getElementById('troubleshoot');
    const statusEl = document.getElementById('status');
    const retryBtn = document.getElementById('retryBtn');

    chrome.runtime.onMessage.addListener(request => {
        if (request.action === 'CAPTURE_PROGRESS') {
            const scroller = request.scrollerTag === 'document'
                ? 'document'
                : `${request.scrollerTag} area`;
            statusEl.textContent =
                `Slice ${request.slice} · ${scroller} · ` +
                `${request.offset}/${request.height}px · ${request.progress}%`;
        }
    });

    function setScanning(on) {
        pageContent.classList.toggle('scrolling', on);
    }

    function showError(message) {
        setScanning(false);
        statusEl.style.display = 'none';
        troubleshootDiv.querySelector('p').textContent = message;
        troubleshootDiv.style.display = 'block';
    }

    async function triggerCapture() {

        troubleshootDiv.style.display = 'none';
        statusEl.style.display = 'block';
        statusEl.textContent = 'Capturing page...';
        setScanning(true);

        try {

            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

            if (!tab || !tab.id) {
                throw new Error('No active tab found');
            }

            const response = await chrome.runtime.sendMessage({
                action: 'START_CAPTURE',
                tabId: tab.id,
                windowId: tab.windowId
            });

            if (!response || !response.success) {
                throw new Error(response?.error || 'Capture process failed');
            }

            setScanning(false);
            statusEl.textContent = 'Done';
            window.close();

        } catch (err) {
            console.error('Capture failed:', err);
            showError(err.message || 'Please try again.');
        }
    }

    retryBtn.addEventListener('click', triggerCapture);

    // AUTO-START
    triggerCapture();
});
