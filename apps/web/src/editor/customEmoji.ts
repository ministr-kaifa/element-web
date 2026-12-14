/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { getHttpUriForMxc, type IEventRelation, THREAD_RELATION_TYPE } from "matrix-js-sdk/src/matrix";
import escapeHtml from "escape-html";

/** Only already uploaded public media can be inserted as an inline Matrix emoticon. */
export interface CustomEmoji {
    mxc: string;
    alt: string;
    title?: string;
}

export function isCustomEmoji(value: unknown): value is CustomEmoji {
    if (!value || typeof value !== "object") return false;
    const { mxc, alt, title } = value as Partial<CustomEmoji>;
    if (typeof mxc !== "string" || mxc.length > 1024 || !/^mxc:\/\/[^/]+\/[\w-]+$/.test(mxc)) return false;
    if (typeof alt !== "string" || !alt.trim() || alt.length > 256) return false;
    if (title !== undefined && (typeof title !== "string" || title.length > 256)) return false;
    return Boolean(getHttpUriForMxc("https://matrix.invalid", mxc));
}

export function emojiThreadId(relation?: IEventRelation): string | undefined {
    return relation?.rel_type === THREAD_RELATION_TYPE.name ? relation.event_id : undefined;
}

// CIDER produces a fresh marker just for the Markdown pass. The WASM composer can only
// insert text, so its draft also needs to remember the marker across a reload.
// Alphanumeric fences on the temporary CIDER references preserve Markdown emphasis
// even when the image touches a word, e.g. before**[image]**after.
const references = /:mx-([a-z0-9-]{1,24})-[a-f0-9]{16}:/g;
const temporaryReferences = /Q:mx-([a-z0-9-]{1,24})-[a-f0-9]{16}:Q/g;
const cacheKey = "mx_inline_emoji_drafts_v1";
type Draft = { roomId: string; threadId?: string; emoji: CustomEmoji };
let drafts: Map<string, Draft> | undefined;

function getDrafts(): Map<string, Draft> {
    if (drafts) return drafts;
    try {
        drafts = new Map(JSON.parse(localStorage.getItem(cacheKey) ?? "[]"));
    } catch {
        drafts = new Map();
    }
    return drafts;
}

export function emojiReference(emoji: CustomEmoji): string {
    const name = (emoji.title || emoji.alt)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    return ":mx-" + (name.slice(0, 24) || "emoji") + "-" + crypto.randomUUID().replaceAll("-", "").slice(0, 16) + ":";
}

export function storeDraftEmoji(emoji: CustomEmoji, roomId: string, threadId?: string): string {
    const marker = emojiReference(emoji);
    const entries = getDrafts();
    entries.set(marker, { roomId, threadId, emoji: { mxc: emoji.mxc, alt: emoji.alt, title: emoji.title } });
    while (entries.size > 256) entries.delete(entries.keys().next().value!);
    try {
        localStorage.setItem(cacheKey, JSON.stringify([...entries]));
    } catch {
        // Private browsing: the in-memory map still supports this session.
    }
    return marker;
}

/** Never expand an image in a URL, tag, raw-text element, SVG or attribute. */
export function renderEmojiHtml(html: string, lookup: ReadonlyMap<string, CustomEmoji>, temporary = false): string {
    const pattern = temporary ? temporaryReferences : references;
    const template = document.createElement("template");
    template.innerHTML = html;
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    const textNodes: Node[] = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);
    for (const text of textNodes) {
        const source = text.nodeValue ?? "";
        if (!source.includes(":mx-") || text.parentElement?.closest("script, style, svg, math, textarea, title"))
            continue;
        let offset = 0;
        const fragment = document.createDocumentFragment();
        for (const match of source.matchAll(pattern)) {
            const emoji = lookup.get(match[0]);
            if (!isCustomEmoji(emoji)) continue;
            const image = document.createElement("img");
            image.setAttribute("data-mx-emoticon", "");
            image.setAttribute("src", emoji.mxc);
            image.alt = emoji.alt;
            image.title = emoji.title || emoji.alt;
            image.width = image.height = 20;
            fragment.append(source.slice(offset, match.index), image);
            offset = match.index + match[0].length;
        }
        if (offset > 0) {
            fragment.append(source.slice(offset));
            text.parentNode!.replaceChild(fragment, text);
        }
    }
    // A reference used as a Markdown link target must never turn into markup or escape onto the wire.
    return template.innerHTML.replace(pattern, (marker, name: string) =>
        temporary && !lookup.has(marker) ? marker : ":" + name + ":",
    );
}

export function resolveDraftEmoji(
    body: string,
    html: string | null,
    roomId?: string,
    threadId?: string,
): { body: string; html: string | null } {
    if (!body.includes(":mx-") && !html?.includes(":mx-")) return { body, html };
    const lookup = new Map<string, CustomEmoji>();
    const fallback = body.replace(references, (marker, name: string) => {
        const draft = getDrafts().get(marker);
        if (!roomId || draft?.roomId !== roomId || draft.threadId !== threadId || !isCustomEmoji(draft.emoji)) {
            return ":" + name + ":";
        }
        lookup.set(marker, draft.emoji);
        return draft.emoji.alt;
    });
    if (!lookup.size) return { body: fallback, html: html?.replace(references, ":$1:") ?? null };
    return { body: fallback, html: renderEmojiHtml(html ?? escapeHtml(body).replace(/\n/g, "<br>"), lookup) };
}
