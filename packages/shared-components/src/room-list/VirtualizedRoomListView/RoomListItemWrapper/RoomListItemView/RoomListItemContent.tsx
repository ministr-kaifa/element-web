/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { type JSX, memo, type ReactNode } from "react";
import { Text, Tooltip } from "@vector-im/compound-web";
import classNames from "classnames";
import { CheckIcon, PinSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { Flex } from "../../../../core/utils/Flex";
import { useViewModel } from "../../../../core/viewmodel";
import { NotificationDecoration } from "./NotificationDecoration";
import { RoomListItemHoverMenu } from "./RoomListItemHoverMenu";
import { type Room, type RoomListItemViewModel } from "./RoomListItemView";
import styles from "./RoomListItemView.module.css";

/**
 * Props for {@link RoomListItemContent}.
 */
export interface RoomListItemContentProps {
    /** The room item view model */
    vm: RoomListItemViewModel;
    /** The optional author ID requests the smaller mobile message avatar instead of the room avatar. */
    renderAvatar: (room: Room, mobile?: boolean, authorId?: string) => ReactNode;
    /** Whether the item is being dragged */
    isDragging?: boolean;
    /** Whether to mount the hover menu, which the row reveals on hover, keyboard focus or an open menu */
    showHoverMenu?: boolean;
    /** Reports each hover menu popover opening and closing to the row */
    onMenuOpenChange?: (open: boolean) => void;
}

/**
 * The inner content of a room list item: avatar, room name, message preview,
 * hover menu and notification decoration. Used both inside the full
 * {@link RoomListItemView} and inside the drag overlay.
 */
export const RoomListItemContent = memo(function RoomListItemContent({
    vm,
    renderAvatar,
    isDragging = false,
    showHoverMenu = false,
    onMenuOpenChange,
}: RoomListItemContentProps): JSX.Element {
    const item = useViewModel(vm);

    return (
        <Flex
            className={classNames(styles.container, {
                [styles.dragging]: isDragging,
            })}
            gap="var(--cpd-space-3x)"
            align="center"
        >
            {item.mobile ? renderAvatar(item.room, true) : renderAvatar(item.room)}
            <Flex className={styles.content} gap="var(--cpd-space-2x)" align="center" justify="space-between">
                {/* We truncate the room name when too long. Title here is to show the full name on hover */}
                <div className={styles.ellipsis}>
                    <div className={styles.roomName} title={item.name} data-testid="room-name">
                        {item.name}
                        {item.userStatus && (
                            <Tooltip description={item.userStatus.text} maxWidth="30ch" maxLines={1}>
                                <Text as="span" className={styles.userStatusEmoji}>
                                    {item.userStatus.emoji}
                                </Text>
                            </Tooltip>
                        )}
                    </div>

                    {item.messagePreview && (
                        <Text as="div" size="sm" className={styles.ellipsis} title={item.messagePreview}>
                            {item.mobile?.authorId ? (
                                <span className={styles.previewWithAuthor}>
                                    <span
                                        className={styles.authorAvatar}
                                        aria-hidden="true"
                                        data-testid="preview-author"
                                    >
                                        {renderAvatar(item.room, true, item.mobile.authorId)}
                                    </span>
                                    <span className={styles.ellipsis}>{item.messagePreview}</span>
                                </span>
                            ) : (
                                item.messagePreview
                            )}
                        </Text>
                    )}
                </div>
                {!isDragging && showHoverMenu && (item.showMoreOptionsMenu || item.showNotificationMenu) && (
                    <RoomListItemHoverMenu
                        showMoreOptionsMenu={item.showMoreOptionsMenu}
                        showNotificationMenu={item.showNotificationMenu}
                        vm={vm}
                        onMenuOpenChange={onMenuOpenChange}
                    />
                )}

                {/* aria-hidden because we summarise the unread count/notification status in a11yLabel */}
                <div className={styles.notificationDecoration} aria-hidden={true}>
                    {item.mobile ? (
                        <>
                            {item.mobile.time && (
                                <span className={styles.time}>
                                    {item.mobile.outgoing && (
                                        <span className={styles.checks} data-status={item.mobile.outgoing}>
                                            <CheckIcon width="16" height="16" />
                                            {item.mobile.outgoing === "read" && <CheckIcon width="16" height="16" />}
                                        </span>
                                    )}
                                    {item.mobile.time}
                                </span>
                            )}
                            <span className={styles.badges}>
                                {item.isFavourite && <PinSolidIcon width="16" height="16" />}
                                <NotificationDecoration {...item.notification} />
                            </span>
                        </>
                    ) : (
                        <NotificationDecoration {...item.notification} />
                    )}
                </div>
            </Flex>
        </Flex>
    );
});
