/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { EventType, type MatrixClient, type Relations } from "matrix-js-sdk/src/matrix";
import { createTestClient, getRoomContext, mkEvent, mkStubRoom } from "test-utils";
import { act, fireEvent, render, screen, waitFor } from "test-utils-rtl";

import { MatrixClientPeg } from "../../../MatrixClientPeg";
import RoomContext from "../../../contexts/RoomContext";
import type { MediaPickerItem } from "../../../media/MediaPickerProvider";
import SettingsStore from "../../../settings/SettingsStore";
import ReactionPicker from "./ReactionPicker";

const { resolveEmoji, createProviders, onError } = vi.hoisted(() => ({
    resolveEmoji: vi.fn(),
    createProviders: vi.fn(() => [{ id: "emoji" }, { id: "stickers" }]),
    onError: vi.fn(),
}));

vi.mock("../../../media/createMediaPickerProviders", () => ({
    createMediaPickerProviders: createProviders,
    resolveFStikEmoji: resolveEmoji,
}));
vi.mock("../../../emojipicker/EmojiPickerWithRecents", () => ({
    EmojiPickerWithRecents: ({ onChoose }: { onChoose: (unicode: string) => boolean }) => (
        <button onClick={() => onChoose("👍")}>👍</button>
    ),
}));
vi.mock("../rooms/MobileMediaDrawer", () => ({
    MobileMediaDrawer: ({
        mode,
        providers,
        onReaction,
        onClose,
    }: {
        mode: string;
        providers: { id: string }[];
        onReaction(item: MediaPickerItem): Promise<void>;
        onClose(): void;
    }) => (
        <button onClick={() => void onReaction({ id: "1", title: "Star" }).then(onClose, onError)}>
            {mode}:{providers.map((provider) => provider.id).join(",")}
        </button>
    ),
}));

describe("ReactionPicker", () => {
    let client: MatrixClient;
    const mxc = "mxc://matrix.org/abc_DEF-123";

    beforeEach(() => {
        vi.clearAllMocks();
        client = createTestClient();
        vi.spyOn(MatrixClientPeg, "get").mockReturnValue(client);
        vi.spyOn(MatrixClientPeg, "safeGet").mockReturnValue(client);
        resolveEmoji.mockResolvedValue({ mxc, shortcode: "star" });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    function show(mine = false, canSelfRedact = true) {
        const room = mkStubRoom("!room:matrix.org", "Chat", client);
        const target = mkEvent({
            event: true,
            type: "m.room.message",
            room: room.roomId,
            user: "@bob:matrix.org",
            content: { body: "hello", msgtype: "m.text" },
        });
        const own = mkEvent({
            event: true,
            type: "m.reaction",
            user: client.getSafeUserId(),
            room: room.roomId,
            content: { "m.relates_to": { rel_type: "m.annotation", event_id: target.getId(), key: mxc } },
        });
        const reactions = {
            on: vi.fn(),
            off: vi.fn(),
            getAnnotationsBySender: () => ({ [client.getSafeUserId()]: new Set(mine ? [own] : []) }),
        } as unknown as Relations;
        const onFinished = vi.fn();
        const view = render(
            <RoomContext.Provider value={getRoomContext(room, { canReact: true, canSelfRedact })}>
                <ReactionPicker mxEvent={target} reactions={reactions} onFinished={onFinished} />
            </RoomContext.Provider>,
        );
        return { room, target, own, onFinished, ...view };
    }

    async function choose(): Promise<void> {
        fireEvent.click(screen.getByRole("button", { name: "FStik" }));
        fireEvent.click(await screen.findByRole("button", { name: "reaction:emoji" }));
    }

    it("keeps Unicode reactions native and loads no catalogue by default", () => {
        const { room, target } = show();
        fireEvent.click(screen.getByRole("button", { name: "👍" }));
        expect(client.sendEvent).toHaveBeenCalledWith(room.roomId, EventType.Reaction, {
            "m.relates_to": { rel_type: "m.annotation", event_id: target.getId(), key: "👍" },
        });
        expect(createProviders).not.toHaveBeenCalled();
    });

    it("resolves an FStik emoji to an MXC reaction, not a message or Unicode substitute", async () => {
        const { room, target, onFinished } = show();
        await choose();
        await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
        expect(createProviders).toHaveBeenCalledTimes(1);
        expect(resolveEmoji).toHaveBeenCalledWith(room, { id: "1", title: "Star" });
        expect(client.sendEvent).toHaveBeenCalledWith(room.roomId, EventType.Reaction, {
            "m.relates_to": { rel_type: "m.annotation", event_id: target.getId(), key: mxc },
            "com.beeper.reaction.shortcode": "star",
        });
    });

    it("toggles one's existing reaction through redaction, never by deleting the parent", async () => {
        const { room, own } = show(true);
        await choose();
        await waitFor(() => expect(client.redactEvent).toHaveBeenCalledWith(room.roomId, own.getId()));
        expect(client.sendEvent).not.toHaveBeenCalled();
    });

    it("honours disabled self-redaction", async () => {
        show(true, false);
        await choose();
        await waitFor(() => expect(onError).toHaveBeenCalled());
        expect(client.redactEvent).not.toHaveBeenCalled();
        expect(client.sendEvent).not.toHaveBeenCalled();
    });

    it("does not allow direct image URLs", async () => {
        resolveEmoji.mockResolvedValue({ mxc: "https://example.org/a.png", shortcode: "star" });
        show();
        await choose();
        await waitFor(() => expect(onError).toHaveBeenCalled());
        expect(client.sendEvent).not.toHaveBeenCalled();
    });

    it("does not react after closing the picker during an upload", async () => {
        let finish!: () => void;
        resolveEmoji.mockReturnValue(
            new Promise((resolve) => {
                finish = () => resolve({ mxc, shortcode: "star" });
            }),
        );
        const { unmount } = show();
        await choose();
        unmount();
        await act(async () => finish());
        expect(client.sendEvent).not.toHaveBeenCalled();
    });

    it("honours the feature opt-out", () => {
        vi.spyOn(SettingsStore, "getValue").mockReturnValue(false);
        show();
        expect(screen.queryByRole("button", { name: "FStik" })).toBeNull();
    });
});
