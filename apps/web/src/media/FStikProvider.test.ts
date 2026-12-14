/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MediaPickerItem } from "./MediaPickerProvider";
import { createFStikProvider, resolveFStikItem } from "./FStikProvider";

const asset = (id: string): string => "https://api.fstik.app/file/" + id + "/sticker.webp";
const sticker = {
    file_id: "CAAC_full",
    emoji: "😺",
    format: "static",
    width: 512,
    height: 384,
    thumb: { file_id: "AAM-thumb", width: 320, height: 240 },
};
const pack = {
    name: "Cats_by_fStikBot",
    title: "Cats",
    kind: "regular",
    public: true,
    safe: true,
    stickers: [sticker],
};
const saved = { id: pack.name, title: pack.title };
const response = (result: unknown): Response => Response.json({ ok: true, result });
const page = (stickerSets: unknown[], totalCount = stickerSets.length): Response =>
    response({ stickerSets, totalCount });
const fetcher = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>();
const upload = vi.fn<(item: MediaPickerItem) => Promise<void>>();
const signal = new AbortController().signal;
let day = 0;

describe("FStikProvider", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        // Each case gets a fresh quota window; tabs and provider instances intentionally share it.
        vi.setSystemTime(Date.UTC(2026, 0, ++day));
        fetcher.mockReset();
        upload.mockReset().mockResolvedValue(undefined);
        vi.stubGlobal("fetch", fetcher);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("searches anonymously, reuses the full result and pages locally without prefetching media", async () => {
        const sets = [
            { ...pack, stickers: Array.from({ length: 25 }, (_, i) => ({ ...sticker, file_id: "image" + i })) },
        ];
        fetcher.mockResolvedValueOnce(page(sets, 1000));
        const provider = createFStikProvider("stickers", upload);
        expect(fetcher).not.toHaveBeenCalled();
        const result = await provider.search("  кот & dog  ", signal);
        const [url, options] = fetcher.mock.calls[0];
        const address = new URL(url);
        expect(address.origin + address.pathname).toBe("https://api.fstik.app/searchStickerSet");
        expect(Object.fromEntries(address.searchParams)).toEqual({
            type: "search",
            kind: "regular",
            public: "true",
            safe: "true",
            query: "кот & dog",
            limit: "12",
            skip: "0",
        });
        expect(options).toMatchObject({
            credentials: "omit",
            referrerPolicy: "no-referrer",
            redirect: "error",
            mode: "cors",
            cache: "no-store",
        });
        expect(result).toEqual({ items: [], packs: [{ ...saved, previewUrl: asset("AAM-thumb") }], nextCursor: "12" });
        expect(await provider.search("кот & dog", signal)).toEqual(result);
        const first = await provider.loadPack!(saved, signal);
        expect(first.items).toHaveLength(24);
        expect(first.nextCursor).toBe("24");
        const second = await provider.loadPack!(saved, signal, first.nextCursor);
        expect(second.items).toHaveLength(1);
        expect(second.nextCursor).toBeUndefined();
        expect(second.items[0]).toMatchObject({
            title: "😺",
            mimeType: "image/webp",
            width: 512,
            height: 384,
            mediaUrl: asset("image24"),
            pack: saved,
        });
        await provider.send(second.items[0]);
        expect(upload).toHaveBeenCalledExactlyOnceWith(second.items[0]);
        expect(fetcher).toHaveBeenCalledOnce();
    });

    it("only exposes safe public custom emoji and uses static WebP thumbnails for video and TGS", async () => {
        const emoji = { ...pack, kind: "custom_emoji" };
        fetcher.mockResolvedValueOnce(
            page([
                pack,
                { ...emoji, public: false },
                { ...emoji, safe: false },
                { ...emoji, banned: true },
                { ...emoji, name: "bad/name" },
                {
                    ...emoji,
                    stickers: [
                        { ...sticker, format: "animated" },
                        { ...sticker, format: "video", thumb: { ...sticker.thumb, file_id: "Video_preview" } },
                        { ...sticker, format: "video", thumb: undefined },
                        { ...sticker, format: "svg" },
                        { ...sticker, file_id: "image.webp?token=leak" },
                    ],
                },
            ]),
        );
        const provider = createFStikProvider("emoji", upload);
        expect(provider.canBrowse).toBe(true);
        const result = await provider.search("", signal);
        const url = new URL(fetcher.mock.calls[0][0]);
        expect(url.searchParams.get("type")).toBe("trending");
        expect(url.searchParams.get("kind")).toBe("custom_emoji");
        expect(result.packs).toHaveLength(1);
        const loaded = await provider.loadPack!(saved, signal);
        expect(loaded.items.map((item) => item.mediaUrl)).toEqual([asset("AAM-thumb"), asset("Video_preview")]);
        expect(loaded.items[0]).toMatchObject({ width: 320, height: 240 });
    });

    it("reconstructs restored favourites from the named pack instead of trusting stored media or labels", async () => {
        const provider = createFStikProvider("stickers", upload);
        fetcher.mockResolvedValueOnce(response(pack));
        const item = { id: "CAAC_full", pack: saved, title: "untrusted label" };
        await provider.send(item);
        expect(fetcher.mock.calls[0][0]).toBe("https://api.fstik.app/getStickerSetByName?name=Cats_by_fStikBot");
        expect(upload).toHaveBeenCalledWith(expect.objectContaining({ title: "😺", mediaUrl: asset("CAAC_full") }));
        await expect(provider.send({ ...item, id: "not_in_the_pack" })).rejects.toThrow();
        await expect(provider.send({ ...item, mimeType: "image/svg+xml" })).rejects.toThrow();
        await expect(provider.send({ ...item, mediaUrl: asset("wrong") })).rejects.toThrow();
        expect(upload).toHaveBeenCalledOnce();
        expect(fetcher).toHaveBeenCalledOnce();
    });

    it("shares only verified public packs of the same kind between reaction pickers and composers", async () => {
        const emoji = { ...pack, kind: "custom_emoji" };
        const picker = createFStikProvider("emoji", upload);
        const composer = createFStikProvider("emoji", upload);
        fetcher.mockResolvedValueOnce(page([emoji])).mockResolvedValueOnce(response(emoji));
        await picker.search("cats", signal);
        const savedItem = { pack: saved, title: "not canonical", id: sticker.file_id };
        const reaction = await resolveFStikItem("emoji", savedItem);
        expect(reaction).toMatchObject({ title: "😺", mediaUrl: asset(sticker.file_id), pack: saved });
        await composer.send(savedItem);
        expect(upload).toHaveBeenCalledExactlyOnceWith(reaction);
        expect(fetcher).toHaveBeenCalledOnce();
        const controller = new AbortController();
        controller.abort();
        await expect(resolveFStikItem("emoji", savedItem, controller.signal)).rejects.toMatchObject({
            name: "AbortError",
        });
        await vi.advanceTimersByTimeAsync(1300);
        await expect(resolveFStikItem("stickers", savedItem)).rejects.toThrow("Unavailable fStik pack");
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("rejects foreign, signed and non-image URLs, unsafe IDs and invalid pagination before doing any IO", async () => {
        const provider = createFStikProvider("stickers", upload);
        expect(provider.isTrustedMediaUrl!(asset("Abcd_019-foo"))).toBe(true);
        for (const mediaUrl of [
            "https://api.fstik.app.example.org/file/photo/sticker.webp",
            "https://other.example@api.fstik.app/file/photo/sticker.webp",
            asset("photo") + "?token=1",
            asset("../../a"),
            asset("photo") + "#fragment",
            "data:image/svg+xml,<svg/>",
        ]) {
            expect(provider.isTrustedMediaUrl!(mediaUrl)).toBe(false);
            await expect(provider.send({ id: "photo", title: "cat", pack: saved, mediaUrl })).rejects.toThrow();
        }
        await expect(provider.loadPack!({ id: "../other", title: "x" }, signal)).rejects.toThrow();
        await expect(provider.search("cats", signal, "-20&safe=false")).rejects.toThrow();
        expect(fetcher).not.toHaveBeenCalled();
        expect(upload).not.toHaveBeenCalled();
    });

    it("deduplicates parallel queries and keeps the next cursor on empty filtered pages", async () => {
        fetcher.mockResolvedValueOnce(page([], 20)).mockResolvedValueOnce(page([pack], 20));
        const provider = createFStikProvider("stickers", upload);
        const [a, b] = await Promise.all([provider.search("cats", signal), provider.search("cats", signal)]);
        expect(a).toEqual(b);
        expect(a.nextCursor).toBe("12");
        expect(fetcher).toHaveBeenCalledOnce();
        const next = provider.search("cats", signal, a.nextCursor);
        await vi.advanceTimersByTimeAsync(1249);
        expect(fetcher).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1);
        expect((await next).nextCursor).toBeUndefined();
        expect(new URL(fetcher.mock.calls[1][0]).searchParams.get("skip")).toBe("12");
    });

    it("honours Retry-After across both tabs and never automatically retries", async () => {
        const stickers = createFStikProvider("stickers", upload);
        const emoji = createFStikProvider("emoji", upload);
        fetcher
            .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "30" } }))
            .mockResolvedValueOnce(page([]));
        await expect(stickers.search("cats", signal)).rejects.toMatchObject({ retryAfterMs: 30000 });
        await vi.advanceTimersByTimeAsync(15000);
        await expect(emoji.search("cats", signal)).rejects.toMatchObject({ retryAfterMs: 15000 });
        await vi.advanceTimersByTimeAsync(15000);
        expect(fetcher).toHaveBeenCalledOnce();
        await emoji.search("cats", signal);
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("cancels a queued request before sending and expires cached searches", async () => {
        const provider = createFStikProvider("stickers", upload);
        fetcher.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([pack]));
        const controller = new AbortController();
        const first = await provider.search("cats", signal);
        const cancelled = provider.search("different", controller.signal);
        controller.abort();
        await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
        expect(first.packs).toHaveLength(0);
        expect(fetcher).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect((await provider.search("cats", signal)).packs).toHaveLength(1);
    });

    it("rejects invalid responses instead of exposing arbitrary media", async () => {
        const provider = createFStikProvider("stickers", upload);
        fetcher.mockResolvedValueOnce(new Response("<html>", { headers: { "Content-Type": "text/html" } }));
        await expect(provider.search("cats", signal)).rejects.toThrow();
        expect(upload).not.toHaveBeenCalled();
    });
});
