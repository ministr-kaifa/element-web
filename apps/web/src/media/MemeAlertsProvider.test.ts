/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MediaPickerItem, MediaPickerProvider } from "./MediaPickerProvider";

const id = "a".repeat(24);
const url = "https://cdns.memealerts.com/p/" + id + "/13008ee1-f5c7-4e8d-a5a2-fdc20d504ea7/alert_orig";
const response = (data: unknown): Response => Response.json(data);
const meme = {
    id,
    name: "Cat",
    moderationState: "APPROVED",
    isNotTwitchSafe: false,
    hasCopyright: false,
    stickerUrl: url + ".webm",
    fallbackUrl: url + ".mp4",
    stickerPreview: url + ".png",
    videoData: { width: 512, height: 768, duration: 2.5 },
};

describe("MemeAlerts guest catalogue", () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const send = vi.fn<(item: MediaPickerItem) => Promise<void>>();
    let provider: MediaPickerProvider;
    let channel: string | null;
    let signal: AbortSignal;

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.resetModules();
        vi.stubGlobal("fetch", fetch.mockReset());
        send.mockReset().mockResolvedValue(undefined);
        channel = "https://memealerts.com/Example/";
        signal = new AbortController().signal;
        const { createMemeAlertsProvider } = await import("./MemeAlertsProvider");
        provider = createMemeAlertsProvider(() => channel, send);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("sends only the search phrase to a configured proxy, and accepts only public CDN media", async () => {
        const { createMemeAlertsProxy } = await import("./MemeAlertsProvider");
        const proxyUrl = "https://proxy.example/api/memes/search";
        const proxy = createMemeAlertsProxy(proxyUrl, send);
        fetch.mockResolvedValueOnce(
            response({
                items: [
                    { id, title: "Cat", mediaUrl: url + ".mp4", previewUrl: url + ".png", privateData: "ignored" },
                    { id: "b".repeat(24), title: "External", mediaUrl: "https://bad.example/x.mp4" },
                ],
            }),
        );
        const page = await proxy.search(" кот ", signal);
        expect(fetch).toHaveBeenCalledOnce();
        expect(fetch).toHaveBeenCalledWith(
            proxyUrl,
            expect.objectContaining({
                body: JSON.stringify({ searchQuery: "кот" }),
                method: "POST",
                credentials: "omit",
                redirect: "error",
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(page).toEqual({
            items: [{ id, title: "Cat", mediaUrl: url + ".mp4", previewUrl: url + ".png", mimeType: "video/mp4" }],
        });
        expect(proxy.setChannel).toBeUndefined();
        await proxy.send(page.items[0]);
        expect(send).toHaveBeenCalledOnce();
    });

    it("rejects proxy URLs with credentials, query strings, and unsafe paths", async () => {
        const { memeAlertsProxyUrl } = await import("./MemeAlertsProvider");
        for (const invalid of [
            "/api/memes/search",
            "http://proxy.example/api/memes/search",
            "https://user:pass@proxy.example/api/memes/search",
            "https://proxy.example/api/memes/search?key=secret",
            "https://proxy.example/api/memes/search#x",
            "https://proxy.example/operator",
        ])
            expect(memeAlertsProxyUrl(invalid)).toBeNull();
    });

    it("does not choose a channel, accept arbitrary API origins or send malformed cursors", async () => {
        channel = null;
        expect(await provider.search("cat", signal)).toEqual({ items: [] });
        for (const invalid of ["https://example.org/cat", "https://memealerts.com/x?token=bad", "x/y", "someone@x"]) {
            channel = invalid;
            await expect(provider.search("cat", signal)).rejects.toThrow("channel");
        }
        channel = "abc";
        await expect(provider.search("cat", signal, "-123")).rejects.toThrow("cursor");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("uses the guest endpoint with no credentials, coalesces, and expires previews before channel IDs", async () => {
        fetch
            .mockResolvedValueOnce(response({ id }))
            .mockResolvedValueOnce(response([meme]))
            .mockResolvedValueOnce(response([]));
        const first = provider.search(" кот ", signal);
        const duplicate = provider.search("кот", signal);
        await vi.advanceTimersByTimeAsync(999);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch).toHaveBeenNthCalledWith(
            1,
            "https://memealerts.com/api/user/find",
            expect.objectContaining({
                body: JSON.stringify({ username: "Example" }),
            }),
        );
        await vi.advanceTimersByTimeAsync(1);
        const result = await first;
        expect(await duplicate).toEqual(result);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch).toHaveBeenNthCalledWith(
            2,
            "https://memealerts.com/api/sticker/streamer-area/search",
            expect.objectContaining({
                body: JSON.stringify({ pageSize: 20, skip: 0, streamerId: id, searchQuery: "кот" }),
                method: "POST",
                referrerPolicy: "no-referrer",
                credentials: "omit",
                redirect: "error",
                headers: { "Content-Type": "application/json" },
            }),
        );
        expect(result.items).toEqual([
            {
                id,
                title: "Cat",
                mediaUrl: url + ".mp4",
                previewUrl: url + ".png",
                mimeType: "video/mp4",
                width: 512,
                height: 768,
                durationMs: 2500,
            },
        ]);
        expect(await provider.search("кот", signal)).toEqual(result);
        await vi.advanceTimersByTimeAsync(60001);
        expect((await provider.search("кот", signal)).items).toEqual([]);
        expect(fetch).toHaveBeenCalledTimes(3);
    });

    it("paginates by server rows, not duplicates or unsafe/unsupported entries", async () => {
        const rows = [
            { ...meme, id: "b".repeat(24), moderationState: "PENDING" },
            { ...meme, id: "c".repeat(24), isNotTwitchSafe: true },
            { ...meme, id: "d".repeat(24), hasCopyright: true },
            { ...meme, id: "e".repeat(24), fallbackUrl: null, stickerUrl: "https://evil.example/x.webm" },
            { ...meme, id: "f".repeat(24), fallbackUrl: undefined },
            ...Array.from({ length: 15 }, () => ({ ...meme })),
        ];
        fetch
            .mockResolvedValueOnce(response({ id }))
            .mockResolvedValueOnce(response(rows))
            .mockResolvedValueOnce(response([]));
        const browse = provider.search("", signal);
        await vi.advanceTimersByTimeAsync(1000);
        const { items, nextCursor } = await browse;
        expect(items.map((item) => item.mimeType)).toEqual(["video/webm", "video/mp4"]);
        expect(nextCursor).toBe("20");
        expect(fetch.mock.calls[1][0]).toBe("https://memealerts.com/api/sticker/streamer-area/catalogue");
        const more = provider.search("", signal, nextCursor);
        await vi.advanceTimersByTimeAsync(1000);
        expect(await more).toEqual({ items: [] });
        expect(JSON.parse(fetch.mock.calls[2][1]?.body as string)).toEqual({
            limit: 20,
            pageSize: 20,
            skip: 20,
            streamerId: id,
            categories: [],
        });
    });

    it("validates saved favourites again at send time, even when the channel has changed", async () => {
        channel = null;
        const valid = { id, title: "Cat", mediaUrl: url + ".mp4" };
        for (const bad of [
            url + ".mp4?token=bad",
            url + ".mp4#bad",
            url.replace(".com/", ".com.example/") + ".mp4",
            url.replace("https:", "http:") + ".webm",
            "data:video/mp4,a",
        ]) {
            expect(provider.isTrustedMediaUrl!(bad)).toBe(false);
            await expect(provider.send({ ...valid, mediaUrl: bad })).rejects.toThrow("asset");
        }
        await expect(provider.send({ ...valid, mediaUrl: url + ".png" })).rejects.toThrow("asset");
        await expect(provider.send({ ...valid, id: "not-an-id" })).rejects.toThrow("asset");
        expect(send).not.toHaveBeenCalled();
        await provider.send({ ...valid, audioUrl: "https://evil.example/a.wav", mimeType: "audio/mpeg" });
        expect(send.mock.calls[0][0].mimeType).toBe("video/mp4");
        expect(send.mock.calls[0][0].audioUrl).toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });

    it("lets one subscriber cancel while another waits, and skips cancelled queued requests", async () => {
        fetch.mockResolvedValueOnce(response({ id })).mockResolvedValueOnce(response([]));
        const controller = new AbortController();
        const first = provider.search("x", controller.signal);
        const second = provider.search("x", signal);
        controller.abort();
        await expect(first).rejects.toMatchObject({ name: "AbortError" });
        await vi.advanceTimersByTimeAsync(1000);
        expect((await second).items).toEqual([]);
        const controller2 = new AbortController();
        const queued = provider.search("other", controller2.signal);
        await vi.advanceTimersByTimeAsync(1);
        controller2.abort();
        await expect(queued).rejects.toMatchObject({ name: "AbortError" });
        await vi.advanceTimersByTimeAsync(2000);
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it.each(["seconds", "date", "missing"])(
        "respects %s Retry-After, including on a different search",
        async (format) => {
            vi.setSystemTime(new Date("2026-01-10T00:00:00Z"));
            const seconds = format === "missing" ? 60 : 15;
            const headers = new Headers();
            if (format !== "missing")
                headers.set("Retry-After", format === "date" ? "Sat, 10 Jan 2026 00:00:15 GMT" : "15");
            fetch.mockResolvedValueOnce(new Response(null, { status: 429, headers }));
            await expect(provider.search("cat", signal)).rejects.toMatchObject({ retryAfterMs: seconds * 1000 });
            await vi.advanceTimersByTimeAsync(2000);
            await expect(provider.search("dog", signal)).rejects.toMatchObject({ retryAfterMs: (seconds - 2) * 1000 });
            expect(fetch).toHaveBeenCalledTimes(1);
            fetch.mockResolvedValueOnce(response({ id })).mockResolvedValueOnce(response([]));
            await vi.advanceTimersByTimeAsync((seconds - 2) * 1000);
            const retry = provider.search("cat", signal);
            await vi.advanceTimersByTimeAsync(1000);
            expect((await retry).items).toEqual([]);
        },
    );

    it("does not treat a missing channel ID or invalid result as a valid empty page", async () => {
        fetch
            .mockResolvedValueOnce(response({}))
            .mockResolvedValueOnce(response({ id }))
            .mockResolvedValueOnce(response({}));
        await expect(provider.search("cat", signal)).rejects.toThrow("channel");
        await expect(Promise.all([provider.search("cat", signal), vi.advanceTimersByTimeAsync(2000)])).rejects.toThrow(
            "response",
        );
    });
});
