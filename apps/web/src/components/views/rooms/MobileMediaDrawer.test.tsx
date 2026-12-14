/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "test-utils-rtl";

import { MobileMediaDrawer } from "./MobileMediaDrawer";
import { loadMediaLibrary, saveMediaLibrary } from "../../../media/MediaPickerLibrary";
import type { MediaPickerProvider, MediaPickerResult } from "../../../media/MediaPickerProvider";

const accountId = "@a:example.org";
const pack = { id: "abc", title: "Garden" };
const item = { id: "1", title: "Daisy", pack };
const base = { accountId, addEmoji: () => true };
function provider(overrides: Partial<MediaPickerProvider> = {}): MediaPickerProvider {
    return {
        id: "emoji",
        canBrowse: true,
        search: vi.fn().mockResolvedValue({ items: [], packs: [pack] }),
        loadPack: vi.fn().mockResolvedValue({ items: [item] }),
        send: vi.fn().mockResolvedValue(undefined),
        ...overrides,
    };
}
function click(name: string): void {
    fireEvent.click(screen.getByRole("button", { name }));
}

describe("MobileMediaDrawer", () => {
    beforeEach(() => localStorage.clear());

    it("renders no external-only drawer when no providers are available", () => {
        const { container } = render(<MobileMediaDrawer {...base} providers={[]} onClose={vi.fn()} />);
        expect(container.querySelector(".mx_MediaDrawer")).toBeNull();
    });

    it("keeps Unicode available and hides unavailable tabs; no automatic API queries", () => {
        const api = provider();
        render(<MobileMediaDrawer {...base} providers={[api]} onClose={vi.fn()} />);
        expect(screen.queryByText("MemeAlerts")).toBeNull();
        expect(screen.queryByText("Stickers")).toBeNull();
        expect(api.search).not.toHaveBeenCalled();
        click("Standard emoji");
        expect(screen.getByRole("tablist")).toBeInTheDocument();
        click("Emoji packs");
        expect(screen.getByRole("searchbox")).toBeInTheDocument();
        expect(api.search).not.toHaveBeenCalled();
    });

    it("debounces text, avoids a duplicate Enter fetch and cancels in-flight searches on tab switch", async () => {
        const api = provider({ search: vi.fn().mockReturnValue(new Promise(() => {})) });
        const other = provider({ id: "stickers" });
        render(<MobileMediaDrawer {...base} providers={[api, other]} onClose={vi.fn()} />);
        const input = screen.getByRole("searchbox");
        fireEvent.change(input, { target: { value: "da" } });
        fireEvent.change(input, { target: { value: "daisy" } });
        expect(api.search).not.toHaveBeenCalled();
        await waitFor(() => expect(api.search).toHaveBeenCalledTimes(1));
        expect(api.search).toHaveBeenCalledWith("daisy", expect.any(AbortSignal), undefined);
        const signal = vi.mocked(api.search).mock.calls[0][1];
        fireEvent.submit(input.closest("form")!);
        expect(signal.aborted).toBe(false);
        click("Stickers");
        expect(signal.aborted).toBe(true);
        expect(api.search).toHaveBeenCalledTimes(1);
        expect(other.search).not.toHaveBeenCalled();
    });

    it("supports empty filtered pages, saves packs and previews, favourites and sends only on explicit actions", async () => {
        const pages: MediaPickerResult[] = [
            { items: [], nextCursor: "2" },
            { items: [], packs: [pack] },
        ];
        const api = provider({ id: "stickers", search: vi.fn(async () => pages.shift()!) });
        const onClose = vi.fn();
        const props = { ...base, providers: [api], initialTab: "stickers" as const, onClose };
        const { unmount } = render(<MobileMediaDrawer {...props} />);
        click("Browse packs");
        fireEvent.click(await screen.findByText("Show more"));
        fireEvent.click(await screen.findByRole("button", { name: "Save pack: Garden" }));
        expect(api.search).toHaveBeenLastCalledWith("", expect.any(AbortSignal), "2");
        unmount();

        render(<MobileMediaDrawer {...props} />);
        click("Garden");
        fireEvent.click(await screen.findByRole("button", { name: "Daisy" }));
        expect(api.send).not.toHaveBeenCalled();
        click("Add to favourites");
        expect(loadMediaLibrary(accountId, api)).toEqual({ packs: [pack], favourites: [item], recent: [] });
        click("Send");
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(api.send).toHaveBeenCalledWith(item);
        expect(loadMediaLibrary(accountId, api).recent).toEqual([item]);
    });

    it("requires a valid public MemeAlerts channel before searching and keeps favourites across changes", async () => {
        let channel: string | null = null;
        const memes = provider({
            id: "memalerts",
            getChannel: () => channel,
            setChannel: (value) => {
                if (!/^[a-z]+$/.test(value)) return false;
                channel = value;
                return true;
            },
            search: vi.fn(async () => ({ items: [item] })),
        });
        render(<MobileMediaDrawer {...base} providers={[memes]} initialTab="memalerts" onClose={vi.fn()} />);
        const input = screen.getByRole("textbox", { name: "MemeAlerts channel" });
        expect(screen.queryByRole("searchbox")).toBeNull();
        fireEvent.change(input, { target: { value: "https://bad.invalid" } });
        click("Save");
        expect(screen.getByRole("alert")).toHaveTextContent("Invalid channel name");
        fireEvent.change(input, { target: { value: "public" } });
        click("Save");
        expect(memes.search).not.toHaveBeenCalled();
        const query = screen.getByRole("searchbox");
        fireEvent.change(query, { target: { value: "test" } });
        fireEvent.submit(query.closest("form")!);
        fireEvent.click(await screen.findByRole("button", { name: "Daisy" }));
        click("Add to favourites");
        click("Back");
        click("Change channel: public");
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "second" } });
        click("Save");
        expect(channel).toBe("second");
        expect(screen.getByRole("button", { name: "Daisy" })).toBeVisible();
        expect(memes.search).toHaveBeenCalledTimes(1);
    });

    it("shows a safe retry state on a rate limit and never exposes provider errors", async () => {
        const api = provider({
            search: vi
                .fn()
                .mockRejectedValueOnce(Object.assign(new Error("provider secret"), { retryAfterMs: 2050 }))
                .mockResolvedValueOnce({ items: [] }),
        });
        render(<MobileMediaDrawer {...base} providers={[api]} onClose={vi.fn()} />);
        click("Browse packs");
        expect(await screen.findByRole("alert")).toHaveTextContent("Try again in 3 s");
        expect(screen.queryByText(/provider secret/)).toBeNull();
        click("Retry");
        expect(await screen.findByText("No results")).toBeInTheDocument();
    });

    it("shows only emoji for reactions, suppresses duplicate sends and never sends chat media", async () => {
        const api = provider();
        const onClose = vi.fn();
        const pending = Promise.withResolvers<void>();
        const onReaction = vi.fn().mockRejectedValueOnce(new Error("private")).mockReturnValueOnce(pending.promise);
        saveMediaLibrary(accountId, api, { packs: [], favourites: [item], recent: [] });
        render(
            <MobileMediaDrawer
                mode="reaction"
                accountId={accountId}
                providers={[api, provider({ id: "stickers" })]}
                onClose={onClose}
                onReaction={onReaction}
            />,
        );
        expect(screen.queryByText("Stickers")).toBeNull();
        click("Daisy");
        click("React");
        expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t send");
        expect(loadMediaLibrary(accountId, api).recent).toEqual([]);
        expect(onClose).not.toHaveBeenCalled();
        click("React");
        expect(screen.getByRole("button", { name: "Loading…" })).toBeDisabled();
        expect(onReaction).toHaveBeenCalledTimes(2);
        expect(api.send).not.toHaveBeenCalled();
        await act(async () => pending.resolve());
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(loadMediaLibrary(accountId, api).recent).toEqual([item]);
    });
});
