/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { beforeAll, describe, expect, it } from "vitest";
import { initOnce } from "@vector-im/matrix-wysiwyg";
import { mkEvent } from "test-utils";

import { createPartCreator } from "./__mocks__";
import EditorModel from "./model";
import { createMessageContent, isQuickReaction } from "../components/views/rooms/SendMessageComposer";
import { createMessageContent as richContent } from "../components/views/rooms/wysiwyg_composer/utils/createMessageContent";
import { emojiReference, isCustomEmoji, renderEmojiHtml, resolveDraftEmoji, storeDraftEmoji } from "./customEmoji";
import { htmlSerializeIfNeeded, textSerialize } from "./serialize";

const emoji = { mxc: "mxc://my.host:8448/media-123_GO", alt: "😺", title: "cat" };
const second = { ...emoji, mxc: "mxc://my.host/other", title: "cat_two" };
const roomId = "!room:my.host";
const relation = { rel_type: "m.thread", event_id: "$thread" };

function parse(html: string): HTMLElement {
    const element = document.createElement("div");
    element.innerHTML = html;
    return element;
}

describe("Matrix inline emoticons", () => {
    beforeAll(initOnce, 10000);

    it.each([
        "",
        "//example.org/x",
        "https://x/y",
        "javascript:alert(1)",
        "data:image/svg+xml,test",
        "mxc://x",
        "mxc://x/..",
        "mxc://x/y/z",
        'mxc://x/">',
        "mxc://x/y?auth=1",
        "mxc://x/y#foo",
        "mxc://user@x/abc",
        "mxc://x/%2e%2e",
    ])("rejects unsafe source %s", (mxc) => {
        expect(isCustomEmoji({ ...emoji, mxc })).toBe(false);
        expect(createPartCreator().customEmoji({ ...emoji, mxc })).toBeUndefined();
    });

    it("escapes captions and never executes pack data as HTML, even without Markdown", () => {
        const pc = createPartCreator();
        const unsafe = { ...emoji, alt: '" ><svg onload=bad()>', title: '"><script>bad()</script>' };
        const model = new EditorModel([pc.plain("<b>text</b>"), pc.customEmoji(unsafe)!], pc);
        const element = parse(htmlSerializeIfNeeded(model, { useMarkdown: false })!);
        expect(element.textContent).toBe("<b>text</b>");
        expect(element.querySelector("script, b, svg, [onload]")).toBeNull();
        const img = element.querySelector("img[data-mx-emoticon]")!;
        expect(img.getAttribute("alt")).toBe(unsafe.alt);
        expect(img.getAttribute("title")).toBe(unsafe.title);
        expect(img.getAttribute("src")).toBe(emoji.mxc);
    });

    it("preserves adjacent text, draft cloning, identical fallbacks, replies, threads and Markdown", () => {
        const pc = createPartCreator();
        const model = new EditorModel(
            [pc.plain("before**"), pc.customEmoji(emoji)!, pc.customEmoji(second)!, pc.plain("**after")],
            pc,
        ).clone();
        const reply = mkEvent({
            type: "m.room.message",
            user: "@bob:test",
            room: roomId,
            event: true,
            content: { body: "hi", msgtype: "m.text" },
        });
        const content = createMessageContent("@alice:test", model, reply, relation);
        expect(content.body).toBe("before**😺😺**after");
        expect(content["m.relates_to"]).toMatchObject({ ...relation, "m.in_reply_to": { event_id: reply.getId() } });
        if (!("formatted_body" in content)) throw new Error("Missing formatted emoji text");
        expect(content.format).toBe("org.matrix.custom.html");
        const rendered = parse(content.formatted_body!);
        expect(rendered.textContent).toBe("beforeafter");
        expect(
            Array.from(rendered.querySelectorAll("strong img[data-mx-emoticon]")).map((e) => e.getAttribute("src")),
        ).toEqual([emoji.mxc, second.mxc]);
        expect(content.formatted_body).not.toContain(":mx-");
    });

    it("preserves image metadata when a restored draft is passed back through the model", () => {
        const pc = createPartCreator();
        const original = pc.customEmoji(emoji)!;
        const restored = pc.deserializePart(JSON.parse(JSON.stringify(original.serialize())))!;
        const model = new EditorModel([], pc);
        model.reset([restored]);
        expect(htmlSerializeIfNeeded(model)).toContain(emoji.mxc);
    });

    it("keeps a custom emoji after a plus sign as a message, not a reaction", () => {
        const pc = createPartCreator();
        const model = new EditorModel([pc.plain("+"), pc.customEmoji(emoji)!], pc);
        expect(textSerialize(model)).toBe("+😺");
        expect(isQuickReaction(model)).toBe(false);
        expect(htmlSerializeIfNeeded(model)).toContain("data-mx-emoticon");
    });

    it("does not inject markup into attributes or foreign elements", () => {
        const marker = emojiReference(emoji);
        const html = '<a title="' + marker + '">' + marker + "</a><svg><text>" + marker + "</text></svg>";
        const result = renderEmojiHtml(html, new Map([[marker, emoji]]));
        const el = parse(result);
        expect(el.querySelectorAll("img")).toHaveLength(1);
        expect(el.querySelector("a > img")).not.toBeNull();
        expect(el.querySelector("a")!.title).not.toContain("<img");
        expect(result).not.toContain(marker);
    });

    it("never resolves foreign rooms, threads, pasted HTML, or ordinary shortcodes", () => {
        const marker = storeDraftEmoji(emoji, roomId, relation.event_id);
        for (const [otherRoom, thread] of [
            [roomId, "$other"],
            ["!other:test", relation.event_id],
        ]) {
            const result = resolveDraftEmoji(marker, null, otherRoom, thread);
            expect(result.html).toBeNull();
            expect(result.body).toBe(":cat:");
        }
        const text = ":cat: <img src='http://example.org'> " + marker;
        const result = resolveDraftEmoji(text, null, roomId, relation.event_id);
        expect(result.body).toBe(":cat: <img src='http://example.org'> 😺");
        expect(parse(result.html!).querySelectorAll("img")).toHaveLength(1);
    });

    it.each([true, false])("restores only known references in WYSIWYG (rich=%s)", async (isRich) => {
        const marker = storeDraftEmoji(emoji, roomId, relation.event_id);
        const text = isRich ? "a<strong>" + marker + "</strong>z" : "a" + marker + "z";
        const content = await richContent(text, isRich, { roomId, relation });
        expect(content.body).toContain(emoji.alt);
        expect(content["m.relates_to"]).toMatchObject(relation);
        expect(JSON.stringify(content)).not.toContain(":mx-");
        if (!("formatted_body" in content)) throw new Error("Missing formatted emoji text");
        const html = parse(content.formatted_body!);
        expect(html.textContent).toBe("az");
        expect(html.querySelector(isRich ? "strong img" : "img")?.getAttribute("src")).toBe(emoji.mxc);
    });
});
