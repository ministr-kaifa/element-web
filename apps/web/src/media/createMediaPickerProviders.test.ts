/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, KnownMembership, type Room } from "matrix-js-sdk/src/matrix";

import { uploadFile } from "../ContentMessages";
import type { MediaPickerItem } from "./MediaPickerProvider";

import {
    catalogueAssetRetryAfterMs,
    createMediaPickerProviders,
    hasExpectedMediaSignature,
    resolveFStikEmoji,
} from "./createMediaPickerProviders";

vi.mock("../ContentMessages", () => ({ uploadFile: vi.fn() }));

vi.mock("./FStikProvider", () => ({
    createFStikProvider: (id: string, send: (item: MediaPickerItem) => Promise<void>) => ({ id, send }),
    resolveFStikItem: async (_kind: string, item: unknown) => item,
}));

describe("catalogue media", () => {
    it("allows only header bytes that match the expected image or video type", () => {
        const webp = new Uint8Array([
            0x52, 0x49, 0x46, 0x46, 12, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 0, 0, 0, 0,
        ]);
        const mp4 = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
        const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
        expect(hasExpectedMediaSignature(webp, "image/webp")).toBe(true);
        expect(hasExpectedMediaSignature(mp4, "video/mp4")).toBe(true);
        expect(hasExpectedMediaSignature(webm, "video/webm")).toBe(true);
        expect(hasExpectedMediaSignature(webp.subarray(0, 12), "image/webp")).toBe(false);
        expect(hasExpectedMediaSignature(webm, "video/mp4")).toBe(false);
        expect(hasExpectedMediaSignature(new TextEncoder().encode("<svg onload='alert(1)'/>"), "image/webp")).toBe(
            false,
        );
    });

    it("observes a Retry-After value instead of retrying an asset request immediately", () => {
        const start = Date.UTC(2026, 11, 14, 21, 0, 0);
        expect(catalogueAssetRetryAfterMs("17", start)).toBe(17_000);
        expect(catalogueAssetRetryAfterMs("Mon, 14 Dec 2026 21:00:25 GMT", start)).toBe(25_000);
        expect(catalogueAssetRetryAfterMs(null, start)).toBe(60_000);
    });
});

describe("catalogue delivery to Matrix", () => {
    const asset = {
        id: "image-file-id",
        title: "cat",
        pack: { id: "test-pack", title: "Test pack" },
        mediaUrl: "https://api.fstik.app/file/image-file-id/sticker.webp",
        mimeType: "image/webp",
        width: 256,
        height: 184,
    };
    const mxc = "mxc://example.com/asset";
    const webp = new Uint8Array([
        0x52, 0x49, 0x46, 0x46, 12, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 0, 0, 0, 0,
    ]);

    function room(encrypted: boolean): Room {
        const client = {
            isGuest: () => false,
            getRoom: vi.fn(),
            getUserId: () => "@alice:example.com",
            getSafeUserId: () => "@alice:example.com",
            getHomeserverUrl: () => "https://example.com",
            sendEvent: vi.fn().mockResolvedValue({ event_id: "$sticker" }),
            uploadContent: vi.fn().mockResolvedValue({ content_uri: mxc }),
        };
        const target = {
            roomId: "!room:example.com",
            client,
            getMyMembership: () => KnownMembership.Join,
            maySendMessage: () => true,
            hasEncryptionStateEvent: () => encrypted,
        } as unknown as Room;
        client.getRoom.mockReturnValue(target);
        return target;
    }

    beforeEach(() => {
        const storage = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key),
        });
        vi.clearAllMocks();
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response(webp, { headers: { "content-type": "image/webp" } })),
        );
    });

    afterEach(() => vi.unstubAllGlobals());

    it("keeps Sticker event type and requests encrypted attachment storage in an encrypted thread", async () => {
        const target = room(true);
        const encrypted = { url: mxc };
        vi.mocked(uploadFile).mockResolvedValue({ file: encrypted } as Awaited<ReturnType<typeof uploadFile>>);
        const providers = createMediaPickerProviders({ room: target, threadId: "$thread" });
        await providers.find((provider) => provider.id === "stickers")!.send(asset);
        expect(fetch).toHaveBeenCalledWith(
            asset.mediaUrl,
            expect.objectContaining({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" }),
        );
        expect(uploadFile).toHaveBeenCalledWith(
            target.client,
            target.roomId,
            expect.any(File),
            undefined,
            undefined,
            true,
        );
        expect(target.client.sendEvent).toHaveBeenCalledWith(
            target.roomId,
            "$thread",
            EventType.Sticker,
            expect.objectContaining({
                body: "cat",
                file: encrypted,
                info: expect.objectContaining({ mimetype: "image/webp", w: 256, h: 184 }),
            }),
        );
    });

    it("will not send a sticker as plaintext when the encrypted file is missing", async () => {
        const target = room(true);
        vi.mocked(uploadFile).mockResolvedValue({ url: mxc });
        const providers = createMediaPickerProviders({ room: target, threadId: null });
        await expect(providers.find((provider) => provider.id === "stickers")!.send(asset)).rejects.toThrow(
            "Attachment encryption is not ready",
        );
        expect(target.client.sendEvent).not.toHaveBeenCalled();
    });

    it("uploads a reusable public emoji once and hands the MXC to the composer", async () => {
        const target = room(false);
        const insertCustomEmoji = vi.fn();
        const providers = createMediaPickerProviders({ room: target, threadId: null, insertCustomEmoji });
        const emoji = providers.find((provider) => provider.id === "emoji")!;
        await emoji.send(asset);
        await emoji.send(asset);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(target.client.uploadContent).toHaveBeenCalledTimes(1);
        expect(insertCustomEmoji).toHaveBeenLastCalledWith({ name: ":cat:", url: mxc });
        expect(target.client.sendEvent).not.toHaveBeenCalled();
    });

    it("does not fetch an outside URL supplied as an emoji", async () => {
        const target = room(false);
        await expect(
            resolveFStikEmoji(target, { ...asset, mediaUrl: "https://example.org/sticker.webp" }),
        ).rejects.toThrow("Unsupported catalogue media");
        expect(fetch).not.toHaveBeenCalled();
    });
});
