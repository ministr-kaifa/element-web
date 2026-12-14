/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useMemo, useRef } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";

import { _t } from "../../../languageHandler";
import { type MediaPickerItem } from "../../../media/MediaPickerProvider";
import { createMediaPickerProviders, resolveFStikEmoji } from "../../../media/createMediaPickerProviders";
import { MobileMediaDrawer } from "../rooms/MobileMediaDrawer";

interface Props {
    room: Room;
    onChoose: (mxc: string, shortcode: string) => Promise<void>;
    onFinished: () => void;
}

/** The catalogue only loads on explicit selection; it never receives message text or tokens. */
export default function FStikReactionPicker({ room, onChoose, onFinished }: Props): JSX.Element {
    const providers = useMemo(
        () => createMediaPickerProviders({ room, threadId: null }).filter((provider) => provider.id === "emoji"),
        [room],
    );
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    const react = async (item: MediaPickerItem): Promise<void> => {
        const { mxc, shortcode } = await resolveFStikEmoji(room, item);
        // Upload can finish after the user dismissed the picker or changed its tab.
        if (!mounted.current) throw new Error(_t("timeline|send_state_failed"));
        await onChoose(mxc, shortcode);
    };

    if (!providers.length) return <div role="alert">{_t("timeline|send_state_failed")}</div>;
    return (
        <MobileMediaDrawer
            mode="reaction"
            accountId={room.client.getSafeUserId()}
            providers={providers}
            onReaction={react}
            onClose={onFinished}
        />
    );
}
