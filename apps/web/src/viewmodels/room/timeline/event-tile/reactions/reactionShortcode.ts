/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import { getHttpUriForMxc, type MatrixEvent, RelationType } from "matrix-js-sdk/src/matrix";
import { type ReactionEventContent } from "matrix-js-sdk/src/types";
import { UnstableValue } from "matrix-js-sdk/src/NamespacedValue";

export const REACTION_SHORTCODE_KEY = new UnstableValue("shortcode", "com.beeper.reaction.shortcode");

/** Only Matrix repository identifiers are eligible, never direct/third-party URLs. */
export function isReactionMxc(key: string): boolean {
    // The SDK validates the complete server name and opaque media ID. This is purely
    // a syntax check: mediaFromMxc still owns the authenticated thumbnail URL.
    return typeof key === "string" && key.startsWith("mxc://") && !!getHttpUriForMxc(window.location.href, key);
}

/** MSC4027 puts a UTF-8 byte limit on the optional top-level label. */
export function safeReactionShortcode(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length > 100 || !value.trim() || /[\r\n\t]/.test(value)) return;
    if (new TextEncoder().encode(value).length > 100) return;
    return value.trim();
}

/** Reactions for the same key can come from clients that omit the optional shortcode. */
export function getReactionShortcode(key: string, events: MatrixEvent[]): string | undefined {
    if (!isReactionMxc(key)) return;
    for (const event of events) {
        const label = safeReactionShortcode(REACTION_SHORTCODE_KEY.findIn(event.getContent()));
        if (label) return label;
    }
}

export function reactionContent(eventId: string, key: string, shortcode?: string): ReactionEventContent {
    const label = isReactionMxc(key) ? safeReactionShortcode(shortcode) : undefined;
    return {
        "m.relates_to": { rel_type: RelationType.Annotation, event_id: eventId, key },
        ...(label ? { [REACTION_SHORTCODE_KEY.name]: label } : {}),
    };
}
