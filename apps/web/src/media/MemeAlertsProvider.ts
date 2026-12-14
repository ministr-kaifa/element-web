/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { MediaPickerItem, MediaPickerProvider, MediaPickerResult } from "./MediaPickerProvider";

// Public, read-only catalogue used by the guest search on a MemeAlerts channel.
// Not the streamer OAuth API. No login, Matrix headers, page referrer or third-party cookies.
const BASE = "https://memealerts.com/api/";
const PAGE_SIZE = 20;
const ID = /^[a-f0-9]{24}$/;
const ASSET =
    /^https:\/\/cdns\.memealerts\.com\/p\/[a-f0-9]{24}\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/alert_orig\.(mp4|webm|png|webp)$/;

/** Accept a public channel name or link, never a custom API origin or a link with credentials. */
export function normalizeMemeAlertsChannel(value: string | null): string | null {
    if (!value) return null;
    const match = /^(?:https:\/\/memealerts\.com\/)?([\p{L}\d_][\p{L}\d_.-]{0,63})\/?$/iu.exec(value.trim());
    return match?.[1] ?? null;
}

function isTrustedMediaUrl(value: unknown): value is string {
    return typeof value === "string" && ASSET.test(value);
}

function positive(value: unknown): number | undefined {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 16384 ? value : undefined;
}

function title(value: unknown): string {
    return typeof value === "string" && value.trim() ? value.trim().slice(0, 160) : "MemeAlerts";
}

/** Rebuild rather than spreading externally sourced fields, including records from local favourites. */
function checkedItem(item: MediaPickerItem): MediaPickerItem {
    const { id, previewUrl, mediaUrl, durationMs } = item;
    if (typeof id !== "string" || !ID.test(id) || !isTrustedMediaUrl(mediaUrl) || !/\.(mp4|webm)$/.test(mediaUrl)) {
        throw new Error("Invalid MemeAlerts asset");
    }
    return {
        id,
        title: title(item.title),
        previewUrl: isTrustedMediaUrl(previewUrl) && /\.(png|webp)$/.test(previewUrl) ? previewUrl : undefined,
        mediaUrl,
        mimeType: mediaUrl.endsWith(".mp4") ? "video/mp4" : "video/webm",
        width: positive(item.width),
        height: positive(item.height),
        durationMs: durationMs && Number.isSafeInteger(durationMs) && durationMs > 0 ? durationMs : undefined,
    };
}

function parsePage(json: unknown, skip: number): MediaPickerResult {
    if (!Array.isArray(json)) throw new Error("Unexpected MemeAlerts response");
    const items = new Map<string, MediaPickerItem>();
    for (const raw of json.slice(0, PAGE_SIZE)) {
        if (!raw || typeof raw !== "object") continue;
        const row = raw as Record<string, unknown>;
        if (row.moderationState !== "APPROVED" || row.isNotTwitchSafe !== false || row.hasCopyright !== false) continue;
        if (typeof row.id !== "string" || !ID.test(row.id) || items.has(row.id)) continue;
        const mediaUrl =
            isTrustedMediaUrl(row.fallbackUrl) && row.fallbackUrl.endsWith(".mp4") ? row.fallbackUrl : row.stickerUrl;
        if (!isTrustedMediaUrl(mediaUrl) || !/\.(mp4|webm)$/.test(mediaUrl)) continue;
        const previewUrl = isTrustedMediaUrl(row.stickerPreview) ? row.stickerPreview : row.stickerAnimatedPreview;
        const video = row.videoData as Record<string, unknown> | undefined;
        items.set(
            row.id,
            checkedItem({
                id: row.id,
                title: title(row.name),
                mediaUrl,
                previewUrl: isTrustedMediaUrl(previewUrl) ? previewUrl : undefined,
                width: positive(video?.width),
                height: positive(video?.height),
                durationMs: typeof video?.duration === "number" ? Math.round(video.duration * 1000) : undefined,
            }),
        );
    }
    // Consume the server page, not just the visible, safe subset. Never automatically fetch the next page.
    return { items: [...items.values()], nextCursor: json.length === PAGE_SIZE ? String(skip + PAGE_SIZE) : undefined };
}

function lookupId(json: unknown): string {
    const id = (json as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !ID.test(id)) throw new Error("MemeAlerts channel unavailable");
    return id;
}

// One lightweight queue per document, including when a composer is closed and reopened.
// One request/second is a conservative client policy, not an advertised service quota.
let queue = Promise.resolve();
let nextRequestAt = 0;
let retryAt = 0;

function limited(): Error {
    return Object.assign(new Error("MemeAlerts rate limited"), { retryAfterMs: Math.max(0, retryAt - Date.now()) });
}

