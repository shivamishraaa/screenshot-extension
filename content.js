/**
 * content.js - The Executor
 *
 * Injected on demand by background.js (chrome.scripting.executeScript),
 * so it also works on tabs that were open before the extension loaded.
 *
 * Handles:
 * - Page preparation (scroller detection, scrollbar hiding)
 * - Precise scrolling, reporting the ACTUAL scroll position
 * - Fixed/sticky element suppression for every slice after the first
 * - Full restoration of the page (styles AND original scroll position)
 */

(function () {

    // Replace our previous listener when the extension injects an updated
    // script into an already-open tab. A boolean guard kept stale code alive
    // after extension reloads and made fixes appear to have no effect.
    if (window.__fpsContentMessageListener) {
        chrome.runtime.onMessage.removeListener(window.__fpsContentMessageListener);
    }


    const STYLE_ID = '__fps-style';
    const SCROLLER_ATTR = 'data-fps-scroller';

    // Everything we change is recorded here so it can be undone.
    // null when the page is not prepared.
    let state = null;


    const messageListener = (request, sender, sendResponse) => {

        const handlers = {
            FPS_PREPARE: prepare,
            FPS_SCROLL: () => scrollTo(request),
            FPS_MEASURE: () => ({ height: measureHeight() }),
            FPS_RESTORE: restore
        };

        const handler = handlers[request.action];

        if (!handler) {
            return false;
        }

        Promise.resolve()
            .then(handler)
            .then(sendResponse)
            .catch(error => {
                console.error('[Full Page Screenshot]', error);
                sendResponse({ error: error?.message || String(error) });
            });

        return true;
    };

    chrome.runtime.onMessage.addListener(messageListener);
    window.__fpsContentMessageListener = messageListener;


    // ============================================================
    // SCROLLER DETECTION
    // ============================================================

    function getPageElements() {
        const elements = [];
        const roots = [document];

        while (roots.length) {
            const root = roots.pop();
            for (const el of root.querySelectorAll('*')) {
                elements.push(el);
                if (el.shadowRoot) {
                    roots.push(el.shadowRoot);
                }
            }
        }

        return elements;
    }

    // Most pages scroll the document. Some apps instead lock the document
    // (height: 100vh; overflow: hidden) and scroll an inner container.
    function findInnerScroller() {
        const vh = window.innerHeight;
        let best = null;
        let bestRange = 0;

        for (const el of getPageElements()) {

            const range = el.scrollHeight - el.clientHeight;

            if (range <= 1) {
                continue;
            }

            // App shells sometimes use overflow:hidden to disable wheel or
            // scrollbar input while still exposing a programmatic scrollTop.
            // Facebook uses this pattern for parts of its page layout.
            if (!/(auto|scroll|overlay|hidden)/.test(getComputedStyle(el).overflowY)) {
                continue;
            }

            const rect = el.getBoundingClientRect();

            // Only accept containers that fill most of the viewport.
            if (
                rect.width < window.innerWidth * 0.5 ||
                rect.height < vh * 0.5
            ) {
                continue;
            }

            // Prefer the element with the most scrollable content. The
            // document can report a tall scrollHeight on app pages even
            // when scrolling the document itself is locked.
            if (range > bestRange) {
                best = el;
                bestRange = range;
            }
        }

        return best ? { el: best, isRoot: false } : null;
    }


    function findScroller() {
        const root = document.scrollingElement || document.documentElement;
        const inner = findInnerScroller();

        // Use an inner scroller when it clearly owns more scrollable
        // content than the document. This covers app layouts that leave
        // the document tall but lock its actual scroll position.
        const rootRange = Math.max(0, root.scrollHeight - window.innerHeight);
        const innerRange = inner ? inner.el.scrollHeight - inner.el.clientHeight : 0;

        if (inner && innerRange > rootRange + 1) {
            return inner;
        }

        return { el: root, isRoot: true };
    }


    function getScrollY() {
        return state.scroller.isRoot
            ? Math.round(window.scrollY || window.pageYOffset || 0)
            : Math.round(state.scroller.el.scrollTop);
    }


    function setScrollY(y) {
        if (state.scroller.isRoot) {
            window.scrollTo(0, y);
        } else {
            state.scroller.el.scrollTop = y;
        }
    }


    // ============================================================
    // MEASURE
    // ============================================================

    function measureHeight() {

        if (!state) {
            return 0;
        }

        const { el, isRoot } = state.scroller;

        if (isRoot) {

            const doc = document.documentElement;
            const body = document.body;

            return Math.max(
                body?.scrollHeight || 0,
                doc.scrollHeight || 0,
                body?.offsetHeight || 0,
                doc.offsetHeight || 0
            );
        }

        // Inner scroller: its content height, plus whatever part of the
        // viewport it does not cover.
        return el.scrollHeight + Math.max(0, window.innerHeight - el.clientHeight);
    }


    function setTemporaryPageStyle(el, property, value) {
        if (!el || !state) {
            return;
        }

        let saved = state.pageStyles.get(el);
        if (!saved) {
            saved = new Map();
            state.pageStyles.set(el, saved);
        }

        if (!saved.has(property)) {
            saved.set(property, {
                value: el.style.getPropertyValue(property),
                priority: el.style.getPropertyPriority(property)
            });
        }

        el.style.setProperty(property, value, 'important');
    }


    function restoreTemporaryPageStyles() {
        if (!state) {
            return;
        }

        for (const [el, properties] of state.pageStyles) {
            for (const [property, saved] of properties) {
                if (saved.value === '') {
                    el.style.removeProperty(property);
                } else {
                    el.style.setProperty(property, saved.value, saved.priority);
                }
            }
        }
    }


    // ============================================================
    // PREPARE
    // ============================================================

    async function prepare() {

        // Re-preparing an already prepared page: undo first so the
        // saved "original" values are never our own modifications.
        if (state) {
            restore();
        }

        state = {
            scroller: null,
            originalScroll: 0,
            originalRootScroll: Math.max(0, Number(window.scrollY) || 0),
            hidden: new Map(),       // element -> original inline values
            headerSamples: new Map(), // anchored UI -> last viewport position
            pageStyles: new Map(),
            style: null
        };

        // Match the overflow normalization used by mature scroll-and-stitch
        // capture tools. Some sites put the scroll lock on body, which can
        // leave window.scrollTo working only for a tiny reported range.
        setTemporaryPageStyle(document.body, 'overflow-y', 'visible');
        setTemporaryPageStyle(document.documentElement, 'overflow', 'hidden');

        state.scroller = findScroller();
        state.originalScroll = getScrollY();

        // Hide scrollbars (they would show up in every slice at a
        // different position) and disable smooth scrolling / snapping.
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            html { scrollbar-width: none !important; }
            *::-webkit-scrollbar { display: none !important; }
            html, body, [${SCROLLER_ATTR}] {
                scroll-behavior: auto !important;
                scroll-snap-type: none !important;
            }
        `;
        (document.head || document.documentElement).appendChild(style);
        state.style = style;

        if (!state.scroller.isRoot) {
            state.scroller.el.setAttribute(SCROLLER_ATTR, '');
        } else {
            // Check that the document's reported scroll range is real.
            // App shells can report a tall document while preventing window
            // scrolling, which otherwise makes capture stop after slice 1.
            const root = state.scroller.el;
            const rootRange = Math.max(0, root.scrollHeight - window.innerHeight);

            if (rootRange > 1) {
                window.scrollTo(0, Math.min(
                    state.originalRootScroll + window.innerHeight,
                    rootRange
                ));
                await new Promise(resolve =>
                    requestAnimationFrame(() => requestAnimationFrame(resolve))
                );

                const rootMoved = Math.abs(window.scrollY - state.originalRootScroll) > 1;
                window.scrollTo(0, state.originalRootScroll);

                if (!rootMoved) {
                    const inner = findInnerScroller();
                    if (inner) {
                        state.scroller = inner;
                        state.originalScroll = Math.max(0, Number(inner.el.scrollTop) || 0);
                        inner.el.setAttribute(SCROLLER_ATTR, '');
                    }
                }
            }
        }

        // Remember headers already anchored in the initial viewport. Sticky
        // headers that only become anchored after the first scroll are found
        // in scrollTo(), once their actual position can be measured.
        collectFixedElements();

        return {
            width: window.innerWidth,
            viewportHeight: window.innerHeight,
            height: measureHeight(),
            dpr: window.devicePixelRatio || 1,
            scrollerType: state.scroller.isRoot ? 'document' : 'inner',
            scrollerTag: state.scroller.isRoot ? 'document' : state.scroller.el.tagName.toLowerCase(),
            url: location.href,
            title: document.title
        };
    }


    // ============================================================
    // FIXED / STICKY ELEMENTS
    // ============================================================

    // Detect repeating chrome by geometry across scroll positions. Some
    // single-page apps keep headers and side menus in place without exposing
    // fixed or sticky positioning in computed styles. Require a shallow,
    // page-wide top bar or a tall panel on a viewport edge, then confirm it is
    // anchored before suppressing it on later slices.
    function collectFixedElements() {

        const scrollerEl = state.scroller.el;

        for (const el of getPageElements()) {

            if (state.hidden.has(el)) {
                continue;
            }

            // Never hide the page itself or the container that scrolls.
            if (
                el === document.documentElement ||
                el === document.body ||
                el.contains(scrollerEl)
            ) {
                continue;
            }

            const position = getComputedStyle(el).position;
            const rect = el.getBoundingClientRect();
            const isHeader = isCompactTopHeader(rect);
            const isSidePanel = isViewportSidePanel(rect);

            if (!isHeader && !isSidePanel) {
                continue;
            }

            const previous = state.headerSamples.get(el);
            const offset = getScrollY();
            const sameViewportPosition = previous &&
                Math.abs(previous.top - rect.top) <= 2 &&
                Math.abs(previous.left - rect.left) <= 2 &&
                Math.abs(previous.offset - offset) >= Math.max(80, window.innerHeight * 0.2);

            const stableCount = sameViewportPosition
                ? previous.stableCount + 1
                : 1;

            state.headerSamples.set(el, {
                top: rect.top,
                left: rect.left,
                offset,
                stableCount
            });

            const anchoredHeader = isHeader && (
                position === 'fixed' ||
                (position === 'sticky' && rect.top <= 200) ||
                stableCount >= 2
            );
            const anchoredSidePanel = isSidePanel && (
                position === 'fixed' ||
                (position === 'sticky' && rect.top <= Math.max(120, window.innerHeight * 0.15)) ||
                stableCount >= 2
            );

            if (anchoredHeader || anchoredSidePanel) {
                remember(el);
            }
        }
    }


    function isCompactTopHeader(rect) {
        const compactHeight = Math.min(200, window.innerHeight * 0.25);

        if (
            rect.bottom <= 0 ||
            rect.top < -20 ||
            rect.top > Math.min(240, window.innerHeight * 0.3) ||
            rect.width < window.innerWidth * 0.55 ||
            rect.height <= 0 ||
            rect.height > compactHeight
        ) {
            return false;
        }

        return true;
    }


    function isViewportSidePanel(rect) {
        const minWidth = Math.max(32, window.innerWidth * 0.035);
        const maxWidth = window.innerWidth * 0.5;
        const minHeight = window.innerHeight * 0.5;
        const nearViewportEdge = rect.left <= 24 || rect.right >= window.innerWidth - 24;

        return (
            rect.width >= minWidth &&
            rect.width <= maxWidth &&
            rect.height >= minHeight &&
            rect.top >= -40 &&
            rect.top <= Math.max(180, window.innerHeight * 0.2) &&
            rect.bottom >= window.innerHeight * 0.7 &&
            nearViewportEdge
        );
    }


    function remember(el) {

        const saved = {};

        for (const prop of ['visibility', 'pointer-events']) {
            saved[prop] = {
                value: el.style.getPropertyValue(prop),
                priority: el.style.getPropertyPriority(prop)
            };
        }

        state.hidden.set(el, saved);
    }


    function setFixedVisible(visible) {

        for (const [el, saved] of state.hidden) {

            if (!el.isConnected) {
                continue;
            }

            if (visible) {

                for (const prop in saved) {

                    if (saved[prop].value === '') {
                        el.style.removeProperty(prop);
                    } else {
                        el.style.setProperty(prop, saved[prop].value, saved[prop].priority);
                    }
                }

            } else {

                // visibility:hidden keeps layout intact (display:none
                // would shift the content).
                el.style.setProperty('visibility', 'hidden', 'important');
                el.style.setProperty('pointer-events', 'none', 'important');
            }
        }
    }


    // ============================================================
    // SCROLL
    // ============================================================

    async function scrollTo({ offset }) {

        if (!state) {
            throw new Error('Page was not prepared');
        }

        const target = Math.max(0, Number(offset) || 0);

        // The first slice shows the page as the user sees it. Every later
        // slice hides fixed/sticky UI so it is not repeated.
        if (target === 0) {
            setFixedVisible(true);
        } else {
            setFixedVisible(false);
        }

        setScrollY(target);

        // Wait for the scroll to be applied and for layout / lazy images.
        await new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))
        );
        await new Promise(resolve => setTimeout(resolve, 150));

        // Some single-page apps (including social pages) expose a tall
        // document but prevent it from scrolling. If the requested window
        // scroll did not happen, switch to the largest viewport-sized
        // scrollable element and retry the same offset there.
        if (state.scroller.isRoot && target > 0 && getScrollY() < target - 2) {
            const inner = findInnerScroller();
            if (inner) {
                state.scroller = inner;
                state.originalScroll = Math.max(0, Number(inner.el.scrollTop) || 0);
                inner.el.setAttribute(SCROLLER_ATTR, '');
                inner.el.scrollTop = target;
                await new Promise(resolve =>
                    requestAnimationFrame(() => requestAnimationFrame(resolve))
                );
                await new Promise(resolve => setTimeout(resolve, 150));
            }
        }

        if (target > 0) {
            // Many app headers (notably GSC and GA4) are position:sticky but
            // are not stuck at scrollY=0, so the initial scan cannot see
            // them. Discover them after the actual scroll, then hide for
            // this slice. The compact, wide filter excludes side menus.
            collectFixedElements();
            setFixedVisible(false);
        }

        return {
            actualOffset: Math.max(0, getScrollY()),
            height: measureHeight()
        };
    }


    // ============================================================
    // RESTORE
    // ============================================================

    function restore() {

        if (!state) {
            return { success: true };
        }

        setFixedVisible(true);

        state.style?.remove();

        restoreTemporaryPageStyles();

        if (!state.scroller.isRoot) {
            state.scroller.el.removeAttribute(SCROLLER_ATTR);
        }

        // Put the user back where they were. Do this after the styles
        // are removed so smooth scrolling cannot animate it.
        const savedScroll = state.originalScroll;
        const scroller = state.scroller;

        if (scroller.isRoot) {
            window.scrollTo(0, savedScroll);
        } else {
            scroller.el.scrollTop = savedScroll;
            window.scrollTo(0, state.originalRootScroll);
        }

        state = null;

        return { success: true };
    }

})();
