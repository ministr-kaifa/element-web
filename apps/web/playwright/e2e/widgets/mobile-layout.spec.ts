/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { test, expect } from "../../element-web-test";

test.use({ displayName: "Mike", hasTouch: true });

test("pinning two widgets keeps a usable timeline and preserves both frames on a phone", async ({
    page,
    app,
    user,
    webserver,
}) => {
    const name = "Mobile room";
    const roomId = await app.client.createRoom({ name });
    const url = webserver.start(`<!doctype html>
        <button onclick="this.textContent='Activated'">Activate</button>
        <script>
            window.onmessage = ({ data, origin }) => {
                if (data.action === "capabilities") {
                    window.parent.postMessage({ ...data, response: { capabilities: [] } }, origin);
                }
            };
        </script>`);
    for (const id of ["Alpha", "Beta"]) {
        await app.client.sendStateEvent(
            roomId,
            "im.vector.modular.widgets",
            { id, name: id, type: "demo", creatorUserId: user.userId, url },
            id,
        );
    }

    // Open using the desktop helper (it looks for the resizable sidebar), then narrow the viewport.
    await app.viewRoomByName(name);
    await page.setViewportSize({ width: 375, height: 812 });
    const back = page.getByRole("button", { name: "Room list", exact: true });
    const extensions = page.getByRole("button", { name: "Extensions", exact: true });
    const toasts = page.locator(".mx_Toast_toast", { hasText: "Enable desktop notifications" });
    await page.addLocatorHandler(toasts, () => toasts.getByRole("button", { name: "Dismiss" }).tap());
    await expect(page.getByTestId("room-list")).toBeHidden();
    for (const id of ["Alpha", "Beta"]) {
        await extensions.tap();
        const row = page.locator(".mx_ExtensionsCard_Button", { hasText: id });
        await row.getByRole("button", { name: "Pin", exact: true }).tap();
        await expect(page.locator(`iframe[title="${id}"]`)).toBeVisible();
        await expect(page.getByTestId("timeline")).toBeVisible();
        await page.frameLocator(`iframe[title="${id}"]`).getByText("Activate", { exact: true }).tap();
    }
    const alpha = page.getByRole("button", { name: "Alpha", exact: true });
    await alpha.tap();
    await expect(alpha).toHaveAttribute("aria-pressed", "true");
    await expect(page.frameLocator('iframe[title="Alpha"]').getByText("Activated")).toBeVisible();
    await expect(page.locator('iframe[title="Beta"]')).toBeHidden();

    await page.setViewportSize({ width: 320, height: 560 });
    await expect(page.locator(".mx_MessageComposer")).toBeInViewport();
    await expect(page.getByTestId("timeline")).toBeInViewport();
    await back.tap();
    await page.getByRole("button", { name: "Open room " + name }).tap();
    await expect(alpha).toBeVisible();

    await extensions.tap();
    await page.getByRole("button", { name: "Unpin", exact: true }).first().tap();
    await expect(page.getByRole("button", { name: "Unpin", exact: true })).toHaveCount(1);
    await page.getByTestId("base-card-close-button").tap();
    await expect(page.locator(".mx_MobileLayout_widgets")).toHaveCount(0);
    await expect(page.getByTestId("timeline")).toBeInViewport();
});
