/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type RefObject, useMemo } from "react";

export function useComposerFunctions(
    ref: RefObject<HTMLDivElement | null>,
    setContent: (content: string) => void,
): {
    clear(): void;
    insertText(text: string): void;
} {
    return useMemo(
        () => ({
            clear: () => {
                if (ref.current) {
                    ref.current.innerHTML = "";
                }
            },
            insertText: (text: string) => {
                const editor = ref.current;
                const selection = document.getSelection();
                if (!editor || !selection) return;

                // DOM selection offsets belong to text nodes, not serialized HTML. A range keeps
                // adjacent entities, line breaks and mentions intact, and never parses inserted text.
                const range = selection.rangeCount ? selection.getRangeAt(0) : document.createRange();
                if (!editor.contains(range.commonAncestorContainer)) {
                    range.selectNodeContents(editor);
                    range.collapse(false);
                }
                range.deleteContents();
                const node = document.createTextNode(text);
                range.insertNode(node);
                selection.collapse(node, node.length);
                setContent(editor.innerHTML);
            },
        }),
        [ref, setContent],
    );
}
