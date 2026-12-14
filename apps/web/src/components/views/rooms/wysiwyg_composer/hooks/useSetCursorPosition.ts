/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type RefObject, useEffect } from "react";

import { setCursorPositionAtTheEnd } from "./utils";
import { useComposerContext } from "../ComposerContext";
import { MOBILE_LAYOUT_QUERY } from "../../../../../utils/mobileLayout";

export function useSetCursorPosition(disabled: boolean, ref: RefObject<HTMLDivElement | null>): void {
    const { editorStateTransfer } = useComposerContext();
    useEffect(() => {
        // An explicit edit still focuses the editor; merely opening a timeline does not.
        if (!editorStateTransfer && window.matchMedia(MOBILE_LAYOUT_QUERY).matches) return;
        if (ref.current && !disabled) {
            setCursorPositionAtTheEnd(ref.current);
        }
    }, [ref, disabled, editorStateTransfer]);
}
