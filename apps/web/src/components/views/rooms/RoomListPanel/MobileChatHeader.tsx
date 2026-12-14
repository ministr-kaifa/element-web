/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useContext, useEffect, useRef, useState } from "react";
import { RoomEvent, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { CheckboxMenuItem, IconButton, Menu, MenuItem } from "@vector-im/compound-web";
import {
    ChatIcon,
    ExploreIcon,
    OverflowHorizontalIcon,
    PreferencesIcon,
    RoomIcon,
    SearchIcon,
    SettingsIcon,
    SpaceIcon,
    UserAddIcon,
    VideoCallIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import { UserMenu, useCreateAutoDisposedViewModel, useViewModel } from "@element-hq/web-shared-components";

import { _t } from "../../../../languageHandler";
import { SDKContext } from "../../../../contexts/SDKContext";
import { useMatrixClientContext } from "../../../../contexts/MatrixClientContext";
import { shouldShowComponent } from "../../../../customisations/helpers/UIComponents";
import { UIComponent } from "../../../../settings/UIFeature";
import { Action } from "../../../../dispatcher/actions";
import dispatcher from "../../../../dispatcher/dispatcher";
import { useDispatcher } from "../../../../hooks/useDispatcher";
import { useEventEmitter, useEventEmitterState } from "../../../../hooks/useEventEmitter";
import { useRoomMemberCount } from "../../../../hooks/useRoomMembers";
import { useRoomName } from "../../../../hooks/useRoomName";
import { OwnProfileStore } from "../../../../stores/OwnProfileStore";
import { NotificationStateEvents } from "../../../../stores/notifications/NotificationState";
import { UPDATE_STATUS_INDICATOR } from "../../../../stores/notifications/RoomNotificationStateStore";
import { MetaSpace, UPDATE_INVITED_SPACES, UPDATE_TOP_LEVEL_SPACES } from "../../../../stores/spaces";
import { UserMenuViewModel } from "../../../../viewmodels/menus/UserMenuViewModel";
import { type RoomListHeaderViewModel } from "../../../../viewmodels/room-list/RoomListHeaderViewModel";
import RoomAvatar from "../../avatars/RoomAvatar";
import SpaceCreateMenu from "../../spaces/SpaceCreateMenu";
import { ThreadsActivityCentre } from "../../spaces/threads-activity-centre";

function SpaceTab({ space, selected }: { space?: Room; selected: boolean }): JSX.Element {
    const { spaceStore, roomNotificationStateStore } = useContext(SDKContext);
    const spaceId = space?.roomId ?? MetaSpace.Home;
    const name = useRoomName(space);
    const invitation = space?.getMyMembership() === KnownMembership.Invite;
    const ref = useRef<HTMLButtonElement>(null);
    const notifications = space && !invitation ? spaceStore.getNotificationState(spaceId) : undefined;
    const count = useEventEmitterState(
        notifications ?? roomNotificationStateStore,
        notifications ? NotificationStateEvents.Update : UPDATE_STATUS_INDICATOR,
        () => notifications?.count ?? roomNotificationStateStore.globalState.count,
    );

    useEffect(() => {
        if (selected) ref.current?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
    }, [selected]);

    const select = (): void => {
        if (invitation) {
            dispatcher.dispatch({ action: Action.ViewRoom, room_id: spaceId });
        } else {
            // Only filter the list. Desktop-style context switching would reopen a room
            // and immediately hide both the just-selected tab and its chats.
            spaceStore.setActiveSpace(spaceId, false);
        }
    };

    return (
        <button
            ref={ref}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls="mx_MobileChat_rooms"
            tabIndex={selected ? 0 : -1}
            onClick={select}
        >
            {space && (
                <RoomAvatar room={space} size="22px" type="round" className="mx_MobileChat_tabAvatar" aria-hidden />
            )}
            <span className="mx_MobileChat_tabName" dir="auto">
                {space ? name : _t("common|all_chats")}
            </span>
            {(invitation || count > 0) && <span className="mx_MobileChat_count">{invitation ? "!" : count}</span>}
        </button>
    );
}

function SpaceTabs({ activeSpace }: { activeSpace: string }): JSX.Element {
    const { spaceStore } = useContext(SDKContext);
    const client = useMatrixClientContext();
    const getSpaces = (): Room[] => {
        // Keep Element's configured order, then include joined subspaces only once,
        // even if they are reachable through multiple parents or a cyclic hierarchy.
        const spaces = new Map(spaceStore.spacePanelSpaces.map((space) => [space.roomId, space]));
        for (const room of client.getVisibleRooms()) {
            if (room.isSpaceRoom() && room.getMyMembership() === KnownMembership.Join) spaces.set(room.roomId, room);
        }
        for (const invite of spaceStore.invitedSpaces) spaces.set(invite.roomId, invite);
        return [...spaces.values()];
    };
    const [spaces, setSpaces] = useState(getSpaces);
    useEventEmitter(spaceStore, UPDATE_TOP_LEVEL_SPACES, () => setSpaces(getSpaces()));
    useEventEmitter(spaceStore, UPDATE_INVITED_SPACES, () => setSpaces(getSpaces()));
    useEventEmitter(client, RoomEvent.MyMembership, (room: Room) => {
        if (room.isSpaceRoom()) setSpaces(getSpaces());
    });

    const onKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>): void => {
        const tabs = Array.from(ev.currentTarget.querySelectorAll("button"));
        const index = tabs.indexOf(ev.target as HTMLButtonElement);
        if (index < 0) return;
        const rtl = getComputedStyle(ev.currentTarget).direction === "rtl";
        let next: number;
        switch (ev.key) {
            case "Home":
                next = 0;
                break;
            case "End":
                next = tabs.length - 1;
                break;
            case "ArrowRight":
                next = index + (rtl ? -1 : 1);
                break;
            case "ArrowLeft":
                next = index + (rtl ? 1 : -1);
                break;
            default:
                return;
        }
        ev.preventDefault();
        tabs[(next + tabs.length) % tabs.length].focus();
    };

    return (
        <div
            className="mx_MobileChat_tabs"
            role="tablist"
            tabIndex={-1}
            aria-label={_t("common|spaces")}
            onKeyDown={onKeyDown}
        >
            <SpaceTab selected={activeSpace === MetaSpace.Home} />
            {spaces.map((space) => (
                <SpaceTab key={space.roomId} space={space} selected={activeSpace === space.roomId} />
            ))}
        </div>
    );
}

function SpaceSummary({ space, onOpen }: { space: Room; onOpen: () => void }): JSX.Element {
    const name = useRoomName(space);
    const count = useRoomMemberCount(space);
    return (
        <button
            type="button"
            className="mx_MobileLayout_spaceSummary"
            onClick={onOpen}
            title={_t("space|context_menu|home")}
        >
            <RoomAvatar room={space} size="36px" type="square" aria-hidden />
            <span>
                <strong dir="auto">{name}</strong>
                {_t("common|n_members", { count })}
            </span>
        </button>
    );
}

function ChatMenu({ vm }: { vm: RoomListHeaderViewModel }): JSX.Element {
    const [open, setOpen] = useState(false);
    const [creatingSpace, setCreatingSpace] = useState(false);
    const {
        title,
        canStartChat,
        canCreateRoom,
        canCreateVideoRoom,
        displaySpaceMenu,
        canInviteInSpace,
        canAccessSpaceSettings,
        isMessagePreviewEnabled,
    } = useViewModel(vm);
    return (
        <>
            <Menu
                open={open}
                onOpenChange={setOpen}
                showTitle={false}
                title={_t("common|options")}
                align="end"
                trigger={
                    <IconButton size="40px" aria-label={_t("common|options")}>
                        <OverflowHorizontalIcon />
                    </IconButton>
                }
            >
                {canStartChat && (
                    <MenuItem
                        Icon={ChatIcon}
                        label={_t("onboarding|send_dm")}
                        onSelect={vm.createChatRoom}
                        hideChevron
                    />
                )}
                {canCreateRoom && (
                    <MenuItem Icon={RoomIcon} label={_t("action|new_room")} onSelect={vm.createRoom} hideChevron />
                )}
                {canCreateVideoRoom && (
                    <MenuItem
                        Icon={VideoCallIcon}
                        label={_t("action|new_video_room")}
                        onSelect={vm.createVideoRoom}
                        hideChevron
                    />
                )}
                {shouldShowComponent(UIComponent.ExploreRooms) && (
                    <MenuItem
                        Icon={ExploreIcon}
                        label={_t("action|explore_rooms")}
                        onSelect={() => dispatcher.fire(Action.ViewRoomDirectory)}
                        hideChevron
                    />
                )}
                {shouldShowComponent(UIComponent.CreateSpaces) && (
                    <MenuItem
                        Icon={SpaceIcon}
                        label={_t("create_space|label")}
                        onSelect={() => setCreatingSpace(true)}
                        hideChevron
                    />
                )}
                {canInviteInSpace && (
                    <MenuItem Icon={UserAddIcon} label={_t("action|invite")} onSelect={vm.inviteInSpace} hideChevron />
                )}
                {displaySpaceMenu && (
                    <MenuItem
                        Icon={PreferencesIcon}
                        label={_t("common|preferences")}
                        onSelect={vm.openSpacePreferences}
                        hideChevron
                    />
                )}
                {canAccessSpaceSettings && (
                    <MenuItem
                        Icon={SettingsIcon}
                        label={_t("space_settings|title", { spaceName: title })}
                        onSelect={vm.openSpaceSettings}
                        hideChevron
                    />
                )}
                <CheckboxMenuItem
                    label={_t("settings|show_message_previews")}
                    checked={isMessagePreviewEnabled}
                    onSelect={vm.toggleMessagePreview}
                />
                <MenuItem
                    Icon={SettingsIcon}
                    label={_t("common|settings")}
                    onSelect={() => dispatcher.fire(Action.ViewUserSettings)}
                    hideChevron
                />
            </Menu>
            {creatingSpace && <SpaceCreateMenu onFinished={() => setCreatingSpace(false)} />}
        </>
    );
}

export function MobileChatHeader({
    activeSpace,
    vm,
}: {
    activeSpace: string;
    vm: RoomListHeaderViewModel;
}): JSX.Element {
    const { spaceStore } = useContext(SDKContext);
    const client = useMatrixClientContext();
    const account = useCreateAutoDisposedViewModel(
        () => new UserMenuViewModel({ ownProfileStore: OwnProfileStore.instance }, dispatcher, client, true),
    );
    useDispatcher(dispatcher, (payload) => {
        if (payload.action === Action.ToggleUserMenu) account.setOpen(!account.getSnapshot().open);
    });
    const space = spaceStore.activeSpaceRoom;
    return (
        <header className="mx_MobileChat_header">
            <div className="mx_MobileChat_bar">
                <UserMenu vm={account} className="mx_UserMenu" />
                <h1>{_t("room_list|section|chats")}</h1>
                <ThreadsActivityCentre />
                {shouldShowComponent(UIComponent.FilterContainer) && (
                    <IconButton
                        size="40px"
                        aria-label={_t("action|search")}
                        onClick={() => dispatcher.fire(Action.OpenSpotlight)}
                    >
                        <SearchIcon />
                    </IconButton>
                )}
                <ChatMenu vm={vm} />
            </div>
            <SpaceTabs activeSpace={activeSpace} />
            {space && <SpaceSummary key={space.roomId} space={space} onOpen={vm.openSpaceHome} />}
        </header>
    );
}
