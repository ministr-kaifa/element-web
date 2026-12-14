/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import SettingController from "./SettingController";
import { SettingLevel } from "../SettingLevel";
import { MOBILE_LAYOUT_QUERY } from "../../utils/mobileLayout";

/** Only change the default; never override a device preference or deployment policy. */
export default class MobileRoomPreviewController extends SettingController {
    public getValueOverride(
        _level: SettingLevel,
        _roomId: string | null,
        _value: unknown,
        source: SettingLevel | null,
    ): boolean | null {
        return source === SettingLevel.DEFAULT && window.matchMedia(MOBILE_LAYOUT_QUERY).matches ? true : null;
    }
}
