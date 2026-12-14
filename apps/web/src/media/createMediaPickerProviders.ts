/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    EventType,
    getHttpUriForMxc,
    KnownMembership,
    MsgType,
    type MatrixClient,
    type Room,
} from "matrix-js-sdk/src/matrix";
import type { RoomMessageEventContent, StickerEventContent } from "matrix-js-sdk/src/@types/events";
import type { VideoInfo } from "matrix-js-sdk/src/types";

import SdkConfig from "../SdkConfig";
import { uploadFile } from "../ContentMessages";
import { TimelineRenderingType } from "../contexts/RoomContext";
import dis from "../dispatcher/dispatcher";
import { addReplyToMessageContent } from "../utils/Reply";
import { attachMentions, attachRelation } from "../utils/messages";
import { createFStikProvider, resolveFStikItem } from "./FStikProvider";
import {
    createMemeAlertsProvider,
    createMemeAlertsProxy,
    memeAlertsProxyUrl,
    normalizeMemeAlertsChannel,
} from "./MemeAlertsProvider";
import { type MediaPickerContext, type MediaPickerItem, type MediaPickerProvider } from "./MediaPickerProvider";

const EMOJI_MXC_KEY = "mx_external_emoticon_assets_v1";
const MEME_ALERTS_CHANNEL_KEY = "mx_media_picker_memealerts_channel";
const MAX_STICKER_BYTES = 2 * 1024 * 1024;
const MAX_MEME_BYTES = 24 * 1024 * 1024;
const MAX_EMOJI_CACHE = 120;

type EmojiReference = { mxc: string; shortcode: string };
type PublicMime = "image/webp" | "video/mp4" | "video/webm";
const emojiInFlight = new WeakMap<MatrixClient, Map<string, Promise<string>>>();
const assetRetryAt = new Map<string, number>();

function checkRoom(room: Room): MatrixClient {
    const client = room.client;
    if (client.isGuest() || client.getRoom(room.roomId) !== room || room.getMyMembership() !== KnownMembership.Join) {
        throw new Error("Cannot send media in this room");
    }
    return client;
}

function asset(room: Room, item: MediaPickerItem, kind: "fstik" | "memalerts"): { url: URL; type: PublicMime } {
    checkRoom(room);
    if (!item.mediaUrl) throw new Error("This media is unavailable");
    const url = new URL(item.mediaUrl);
    // Favourites come from persistent storage and are not an authority on safe upload destinations.
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
        throw new Error("Unexpected media location");
    }

    if (
        kind === "fstik" &&
        url.origin === "https://api.fstik.app" &&
        /^\/file\/[a-zA-Z0-9_-]{1,256}\/sticker\.webp$/.test(url.pathname)
    ) {
        return { url, type: "image/webp" };
    }

    if (kind === "memalerts" && url.origin === "https://cdns.memealerts.com") {
        if (/\.mp4$/i.test(url.pathname)) return { url, type: "video/mp4" };
        if (/\.webm$/i.test(url.pathname)) return { url, type: "video/webm" };
    }

    throw new Error("Unsupported catalogue media");
}

/** Verify the file header before it enters the Matrix upload flow. */
export function hasExpectedMediaSignature(bytes: Uint8Array, type: PublicMime): boolean {
    const match = (start: number, header: readonly number[]): boolean =>
        header.every((value, index) => bytes[start + index] === value);
    switch (type) {
        case "image/webp":
            // RIFF size, and a valid first WebP subchunk (simple, lossless or extended).
            return (
                bytes.length >= 20 &&
                match(0, [0x52, 0x49, 0x46, 0x46]) &&
                match(8, [0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38]) &&
                [0x20, 0x4c, 0x58].includes(bytes[15])
            );
        case "video/mp4":
            return bytes.length >= 16 && match(4, [0x66, 0x74, 0x79, 0x70]);
        case "video/webm":
            return bytes.length >= 8 && match(0, [0x1a, 0x45, 0xdf, 0xa3]);
    }
}

/** Accept both delta seconds and an HTTP date, with a conservative fallback on missing headers. */
export function catalogueAssetRetryAfterMs(value: string | null, now: number): number {
    if (value !== null) {
        const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
        if (Number.isFinite(delay) && delay > 0) return delay;
    }
    return 60_000;
}

function assetRateError(retryAfterMs: number): Error {
    return Object.assign(new Error("The media catalogue is busy. Try again later."), { retryAfterMs });
}

