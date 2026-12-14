/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { MediaPickerItem, MediaPickerPack, MediaPickerProvider, MediaPickerResult } from "./MediaPickerProvider";
import { LruCache } from "../utils/LruCache";

const ORIGIN = "https://api.fstik.app";
const PACK_NAME = /^[a-zA-Z0-9_]{1,128}$/;
const FILE_ID = /^[a-zA-Z0-9_-]{1,256}$/;
const SEARCH_SIZE = 12;
const PAGE_SIZE = 24;
const MAX_RESULTS = 1000;
const CACHE_MS = 5 * 60_000;
const MIN_INTERVAL_MS = 1250;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

type Entry<T> = { value: T; expires: number };
type StickerPack = { pack: MediaPickerPack; items: MediaPickerItem[] };

const catalogues = { emoji: "custom_emoji", stickers: "regular" } as const;
type FStikKind = keyof typeof catalogues;

// Only public pack data is shared across reaction pickers and composers. Search terms stay in their own instance.
const packCaches = {
    emoji: new LruCache<string, Entry<StickerPack>>(24),
    stickers: new LruCache<string, Entry<StickerPack>>(24),
};

// The catalogue applies a shared quota to anonymous searches. Serialize both tabs, including across composers.
let queue = Promise.resolve();
let pending = 0;
let nextStart = 0;
let retryAt = 0;

function limited(): Error {
    return Object.assign(new Error("fStik request limit"), {
        name: "RateLimitError",
        retryAfterMs: Math.max(MIN_INTERVAL_MS, retryAt - Date.now()),
    });
}

function cooldown(header: string | null): void {
    const now = Date.now();
    const until = header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? "");
    retryAt = Number.isFinite(until) ? Math.max(now + MIN_INTERVAL_MS, until) : now + 60_000;
}

async function cached<T>(
    cache: LruCache<string, Entry<T>>,
    key: string,
    signal: AbortSignal,
    load: () => Promise<T>,
): Promise<T> {
    signal.throwIfAborted();
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    if (retryAt > Date.now() || pending >= 4) throw limited();

    pending++;
    const task = queue.then(async () => {
        signal.throwIfAborted();
        // Another caller may have already fetched this page while we were queued.
        const current = cache.get(key);
        if (current && current.expires > Date.now()) return current.value;
        if (retryAt > Date.now()) throw limited();
        const delay = nextStart - Date.now();
        if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay));
        signal.throwIfAborted();
        nextStart = Date.now() + MIN_INTERVAL_MS;
        const value = await load();
        signal.throwIfAborted();
        cache.set(key, { value, expires: Date.now() + CACHE_MS });
        return value;
    });
    queue = task.then(
        () => {},
        () => {},
    );
    try {
        return await task;
    } finally {
        pending--;
    }
}

function object(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

async function request(
    method: "searchStickerSet" | "getStickerSetByName",
    params: Record<string, string>,
    signal: AbortSignal,
): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const cancel = (): void => controller.abort(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    const timer = window.setTimeout(
        () => controller.abort(new DOMException("fStik timed out", "TimeoutError")),
        15_000,
    );
    try {
        const response = await fetch(ORIGIN + "/" + method + "?" + new URLSearchParams(params), {
            signal: controller.signal,
            mode: "cors",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            redirect: "error",
            cache: "no-store",
        });
        if (response.status === 429 || (response.status === 503 && response.headers.has("Retry-After"))) {
            cooldown(response.headers.get("Retry-After"));
            throw limited();
        }
        if (
            !response.ok ||
            response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json"
        ) {
            throw new Error("Cannot get fStik catalogue");
        }
        if (Number(response.headers.get("Content-Length")) > MAX_RESPONSE_BYTES) {
            throw new Error("fStik response too large");
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Missing fStik response");
        const decoder = new TextDecoder();
        let size = 0;
        let text = "";
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_RESPONSE_BYTES) {
                await reader.cancel();
                throw new Error("fStik response too large");
            }
            text += decoder.decode(value, { stream: true });
        }
        const data: unknown = JSON.parse(text + decoder.decode());
        if (!object(data) || data.ok !== true || !object(data.result)) throw new Error("Invalid fStik response");
        return data.result;
    } finally {
        signal.removeEventListener("abort", cancel);
        clearTimeout(timer);
    }
}

function trusted(url: string): boolean {
    return /^https:\/\/api\.fstik\.app\/file\/[a-zA-Z0-9_-]{1,256}\/sticker\.webp$/.test(url);
}

function mediaUrl(id: string): string {
    return ORIGIN + "/file/" + id + "/sticker.webp";
}

function dimension(value: unknown): number | undefined {
    return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 1024 ? value : undefined;
}

