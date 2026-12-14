/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from "vitest";
import { mockMobileLayout } from "test-utils/mobileLayout";

import { trackMobileViewport } from "./mobileLayout";

afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty("--mx-viewport-height");
    document.documentElement.style.removeProperty("--mx-viewport-top");
});

it("keeps the input above the virtual keyboard without interfering with pinch zoom", () => {
    mockMobileLayout();
    const viewport = Object.assign(new EventTarget(), { height: 812, offsetTop: 0, scale: 1 });
    vi.stubGlobal("visualViewport", viewport);
    trackMobileViewport();
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--mx-viewport-height")).toBe("812px");
    viewport.height = 462;
    viewport.dispatchEvent(new Event("resize"));
    expect(style.getPropertyValue("--mx-viewport-height")).toBe("462px");
    viewport.offsetTop = 90;
    viewport.dispatchEvent(new Event("scroll"));
    expect(style.getPropertyValue("--mx-viewport-top")).toBe("90px");
    viewport.scale = 1.5;
    viewport.dispatchEvent(new Event("resize"));
    expect(style.getPropertyValue("--mx-viewport-height")).toBe("");
    expect(style.getPropertyValue("--mx-viewport-top")).toBe("");
});