/** Fetch public catalogue bytes without picking up or forwarding Matrix credentials. */
async function download(room: Room, item: MediaPickerItem, kind: "fstik" | "memalerts"): Promise<File> {
    const { url, type } = asset(room, item, kind);
    const max = kind === "fstik" ? MAX_STICKER_BYTES : MAX_MEME_BYTES;
    const retry = (assetRetryAt.get(url.origin) ?? 0) - Date.now();
    if (retry > 0) throw assetRateError(retry);
    const response = await fetch(url.href, {
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        if (response.status === 429 || response.status === 503) {
            const now = Date.now();
            const delay = catalogueAssetRetryAfterMs(response.headers.get("retry-after"), now);
            assetRetryAt.set(url.origin, now + delay);
            throw assetRateError(delay);
        }
        throw new Error("Could not load catalogue media");
    }
    if (Number(response.headers.get("content-length")) > max) {
        await response.body.cancel();
        throw new Error("Catalogue media is too large");
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > max) {
                await reader.cancel();
                throw new Error("Catalogue media is too large");
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    if (!hasExpectedMediaSignature(bytes, type)) throw new Error("Invalid catalogue media");
    const extension = type.split("/")[1];
    const label =
        item.title
            .replace(/[\\/\u0000-\u001f]/g, " ")
            .trim()
            .slice(0, 100) || kind;
    return new File([bytes], `${label}.${extension}`, { type });
}

function validMxc(client: MatrixClient, value: unknown): value is string {
    return typeof value === "string" && Boolean(getHttpUriForMxc(client.getHomeserverUrl(), value));
}

function loadSavedEmoji(client: MatrixClient): Map<string, string> {
    const refs = new Map<string, string>();
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(EMOJI_MXC_KEY) ?? "null");
        if (
            saved &&
            typeof saved === "object" &&
            "userId" in saved &&
            saved.userId === client.getUserId() &&
            "refs" in saved &&
            Array.isArray(saved.refs)
        ) {
            for (const entry of saved.refs.slice(-MAX_EMOJI_CACHE)) {
                if (
                    Array.isArray(entry) &&
                    typeof entry[0] === "string" &&
                    /^[A-Za-z0-9_-]{1,256}$/.test(entry[0]) &&
                    validMxc(client, entry[1])
                ) {
                    refs.set(entry[0], entry[1]);
                }
            }
        }
    } catch {
        // Device storage is optional. Do not lose the ability to send if a preference is corrupt.
    }
    return refs;
}

function rememberEmoji(client: MatrixClient, assetKey: string, value: string): void {
    try {
        const refs = loadSavedEmoji(client);
        refs.delete(assetKey);
        refs.set(assetKey, value);
        localStorage.setItem(
            EMOJI_MXC_KEY,
            JSON.stringify({ userId: client.getUserId(), refs: Array.from(refs.entries()).slice(-MAX_EMOJI_CACHE) }),
        );
    } catch {
        // Browsing in a non-persistent profile is still supported.
    }
}

function shortcode(item: MediaPickerItem): string {
    const candidate = item.title
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 48);
    return `:${candidate || "telegram_emoji"}:`;
}

async function uploadFStikEmoji(room: Room, item: MediaPickerItem): Promise<EmojiReference> {
    const client = checkRoom(room);
    const { url } = asset(room, item, "fstik");
    // Key by the canonical URL's Telegram file ID, not an arbitrary title or an independent pack ID.
    const assetKey = url.pathname.split("/")[2];
    const saved = loadSavedEmoji(client).get(assetKey);
    if (saved) return { mxc: saved, shortcode: shortcode(item) };
    const pending = emojiInFlight.get(client) ?? new Map<string, Promise<string>>();
    emojiInFlight.set(client, pending);
    let upload = pending.get(assetKey);
    if (!upload) {
        upload = (async (): Promise<string> => {
            const file = await download(room, item, "fstik");
            checkRoom(room);
            // Custom emoji are public, reusable catalogue artwork. Matrix requires a plain MXC so
            // another client can render it inside the encrypted text or stock reaction event.
            const { content_uri: mxc } = await client.uploadContent(file, { includeFilename: false });
            if (!validMxc(client, mxc)) throw new Error("Invalid Matrix media URI");
            rememberEmoji(client, assetKey, mxc);
            return mxc;
        })().finally(() => pending.delete(assetKey));
        pending.set(assetKey, upload);
    }
    return { mxc: await upload, shortcode: shortcode(item) };
}

