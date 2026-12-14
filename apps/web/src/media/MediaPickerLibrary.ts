/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { MediaPickerItem, MediaPickerPack, MediaPickerProvider } from "./MediaPickerProvider";

/** Local to the current Element browser profile, Matrix user and catalogue. */
export interface MediaPickerLibrary {
    packs: MediaPickerPack[];
    favourites: MediaPickerItem[];
    recent: MediaPickerItem[];
}

const limits = { packs: 100, favourites: 200, recent: 32 } as const;

function key(accountId: string, provider: MediaPickerProvider): string {
    // accountProfiles already gives each browser profile an isolated Storage view.
    return "mx_media_picker.v1:" + provider.id + ":" + accountId;
}

function asset(value: unknown, provider: MediaPickerProvider): string | undefined {
    if (typeof value !== "string" || value.length > 2048 || !provider.isTrustedMediaUrl) return;
    try {
        const url = new URL(value);
        if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return;
        return provider.isTrustedMediaUrl(url.href) ? url.href : undefined;
    } catch {
        return;
    }
}

function label(value: unknown, provider: MediaPickerProvider): MediaPickerPack | undefined {
    if (!value || typeof value !== "object") return;
    const { id, title, previewUrl } = value as Partial<MediaPickerPack>;
    if (typeof id !== "string" || !id || id.length > 512 || /[?#\s]|:\/\//.test(id)) return;
    if (typeof title !== "string" || !title) return;
    return { id, title: title.slice(0, 256), previewUrl: asset(previewUrl, provider) };
}

/** Pick only known public fields, even when the API returns more metadata than the UI uses. */
function readLibrary(data: unknown, provider: MediaPickerProvider): MediaPickerLibrary {
    const source = data && typeof data === "object" ? (data as Partial<MediaPickerLibrary>) : {};
    function entries(field: keyof MediaPickerLibrary): MediaPickerItem[] {
        const input = source[field];
        if (!Array.isArray(input)) return [];
        const output = new Map<string, MediaPickerItem>();
        for (const value of input) {
            const item = label(value, provider);
            if (!item || output.has(item.id)) continue;
            const raw = value as MediaPickerItem;
            if (field === "packs") {
                output.set(item.id, item);
            } else {
                output.set(item.id, {
                    ...item,
                    pack: label(raw.pack, provider),
                    mediaUrl: asset(raw.mediaUrl, provider),
                    audioUrl: asset(raw.audioUrl, provider),
                    mimeType:
                        typeof raw.mimeType === "string" && /^(?:image|video|audio)\/[\w.+-]+$/.test(raw.mimeType)
                            ? raw.mimeType
                            : undefined,
                    width: Number.isSafeInteger(raw.width) ? raw.width : undefined,
                    height: Number.isSafeInteger(raw.height) ? raw.height : undefined,
                    durationMs: Number.isSafeInteger(raw.durationMs) ? raw.durationMs : undefined,
                });
            }
            if (output.size === limits[field]) break;
        }
        return [...output.values()];
    }
    return { packs: entries("packs"), favourites: entries("favourites"), recent: entries("recent") };
}

/** A corrupt or inaccessible storage area should not block composing a message. */
export function loadMediaLibrary(accountId: string, provider: MediaPickerProvider): MediaPickerLibrary {
    try {
        return readLibrary(JSON.parse(localStorage.getItem(key(accountId, provider)) ?? "null"), provider);
    } catch {
        return { packs: [], favourites: [], recent: [] };
    }
}

/** No search history, chat content, credentials, blobs or transient signed URLs are retained. */
export function saveMediaLibrary(
    accountId: string,
    provider: MediaPickerProvider,
    library: MediaPickerLibrary,
): boolean {
    try {
        localStorage.setItem(key(accountId, provider), JSON.stringify(readLibrary(library, provider)));
        return true;
    } catch {
        return false;
    }
}

/** An explicit save toggles membership. Successful sends promote the item to the front of recents. */
export function updateMediaLibrary(
    library: MediaPickerLibrary,
    field: keyof MediaPickerLibrary,
    entry: MediaPickerItem | MediaPickerPack,
): MediaPickerLibrary {
    const previous = library[field];
    const remaining = previous.filter((item) => item.id !== entry.id);
    const remove = field !== "recent" && remaining.length !== previous.length;
    return { ...library, [field]: remove ? remaining : [entry, ...remaining].slice(0, limits[field]) };
}
