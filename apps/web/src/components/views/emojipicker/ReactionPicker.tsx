/*
Copyright 2024 New Vector Ltd.
Copyright 2020 The Matrix.org Foundation C.I.C.
Copyright 2019 Tulir Asokan <tulir@maunium.net>

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React from "react";
import { type MatrixEvent, EventType, type Relations, RelationsEvent } from "matrix-js-sdk/src/matrix";

import { MatrixClientPeg } from "../../../MatrixClientPeg";
import dis from "../../../dispatcher/dispatcher";
import { Action } from "../../../dispatcher/actions";
import RoomContext from "../../../contexts/RoomContext";
import { type FocusComposerPayload } from "../../../dispatcher/payloads/FocusComposerPayload";
import { EmojiPickerWithRecents } from "../../../emojipicker/EmojiPickerWithRecents";
import { _t } from "../../../languageHandler";
import SettingsStore from "../../../settings/SettingsStore";
import {
    isReactionMxc,
    reactionContent,
} from "../../../viewmodels/room/timeline/event-tile/reactions/reactionShortcode";

const FStikReactionPicker = React.lazy(() => import("./FStikReactionPicker"));

interface IProps {
    mxEvent: MatrixEvent;
    reactions?: Relations | null | undefined;
    onFinished(): void;
}

interface IState {
    selectedEmojis: Set<string>;
    custom: boolean;
}

class ReactionPicker extends React.Component<IProps, IState> {
    public static contextType = RoomContext;
    declare public context: React.ContextType<typeof RoomContext>;

    public constructor(props: IProps) {
        super(props);

        this.state = {
            selectedEmojis: new Set(Object.keys(this.getReactions())),
            custom: false,
        };
    }

    public componentDidMount(): void {
        this.addListeners();
    }

    public componentDidUpdate(prevProps: IProps): void {
        if (prevProps.reactions !== this.props.reactions) {
            this.removeListeners(prevProps.reactions);
            this.addListeners();
            this.onReactionsChange();
        }
    }

    private addListeners(): void {
        if (this.props.reactions) {
            this.props.reactions.on(RelationsEvent.Add, this.onReactionsChange);
            this.props.reactions.on(RelationsEvent.Remove, this.onReactionsChange);
            this.props.reactions.on(RelationsEvent.Redaction, this.onReactionsChange);
        }
    }

    public componentWillUnmount(): void {
        this.removeListeners(this.props.reactions);
    }

    private removeListeners(reactions: IProps["reactions"]): void {
        reactions?.off(RelationsEvent.Add, this.onReactionsChange);
        reactions?.off(RelationsEvent.Remove, this.onReactionsChange);
        reactions?.off(RelationsEvent.Redaction, this.onReactionsChange);
    }

    private getReactions(): Record<string, string> {
        if (!this.props.reactions) {
            return {};
        }
        const userId = MatrixClientPeg.safeGet().getSafeUserId();
        const myAnnotations = this.props.reactions.getAnnotationsBySender()?.[userId] ?? new Set<MatrixEvent>();
        return Object.fromEntries(
            [...myAnnotations.values()]
                .filter((event) => !event.isRedacted())
                .map((event) => [event.getRelation()?.key, event.getId()]),
        );
    }

    private onReactionsChange = (): void => {
        this.setState({
            selectedEmojis: new Set(Object.keys(this.getReactions())),
        });
    };

    /** Native emoji and custom images use the same annotation/redaction path. */
    private toggle(reaction: string, shortcode?: string): { added: boolean; result: Promise<unknown> } | undefined {
        const { mxEvent } = this.props;
        const client = MatrixClientPeg.safeGet();
        const roomId = mxEvent.getRoomId();
        const eventId = mxEvent.getId();
        if (!roomId || !eventId || mxEvent.isRedacted()) return;
        const mine = this.getReactions();
        if (Object.hasOwn(mine, reaction)) {
            if (!this.context.canSelfRedact) return;
            return { added: false, result: client.redactEvent(roomId, mine[reaction]) };
        }
        const result = client.sendEvent(roomId, EventType.Reaction, reactionContent(eventId, reaction, shortcode));
        dis.dispatch({ action: "message_sent" });
        return { added: true, result };
    }

    private finish = (): void => {
        this.props.onFinished();
        dis.dispatch<FocusComposerPayload>({
            action: Action.FocusAComposer,
            context: this.context.timelineRenderingType,
        });
    };

    private onChoose = (reaction: string): boolean => {
        const update = this.toggle(reaction);
        this.finish();
        // Removing a reaction must not bump the native emoji recents.
        return update?.added ?? false;
    };

    private isEmojiDisabled = (unicode: string): boolean => {
        if (!this.getReactions()[unicode]) return false;
        if (this.context.canSelfRedact) return false;

        return true;
    };

    public render(): React.ReactNode {
        const { mxEvent } = this.props;
        const { room, canReact } = this.context;
        const available =
            room &&
            room.roomId === mxEvent.getRoomId() &&
            canReact &&
            SettingsStore.getValue("feature_render_reaction_images");
        const custom = !!available && this.state.custom;
        const onCustomChoose = async (mxc: string, shortcode: string): Promise<void> => {
            // Validate again after resolving the asset. A pending upload is not permission
            // to post to a new account, a different event, or an inaccessible room.
            if (
                !room ||
                room.client !== MatrixClientPeg.get() ||
                !this.context.canReact ||
                this.context.room !== room ||
                this.props.mxEvent !== mxEvent ||
                !isReactionMxc(mxc)
            ) {
                throw new Error(_t("timeline|send_state_failed"));
            }
            const update = this.toggle(mxc, shortcode);
            if (!update) throw new Error(_t("timeline|send_state_failed"));
            await update.result;
        };

        return (
            <div className="mx_ReactionPicker">
                {available && (
                    <div className="mx_ReactionPicker_modes" role="group" aria-label={_t("common|reactions")}>
                        <button type="button" aria-pressed={!custom} onClick={() => this.setState({ custom: false })}>
                            {_t("common|emoji")}
                        </button>
                        <button type="button" aria-pressed={custom} onClick={() => this.setState({ custom: true })}>
                            FStik
                        </button>
                    </div>
                )}
                {custom && room ? (
                    <React.Suspense fallback={<div role="status">{_t("common|loading")}</div>}>
                        <FStikReactionPicker
                            key={mxEvent.getId()}
                            room={room}
                            onChoose={onCustomChoose}
                            onFinished={this.finish}
                        />
                    </React.Suspense>
                ) : (
                    <div className="mx_ReactionPicker_native">
                        <EmojiPickerWithRecents
                            onChoose={this.onChoose}
                            isEmojiDisabled={this.isEmojiDisabled}
                            onFinished={this.props.onFinished}
                            selectedEmojis={this.state.selectedEmojis}
                        />
                    </div>
                )}
            </div>
        );
    }
}

export default ReactionPicker;