/** Resolve a public fStik emoji to this account's MXC for inline HTML or image reactions. */
export async function resolveFStikEmoji(room: Room, item: MediaPickerItem): Promise<EmojiReference> {
    checkRoom(room);
    return uploadFStikEmoji(room, await resolveFStikItem("emoji", item));
}

async function sendMedia(
    context: MediaPickerContext,
    item: MediaPickerItem,
    kind: "fstik" | "memalerts",
): Promise<void> {
    const { room, threadId, replyToEvent, relation } = context;
    const client = checkRoom(room);
    if (!room.maySendMessage()) throw new Error("Cannot send media in this room");
    const attachment = await download(room, item, kind);
    checkRoom(room);
    const requireEncryption = room.hasEncryptionStateEvent();
    const { url, file } = await uploadFile(client, room.roomId, attachment, undefined, undefined, requireEncryption);
    if (requireEncryption && !file) throw new Error("Attachment encryption is not ready");
    const mxc = file?.url ?? url;
    if (!validMxc(client, mxc)) throw new Error("Invalid Matrix media URI");

    const info: VideoInfo = { mimetype: attachment.type, size: attachment.size };
    if (Number.isFinite(item.width) && item.width! > 0) info.w = Math.min(16384, Math.round(item.width!));
    if (Number.isFinite(item.height) && item.height! > 0) info.h = Math.min(16384, Math.round(item.height!));
    if (kind === "memalerts" && Number.isFinite(item.durationMs) && item.durationMs! > 0) {
        info.duration = Math.min(24 * 60 * 60 * 1000, Math.round(item.durationMs!));
    }
    const body = item.title.trim().slice(0, 160) || attachment.name;
    const base = { body, info };
    // Sticker events require a URL. For encrypted stickers that URL points only to the
    // ciphertext; clients which support decryption use the file descriptor.
    const content: StickerEventContent | RoomMessageEventContent =
        kind === "fstik"
            ? { ...base, url: mxc, ...(file ? { file } : {}) }
            : { ...base, msgtype: MsgType.Video, filename: attachment.name, ...(file ? { file } : { url: mxc }) };
    attachMentions(client.getSafeUserId(), content, null, replyToEvent);
    attachRelation(content, relation);
    if (replyToEvent) addReplyToMessageContent(content, replyToEvent);
    checkRoom(room);
    await client.sendEvent(
        room.roomId,
        threadId,
        kind === "fstik" ? EventType.Sticker : EventType.RoomMessage,
        content,
    );
    if (replyToEvent) {
        dis.dispatch({
            action: "reply_to_event",
            event: null,
            context: threadId ? TimelineRenderingType.Thread : TimelineRenderingType.Room,
        });
    }
}

/** The drawer passes a room-scoped target; provider searches never see it. */
export function createMediaPickerProviders(context: MediaPickerContext): readonly MediaPickerProvider[] {
    const { room, insertCustomEmoji } = context;
    const stickers = createFStikProvider("stickers", (item) => sendMedia(context, item, "fstik"));
    const emoji = createFStikProvider("emoji", async (item) => {
        if (!insertCustomEmoji) throw new Error("No composer is available for this emoji");
        const resolved = await uploadFStikEmoji(room, item);
        insertCustomEmoji({ name: resolved.shortcode, url: resolved.mxc });
    });
    const sendMeme = (item: MediaPickerItem): Promise<void> => sendMedia(context, item, "memalerts");
    const proxy = memeAlertsProxyUrl(SdkConfig.get("memealerts_search_url"));
    if (proxy) return [emoji, stickers, createMemeAlertsProxy(proxy, sendMeme)];
    const channelKey = `${MEME_ALERTS_CHANNEL_KEY}:${room.client.getSafeUserId()}`;
    let volatileChannel: string | null | undefined;
    const readChannel = (): string | null => {
        if (volatileChannel !== undefined) return volatileChannel;
        try {
            return normalizeMemeAlertsChannel(localStorage.getItem(channelKey));
        } catch {
            return null;
        }
    };
    const memes = createMemeAlertsProvider(readChannel, sendMeme);
    return [
        emoji,
        stickers,
        {
            ...memes,
            getChannel: readChannel,
            setChannel(value): boolean {
                const normalized = normalizeMemeAlertsChannel(value.trim());
                if (value.trim() && !normalized) return false;
                try {
                    if (normalized) localStorage.setItem(channelKey, normalized);
                    else localStorage.removeItem(channelKey);
                    volatileChannel = undefined;
                } catch {
                    // The configured channel remains available until this composer closes.
                    volatileChannel = normalized;
                }
                return true;
            },
        },
    ];
}
