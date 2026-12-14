/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { onTestFinished, vi } from "vitest";

import { MOBILE_LAYOUT_QUERY } from "../../utils/mobileLayout";

/** Match the single-pane breakpoint without altering other capabilities or preferences. */
export function mockMobileLayout(): void {
    const matchMedia = window.matchMedia.bind(window);
    const spy = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
        const media = matchMedia(query);
        if (query === MOBILE_LAYOUT_QUERY) Object.defineProperty(media, "matches", { value: true });
        return media;
    });
    onTestFinished(() => spy.mockRestore());
}
