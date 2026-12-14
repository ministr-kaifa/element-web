/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** Includes landscape phones. Keep the query in sync with _MobileLayout.pcss. */
export const MOBILE_LAYOUT_QUERY =
    "(max-width: 768px), (pointer: coarse) and (max-width: 960px) and (max-height: 540px)";

/** Follow the software keyboard on browsers which don't implement interactive-widget=resizes-content. */
export function trackMobileViewport(): void {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const style = document.documentElement.style;
    const mobile = window.matchMedia(MOBILE_LAYOUT_QUERY);
    const resize = (): void => {
        if (mobile.matches && viewport.scale === 1 && viewport.height > 0) {
            style.setProperty("--mx-viewport-height", `${viewport.height}px`);
            style.setProperty("--mx-viewport-top", `${viewport.offsetTop}px`);
        } else {
            // Let the browser pan the document normally during pinch zoom.
            style.removeProperty("--mx-viewport-height");
            style.removeProperty("--mx-viewport-top");
        }
    };
    // These handlers live for the whole application, including sign-in and recovery.
    mobile.addEventListener("change", resize);
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    resize();
}
