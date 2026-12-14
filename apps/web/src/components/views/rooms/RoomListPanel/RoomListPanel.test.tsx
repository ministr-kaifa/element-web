/*
 * Copyright 2025 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach } from "vitest";
import React from "react";
import { render, screen } from "test-utils-rtl";
import { clientAndSDKContextRenderOptions, createTestClient, mkSpace, TestSDKContext } from "test-utils";
import userEvent from "@testing-library/user-event";
import { mockMobileLayout } from "test-utils/mobileLayout";

import { RoomListPanel } from "./RoomListPanel";
import defaultDispatcher from "../../../../dispatcher/dispatcher";
import { Action } from "../../../../dispatcher/actions";
import { MatrixClientPeg } from "../../../../MatrixClientPeg";
import DMRoomMap from "../../../../utils/DMRoomMap";
import { shouldShowComponent } from "../../../../customisations/helpers/UIComponents";
import { MetaSpace } from "../../../../stores/spaces";
import { LandmarkNavigation } from "../../../../accessibility/LandmarkNavigation";
import { ReleaseAnnouncementStore } from "../../../../stores/ReleaseAnnouncementStore";

vi.mock("../../../../customisations/helpers/UIComponents", () => ({
    shouldShowComponent: vi.fn(),
}));

vi.mock("../../../../accessibility/LandmarkNavigation", () => ({
    LandmarkNavigation: {
        findAndFocusNextLandmark: vi.fn(),
    },
    Landmark: {
        ROOM_SEARCH: "something",
    },
}));

// mock out release announcements as they interfere with what's focused
// (this can be removed once the new room list announcement is gone)
vi.spyOn(ReleaseAnnouncementStore.instance, "getReleaseAnnouncement").mockReturnValue(null);

describe("<RoomListPanel />", () => {
    const client = createTestClient();
    const sdkContext = new TestSDKContext();
    sdkContext._client = client;

    function renderComponent() {
        return render(
            <RoomListPanel activeSpace={MetaSpace.Home} />,
            clientAndSDKContextRenderOptions(client, sdkContext),
        );
    }

    beforeEach(() => {
        vi.clearAllMocks();

        // By default, we consider shouldShowComponent(UIComponent.FilterContainer) should return true
        vi.mocked(shouldShowComponent).mockReturnValue(true);
    });

    it("should render the RoomListSearch component when UIComponent.FilterContainer is at true", () => {
        renderComponent();
        expect(screen.getByRole("button", { name: "Search Ctrl K" })).toBeInTheDocument();
    });

    it("should not render the RoomListSearch component when UIComponent.FilterContainer is at false", () => {
        vi.mocked(shouldShowComponent).mockReturnValue(false);
        renderComponent();
        expect(screen.queryByRole("button", { name: "Search Ctrl K" })).toBeNull();
    });

    it("opens mobile space tabs without restoring the last room or hiding the list", async () => {
        mockMobileLayout();
        const space = mkSpace(client, "!space:server");
        space.name = "Weekend";
        const peg = vi.spyOn(MatrixClientPeg, "safeGet").mockReturnValue(client);
        const dm = vi.spyOn(DMRoomMap, "shared").mockReturnValue(new DMRoomMap(client));
        const roots = vi.spyOn(sdkContext.spaceStore, "spacePanelSpaces", "get").mockReturnValue([space]);
        const select = vi.spyOn(sdkContext.spaceStore, "setActiveSpace").mockImplementation(() => {});
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        try {
            renderComponent();
            expect(screen.getByRole("heading", { name: "Chats" })).toBeVisible();
            expect(screen.getAllByRole("tab")[0]).toHaveTextContent("All Chats");
            expect(screen.getByRole("tab", { name: "All Chats" })).toHaveAttribute("aria-selected", "true");
            expect(screen.getByRole("tab", { name: "All Chats" }).querySelector(".mx_BaseAvatar")).toBeNull();
            expect(screen.getByRole("tab", { name: "Weekend" }).querySelector(".mx_BaseAvatar")).toHaveAttribute(
                "aria-hidden",
                "true",
            );
            expect(screen.queryByTestId("primary-filters")).not.toBeInTheDocument();
            await userEvent.click(screen.getByRole("tab", { name: "Weekend" }));
            expect(select).toHaveBeenCalledWith(space.roomId, false);
            await userEvent.click(screen.getByRole("tab", { name: "All Chats" }));
            expect(select).toHaveBeenCalledWith(MetaSpace.Home, false);
            await userEvent.click(screen.getByRole("button", { name: "Search" }));
            expect(dispatch).toHaveBeenCalledWith({ action: Action.OpenSpotlight }, false);
        } finally {
            roots.mockRestore();
            select.mockRestore();
            dispatch.mockRestore();
            dm.mockRestore();
            peg.mockRestore();
        }
    });

    it("shows the active space summary above its chats on mobile", async () => {
        mockMobileLayout();
        const space = mkSpace(client, "!space:server");
        space.name = "Weekend";
        const peg = vi.spyOn(MatrixClientPeg, "safeGet").mockReturnValue(client);
        const dm = vi.spyOn(DMRoomMap, "shared").mockReturnValue(new DMRoomMap(client));
        const roots = vi.spyOn(sdkContext.spaceStore, "spacePanelSpaces", "get").mockReturnValue([space]);
        const active = vi.spyOn(sdkContext.spaceStore, "activeSpaceRoom", "get").mockReturnValue(space);
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        try {
            render(<RoomListPanel activeSpace={space.roomId} />, clientAndSDKContextRenderOptions(client, sdkContext));
            const summary = screen.getByRole("button", { name: /Weekend/ });
            expect(summary.querySelector(".mx_BaseAvatar")).toBeInTheDocument();
            expect(summary).toHaveTextContent("1 member");
            expect(screen.getByRole("tab", { name: "Weekend" })).toHaveAttribute("aria-selected", "true");
            expect(screen.getByRole("tabpanel", { name: "Room list" })).toBeInTheDocument();
            await userEvent.click(summary);
            expect(dispatch).toHaveBeenCalledWith(
                expect.objectContaining({ action: Action.ViewRoom, room_id: space.roomId }),
            );
        } finally {
            roots.mockRestore();
            active.mockRestore();
            dispatch.mockRestore();
            dm.mockRestore();
            peg.mockRestore();
        }
    });

    it("should move to the next landmark when the shortcut key is pressed", async () => {
        renderComponent();

        const userEv = userEvent.setup();

        // Pick something arbitrary and focusable in the room list component and focus it
        const exploreRooms = screen.getByRole("button", { name: "Explore rooms" });
        exploreRooms.focus();
        expect(exploreRooms).toHaveFocus();

        screen.getByRole("navigation", { name: "Room list" }).focus();
        await userEv.keyboard("{Control>}{F6}{/Control}");

        expect(LandmarkNavigation.findAndFocusNextLandmark).toHaveBeenCalled();
    });

    it("should not move to the next landmark if room list loses focus", async () => {
        renderComponent();

        const userEv = userEvent.setup();

        // Pick something arbitrary and focusable in the room list component and focus it
        const exploreRooms = screen.getByRole("button", { name: "Explore rooms" });
        exploreRooms.focus();
        expect(exploreRooms).toHaveFocus();

        exploreRooms.blur();
        expect(exploreRooms).not.toHaveFocus();

        await userEv.keyboard("{Control>}{F6}{/Control}");

        expect(LandmarkNavigation.findAndFocusNextLandmark).not.toHaveBeenCalled();
    });
});