function readPack(raw: unknown, kind: string): StickerPack | undefined {
    if (!object(raw) || raw.public !== true || raw.safe !== true || raw.banned || raw.kind !== kind) return;
    if (typeof raw.name !== "string" || !PACK_NAME.test(raw.name) || !Array.isArray(raw.stickers)) return;
    const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 160) : "";
    const pack: MediaPickerPack = { id: raw.name, title: title || raw.name };
    const items = new Map<string, MediaPickerItem>();
    for (const sticker of raw.stickers.slice(0, 256)) {
        if (!object(sticker)) continue;
        const thumb = object(sticker.thumb) ? sticker.thumb : undefined;
        const format = sticker.format ?? raw.type;
        // The API also serves TGS and WebM under a .webp path. Only their static thumbnails are images.
        const motion = format === "animated" || format === "video";
        if (!motion && format !== "static" && format !== "image") continue;
        const image = motion ? thumb : sticker;
        if (!image || typeof image.file_id !== "string" || !FILE_ID.test(image.file_id)) continue;
        const id = image.file_id;
        const preview = thumb?.file_id;
        const previewUrl = mediaUrl(typeof preview === "string" && FILE_ID.test(preview) ? preview : id);
        pack.previewUrl ??= previewUrl;
        items.set(
            id,
            Object.freeze({
                id,
                title: (typeof sticker.emoji === "string" && sticker.emoji.trim().slice(0, 32)) || pack.title,
                pack,
                previewUrl,
                mediaUrl: mediaUrl(id),
                mimeType: "image/webp",
                width: dimension(image.width),
                height: dimension(image.height),
            }),
        );
    }
    return items.size ? { pack: Object.freeze(pack), items: [...items.values()] } : undefined;
}

function offset(cursor?: string): number {
    if (cursor === undefined) return 0;
    if (!/^\d{1,3}$/.test(cursor)) throw new Error("Invalid fStik cursor");
    return Number(cursor);
}

function getPack(kind: FStikKind, name: string, signal: AbortSignal): Promise<StickerPack> {
    if (typeof name !== "string" || !PACK_NAME.test(name)) throw new Error("Invalid fStik pack name");
    return cached(packCaches[kind], name, signal, async () => {
        const pack = readPack(await request("getStickerSetByName", { name }, signal), catalogues[kind]);
        if (!pack || pack.pack.id !== name) throw new Error("Unavailable fStik pack");
        return pack;
    });
}

/** Revalidate stored favourites against the public catalogue before using them as messages or reactions. */
export async function resolveFStikItem(
    kind: FStikKind,
    item: MediaPickerItem,
    signal: AbortSignal = new AbortController().signal,
): Promise<MediaPickerItem> {
    if (
        !item.pack ||
        typeof item.id !== "string" ||
        !FILE_ID.test(item.id) ||
        item.audioUrl ||
        (item.mimeType && item.mimeType !== "image/webp") ||
        (item.mediaUrl && item.mediaUrl !== mediaUrl(item.id)) ||
        (item.previewUrl && !trusted(item.previewUrl))
    ) {
        throw new Error("Invalid fStik item");
    }
    const { items } = await getPack(kind, item.pack.id, signal);
    const canonical = items.find((entry) => entry.id === item.id);
    if (!canonical) throw new Error("Unavailable fStik item");
    return canonical;
}

/** Public fStik catalogue for one tab. The picker owns saved packs; Matrix handles the actual upload. */
export function createFStikProvider(
    id: FStikKind,
    send: (item: MediaPickerItem) => Promise<void>,
): MediaPickerProvider {
    const kind = catalogues[id];
    const searches = new LruCache<string, Entry<MediaPickerResult>>(24);

    return {
        id,
        canBrowse: true,
        isTrustedMediaUrl: trusted,
        async search(input, signal, cursor) {
            const query = input.trim().slice(0, 100);
            const skip = offset(cursor);
            return cached(searches, skip + ":" + query, signal, async () => {
                const result = await request(
                    "searchStickerSet",
                    {
                        type: query ? "search" : "trending",
                        kind,
                        ...(query ? { query } : {}),
                        public: "true",
                        safe: "true",
                        limit: String(SEARCH_SIZE),
                        skip: String(skip),
                    },
                    signal,
                );
                if (!Array.isArray(result.stickerSets)) throw new Error("Invalid fStik search");
                const found = new Map<string, MediaPickerPack>();
                for (const raw of result.stickerSets.slice(0, SEARCH_SIZE)) {
                    const value = readPack(raw, kind);
                    if (!value) continue;
                    found.set(value.pack.id, value.pack);
                    packCaches[id].set(value.pack.id, { value, expires: Date.now() + CACHE_MS });
                }
                // Filtering happens after pagination. Count can be zero even when further results exist.
                const next = skip + SEARCH_SIZE;
                const more = typeof result.totalCount === "number" && next < Math.min(result.totalCount, MAX_RESULTS);
                return { items: [], packs: [...found.values()], nextCursor: more ? String(next) : undefined };
            });
        },
        async loadPack(pack, signal, cursor) {
            const start = offset(cursor);
            const { items } = await getPack(id, pack.id, signal);
            const end = start + PAGE_SIZE;
            return { items: items.slice(start, end), nextCursor: end < items.length ? String(end) : undefined };
        },
        async send(item) {
            await send(await resolveFStikItem(id, item));
        },
    };
}
