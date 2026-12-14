/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadMediaLibrary, saveMediaLibrary, updateMediaLibrary } from "./MediaPickerLibrary";
import type { MediaPickerProvider } from "./MediaPickerProvider";

const account = "@a:example.org";
const media = "https://cdn.example.org/public/flower.webp";
const provider: MediaPickerProvider = {
    id: "stickers",
    search: vi.fn(),
    send: vi.fn(),
    isTrustedMediaUrl: (url) => url.startsWith("https://cdn.example.org/public/"),
};
const pack = { id: "Flowers", title: "Flowers", previewUrl: media };
const item = { id: "daisy", title: "Daisy", previewUrl: media, pack, mediaUrl: media };
const empty = { packs: [], favourites: [], recent: [] };

describe("MediaPickerLibrary", () => {
    beforeEach(() => localStorage.clear());

    it("separates library by account and catalogue, storing public pack information and media fields", () => {
        const library = { packs: [pack], favourites: [item], recent: [item] };
        expect(saveMediaLibrary(account, provider, library)).toBe(true);
        expect(loadMediaLibrary(account, provider)).toEqual(library);
        expect(loadMediaLibrary("@b:example.org", provider)).toEqual(empty);
        expect(loadMediaLibrary(account, { ...provider, id: "emoji" })).toEqual(empty);
    });

    it("rejects transient and untrusted URLs plus arbitrary API fields on write and on restore", () => {
        const unsafe = {
            ...item,
            access_token: "do-not-store",
            mediaUrl: media + "?token=private",
            previewUrl: "https://cdn.example.org.untrusted.invalid/public/img.png",
            audioUrl: "https://account:password@cdn.example.org/public/audio.webm",
            pack: { ...pack, previewUrl: "data:image/svg+xml,private" },
        };
        saveMediaLibrary(account, provider, {
            packs: [{ ...pack, id: "https://bad.invalid/?credentials" }],
            favourites: [unsafe],
            recent: [],
        });
        const key = localStorage.key(0)!;
        expect(localStorage.getItem(key)).not.toMatch(/do-not-store|https:|credentials|private|password/);
        localStorage.setItem(key, JSON.stringify({ recent: [null, {}, unsafe, unsafe] }));
        expect(loadMediaLibrary(account, provider).recent).toEqual([
            { id: item.id, title: item.title, pack: { id: pack.id, title: pack.title } },
        ]);
    });

    it("toggles saved entries and promotes recents without duplicates, within the local bounds", () => {
        const withPack = updateMediaLibrary(empty, "packs", pack);
        expect(updateMediaLibrary(withPack, "packs", pack)).toEqual(empty);
        let library = updateMediaLibrary(empty, "favourites", item);
        library = updateMediaLibrary(library, "favourites", item);
        for (let i = 0; i < 50; i++) {
            library = updateMediaLibrary(library, "recent", { ...item, id: String(i) });
        }
        library = updateMediaLibrary(library, "recent", { ...item, id: "25" });
        expect(library.favourites).toEqual([]);
        expect(library.recent).toHaveLength(32);
        expect(library.recent[0].id).toBe("25");
        expect(library.recent.filter((entry) => entry.id === "25")).toHaveLength(1);
    });

    it("recovers from invalid storage and reports a write failure without throwing", () => {
        saveMediaLibrary(account, provider, empty);
        localStorage.setItem(localStorage.key(0)!, "malformed");
        expect(loadMediaLibrary(account, provider)).toEqual(empty);
        vi.stubGlobal("localStorage", {
            setItem: () => {
                throw new DOMException("storage full", "QuotaExceededError");
            },
        });
        try {
            expect(saveMediaLibrary(account, provider, empty)).toBe(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
