/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { test, expect } from "../../element-web-test";

test.use({ displayName: "Andrea" });

test("reorders video message cameras without choosing the selfie camera for zoom", async ({ app, user, page }) => {
    await page.evaluate(() => {
        Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
            configurable: true,
            value: async () =>
                ["Tele", "Wide", "Selfie"].map((label) => ({ kind: "videoinput", deviceId: label, label })),
        });
    });
    const settings = await app.settings.openUserSettings("Voice & Video");
    const list = settings.getByRole("list", { name: "Camera order for zoom" });
    await list.getByRole("checkbox", { name: "Tele" }).check();
    await list.getByRole("checkbox", { name: "Wide" }).check();
    await list.getByRole("button", { name: "Move Wide up" }).click();
    await app.settings.switchTab("Preferences");
    await expect(list).not.toBeVisible();
    await app.settings.switchTab("Voice & Video");
    await expect(list.getByRole("checkbox").first()).toHaveAccessibleName("Wide");
    await expect(list.getByRole("checkbox", { name: "Tele" })).toBeChecked();
    await expect(list.getByRole("checkbox", { name: "Wide" })).toBeChecked();
    await expect(list.getByRole("checkbox", { name: "Selfie" })).not.toBeChecked();
});