async function read(url: string, body: string, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    if (Date.now() < retryAt) throw limited();
    const delay = nextRequestAt - Date.now();
    if (delay > 0) await new Promise((resolve) => globalThis.setTimeout(resolve, delay));
    signal.throwIfAborted();
    nextRequestAt = Date.now() + 1000;

    const controller = new AbortController();
    const abort = (): void => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timer = globalThis.setTimeout(abort, 15000);
    try {
        const response = await fetch(url, {
            method: "POST",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            redirect: "error",
            cache: "no-store",
            headers: { "Content-Type": "application/json" },
            body,
            signal: controller.signal,
        });
        if (response.status === 429 || (response.status === 503 && response.headers.has("Retry-After"))) {
            const after = response.headers.get("Retry-After")?.trim() || "";
            const until = /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after);
            retryAt = Number.isFinite(until) && until > Date.now() ? until : Date.now() + 60000;
            throw limited();
        }
        if (!response.ok) throw new Error("MemeAlerts catalogue unavailable");
        return response.status === 204 ? [] : await response.json();
    } finally {
        globalThis.clearTimeout(timer);
        signal.removeEventListener("abort", abort);
    }
}

interface Entry<T> {
    promise: Promise<T>;
    controller: AbortController;
    callers: number;
    expires: number;
}

const channels = new Map<string, Entry<string>>();
const pages = new Map<string, Entry<MediaPickerResult>>();

/** Coalesce identical lookups. Cancelling one consumer must not cancel another one's request. */
async function cached<T>(
    cache: Map<string, Entry<T>>,
    url: string,
    params: object,
    signal: AbortSignal,
    parse: (json: unknown) => T,
): Promise<T> {
    signal.throwIfAborted();
    const body = JSON.stringify(params);
    const key = url + "\n" + body;
    let entry = cache.get(key);
    if (!entry || entry.expires <= Date.now() || entry.controller.signal.aborted) {
        const controller = new AbortController();
        const promise = queue.then(() => read(url, body, controller.signal)).then(parse);
        queue = promise.then(
            () => undefined,
            () => undefined,
        );
        entry = { promise, controller, callers: 0, expires: Infinity };
        cache.set(key, entry);
        const task = entry;
        const remove = (): void => {
            if (cache.get(key) === task) cache.delete(key);
        };
        promise.then(() => {
            const ttl = url === BASE + "user/find" ? 30 * 60000 : 60000;
            task.expires = Date.now() + ttl;
            globalThis.setTimeout(remove, ttl);
        }, remove);
    }
    const current = entry;
    current.callers++;
    return new Promise<T>((resolve, reject) => {
        const abort = (): void => {
            if (--current.callers === 0 && current.expires === Infinity) current.controller.abort();
            reject(signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
        current.promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
}

export function createMemeAlertsProvider(
    getChannel: () => string | null,
    send: (item: MediaPickerItem) => Promise<void>,
): MediaPickerProvider {
    return {
        id: "memalerts",
        canBrowse: true,
        isTrustedMediaUrl,
        async search(query, signal, cursor) {
            signal.throwIfAborted();
            const value = getChannel();
            if (!value?.trim()) return { items: [] };
            const username = normalizeMemeAlertsChannel(value);
            if (!username) throw new Error("Invalid MemeAlerts channel");
            const skip = Number(cursor ?? "0");
            if (!Number.isSafeInteger(skip) || skip < 0 || String(skip) !== (cursor ?? "0")) {
                throw new Error("Invalid MemeAlerts cursor");
            }
            const searchQuery = query.trim().slice(0, 160);
            const streamerId = await cached(channels, BASE + "user/find", { username }, signal, lookupId);
            const params = { pageSize: PAGE_SIZE, skip, streamerId };
            return cached(
                pages,
                BASE + (searchQuery ? "sticker/streamer-area/search" : "sticker/streamer-area/catalogue"),
                searchQuery ? { ...params, searchQuery } : { ...params, categories: [], limit: PAGE_SIZE },
                signal,
                (json) => parsePage(json, skip),
            );
        },
        async send(item) {
            return send(checkedItem(item));
        },
    };
}

/** Trust only a configured HTTPS search endpoint, never a room event, query parameter or redirect. */
export function memeAlertsProxyUrl(value: unknown): string | null {
    if (typeof value !== "string") return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" &&
            url.pathname === "/api/memes/search" &&
            !url.username &&
            !url.password &&
            !url.search &&
            !url.hash
            ? url.href
            : null;
    } catch {
        return null;
    }
}

function parseProxyResponse(data: unknown): MediaPickerResult {
    const { items } = (data ?? {}) as { items?: unknown };
    if (!Array.isArray(items)) throw new Error("Unexpected MemeAlerts proxy response");
    const page = new Map<string, MediaPickerItem>();
    for (const raw of items.slice(0, PAGE_SIZE)) {
        if (!raw || typeof raw !== "object") continue;
        try {
            const item = checkedItem(raw);
            page.set(item.id, item);
        } catch {
            // Reject malformed or non-CDN assets individually without dropping the other results.
        }
    }
    return { items: [...page.values()] };
}

export function createMemeAlertsProxy(
    searchUrl: string,
    send: (item: MediaPickerItem) => Promise<void>,
): MediaPickerProvider {
    const url = memeAlertsProxyUrl(searchUrl);
    if (!url) throw new Error("Invalid MemeAlerts search proxy");
    return {
        id: "memalerts",
        canBrowse: true,
        isTrustedMediaUrl,
        search(query, signal) {
            return cached(pages, url, { searchQuery: query.trim().slice(0, 160) }, signal, parseProxyResponse);
        },
        send(item) {
            return send(checkedItem(item));
        },
    };
}
