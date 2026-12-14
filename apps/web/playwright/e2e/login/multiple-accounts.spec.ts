/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, test } from "../../element-web-test";
import { logIntoElement } from "../crypto/utils";

/** Use actual login rather than the auto-login fixture, which re-seeds the same account on every navigation. */
test("switch between two saved accounts without creating new devices", async ({ page, credentials, homeserver }) => {
    test.slow();
    const second = await homeserver.registerUser("second_profile", "local-test-password", "Second profile");
    const avatar = page.getByRole("button", { name: "User menu" });
    const getDevice = () => page.evaluate(() => window.mxMatrixClientPeg.get().getDeviceId());
    await logIntoElement(page, credentials);
    await avatar.click();
    const firstDevice = await getDevice();
    await page.getByRole("menuitem", { name: "Add account" }).click();
    await expect(page.getByRole("button", { name: credentials.userId })).toBeVisible();
    await page.getByRole("textbox", { name: "Username" }).fill(second.userId);
    await page.getByPlaceholder("Password").fill(second.password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await avatar.click();
    const secondDevice = await getDevice();
    expect(secondDevice).not.toBe(firstDevice);

    for (const [userId, device] of [
        [credentials.userId, firstDevice],
        [second.userId, secondDevice],
    ] as const) {
        await page.getByRole("menuitem", { name: userId, exact: true }).click();
        await avatar.click();
        await expect(page.getByTestId("userId")).toHaveText(userId);
        expect(await getDevice()).toBe(device);
    }
});
