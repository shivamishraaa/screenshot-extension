/**
 * popup.js - The Presenter
 * Starts the capture as soon as the popup opens and shows progress.
 */

document.addEventListener('DOMContentLoaded', () => {

    const stage = document.querySelector('.stage');
    const troubleshootDiv = document.getElementById('troubleshoot');
    const statusEl = document.getElementById('status');
    const progressBar = document.getElementById('captureProgress');
    const progressValue = document.getElementById('progressValue');
    const progressTrack = document.querySelector('[role="progressbar"]');
    const retryBtn = document.getElementById('retryBtn');

    chrome.runtime.onMessage.addListener(request => {
        if (request.action === 'CAPTURE_PROGRESS') {
            statusEl.textContent = 'Capturing full page…';
            const progress = Math.max(0, Math.min(100, Number(request.progress) || 0));
            progressBar.style.width = `${progress}%`;
            progressValue.textContent = `${progress}%`;
            progressTrack.setAttribute('aria-valuenow', String(progress));
        }
    });

    function setScanning(on) {
        stage.classList.toggle('is-scanning', on);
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
        statusEl.textContent = 'Preparing full page capture…';
        progressValue.textContent = '0%';
        progressBar.style.width = '4%';
        progressTrack.setAttribute('aria-valuenow', '0');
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
            progressBar.style.width = '100%';
            progressValue.textContent = '100%';
            progressTrack.setAttribute('aria-valuenow', '100');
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
