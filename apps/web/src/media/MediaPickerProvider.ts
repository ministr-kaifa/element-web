/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { IEventRelation, MatrixEvent, Room } from "matrix-js-sdk/src/matrix";

/** The same catalogue can back more than one tab. Their libraries must remain separate. */
export type MediaPickerId = "emoji" | "stickers" | "memalerts";

/** Stable provider identifiers, never API tokens or signed URLs. */
export interface MediaPickerPack {
    id: string;
    title: string;
    previewUrl?: string;
}

/** Provider-validated public assets. A preview is an image, not the source of a Matrix upload. */
export interface MediaPickerItem {
    id: string;
    title: string;
    previewUrl?: string;
    mediaUrl?: string;
    audioUrl?: string;
    mimeType?: string;
    width?: number;
    height?: number;
    durationMs?: number;
    pack?: MediaPickerPack;
}

/** A search or pack page; no next cursor means the end of the list. */
export interface MediaPickerResult {
    items: readonly MediaPickerItem[];
    packs?: readonly MediaPickerPack[];
    nextCursor?: string;
}

/** Adapters control the catalogue and must validate IDs, origins and file types again before sending. */
export interface MediaPickerProvider {
    id: MediaPickerId;
    /** Empty searches are allowed only after an explicit request to browse. */
    canBrowse?: boolean;
    /** Optional public channel for catalogues with no global search. */
    getChannel?(): string | null;
    setChannel?: (value: string) => boolean;
    /** Only stable URLs allowlisted by the adapter can be restored from local storage. */
    isTrustedMediaUrl?(url: string): boolean;
    search(query: string, signal: AbortSignal, cursor?: string): Promise<MediaPickerResult>;
    loadPack?(pack: MediaPickerPack, signal: AbortSignal, cursor?: string): Promise<MediaPickerResult>;
    send(item: MediaPickerItem): Promise<void>;
}

/** Captured from the active composer, not the global room selection. */
export interface MediaPickerContext {
    room: Room;
    threadId: string | null;
    replyToEvent?: MatrixEvent;
    relation?: IEventRelation;
    insertCustomEmoji?(emoji: { name: string; url: string }): void;
}
