/*
Copyright 2024 New Vector Ltd.
Copyright 2021, 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type ReactNode } from "react";
import { MediaBody } from "@element-hq/web-shared-components";
import { type Room, type IEventRelation, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { DeleteIcon, StopSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../../languageHandler";
import { RecordingState } from "../../../audio/VoiceRecording";
import { MatrixClientPeg } from "../../../MatrixClientPeg";
import LiveRecordingWaveform from "../audio_messages/LiveRecordingWaveform";
import LiveRecordingClock from "../audio_messages/LiveRecordingClock";
import { VoiceRecordingStore } from "../../../stores/VoiceRecordingStore";
import { UPDATE_EVENT } from "../../../stores/AsyncStore";
import RecordingPlayback, { PlaybackLayout } from "../audio_messages/RecordingPlayback";
import Modal from "../../../Modal";
import ErrorDialog from "../dialogs/ErrorDialog";
import MediaDeviceHandler, { MediaDeviceKindEnum } from "../../../MediaDeviceHandler";
import { NotificationBadge } from "./NotificationBadge/NotificationBadge";
import { StaticNotificationState } from "../../../stores/notifications/StaticNotificationState";
import { NotificationLevel } from "../../../stores/notifications/NotificationLevel";
import InlineSpinner from "../elements/InlineSpinner";
import { PlaybackManager } from "../../../audio/PlaybackManager";
import { doMaybeLocalRoomAction } from "../../../utils/local-room";
import defaultDispatcher from "../../../dispatcher/dispatcher";
import { attachMentions, attachRelation } from "../../../utils/messages";
import { addReplyToMessageContent } from "../../../utils/Reply";
import RoomContext from "../../../contexts/RoomContext";
import { type IUpload, type VoiceMessageRecording } from "../../../audio/VoiceMessageRecording";
import { createVoiceMessageContent } from "../../../utils/createVoiceMessageContent";
import AccessibleButton from "../elements/AccessibleButton";
import type { RecordingControl } from "./RecordMessageButton";

interface IProps {
    room: Room;
    relation?: IEventRelation;
    replyToEvent?: MatrixEvent;
}

interface IState {
    recorder?: VoiceMessageRecording;
    recordingPhase?: RecordingState;
    didUploadFail?: boolean;
}

/**
 * Container tile for rendering the voice message recorder in the composer.
 */
export default class VoiceRecordComposerTile extends React.PureComponent<IProps, IState> implements RecordingControl {
    public static contextType = RoomContext;
    declare public context: React.ContextType<typeof RoomContext>;
    private readonly voiceRecordingId: string;
    private opening?: { recorder?: VoiceMessageRecording };
    private bound?: VoiceMessageRecording;
    private sending = false;
    private mounted = false;

    public constructor(props: IProps) {
        super(props);

        this.state = {};

        this.voiceRecordingId = VoiceRecordingStore.getVoiceRecordingId(this.props.room, this.props.relation);
    }

    public componentDidMount(): void {
        this.mounted = true;
        document.addEventListener("visibilitychange", this.onVisibilityChange);
        window.addEventListener("pagehide", this.stopForBackground);
        window.addEventListener("keydown", this.onKeyDown);
        const recorder = VoiceRecordingStore.instance.getActiveRecording(this.voiceRecordingId);
        if (recorder) {
            if (recorder.isRecording || !recorder.hasRecording) {
                logger.warn("Cached recording hasn't ended yet and might cause issues");
            }
            this.bindNewRecorder(recorder);
            this.setState({ recorder, recordingPhase: RecordingState.Ended });
        }
    }

    public componentWillUnmount(): void {
        this.mounted = false;
        document.removeEventListener("visibilitychange", this.onVisibilityChange);
        window.removeEventListener("pagehide", this.stopForBackground);
        window.removeEventListener("keydown", this.onKeyDown);
        this.stopForBackground();
        this.bindNewRecorder(null);
    }

    private onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === "Escape" && !event.defaultPrevented && this.bound?.isRecording) {
            event.preventDefault();
            this.cancelRecording();
        }
    };

    private onVisibilityChange = (): void => {
        if (document.hidden) this.stopForBackground();
    };

    private stopForBackground = (): void => {
        if (this.opening) this.cancelRecording();
        // Keep already locked recordings as drafts, but never send when the page loses visibility.
        else if (this.bound?.isRecording)
            void this.bound.stop().catch((error) => logger.error("Error stopping voice recording", error));
    };

    /** A release can only send a live recording, never a draft or a pending permission request. */
    public releaseRecording(): void {
        if (this.opening) this.cancelRecording();
        else if (this.bound?.isRecording) void this.send();
    }

    public cancelRecording(): void {
        if (this.sending) return;
        const recorder = this.opening?.recorder ?? this.bound;
        this.opening = undefined;
        if (recorder) void this.disposeRecording(recorder);
    }

    // The release gesture and an explicit press on Send must not race into two uploads.
    public async send(): Promise<void> {
        if (this.sending || !this.bound) return;
        this.sending = true;
        try {
            await this.sendRecording(this.bound);
        } finally {
            this.sending = false;
        }
    }

    private async sendRecording(recorder: VoiceMessageRecording): Promise<void> {
        const { room, replyToEvent, relation } = this.props;
        const client = room.client ?? MatrixClientPeg.safeGet();

        let upload: IUpload;
        try {
            await recorder.stop();
            // The draft key includes the thread ID. Encryption policy must use the actual room.
            upload = await recorder.upload(room.roomId);
        } catch (e) {
            logger.error("Error uploading voice message:", e);

            // Flag error and move on. The recording phase will be reset by the upload function.
            if (this.mounted) this.setState({ didUploadFail: true });

            return; // don't dispose the recording: the user has a chance to re-upload
        }

        try {
            const content = createVoiceMessageContent(
                upload.mxc,
                recorder.contentType,
                Math.round(recorder.durationSeconds * 1000),
                recorder.contentLength,
                upload.encrypted,
                recorder.getPlayback().thumbnailWaveform.map((v) => Math.round(v * 1024)),
            );

            // Attach mentions, which really only applies if there's a replyToEvent.
            attachMentions(client.getSafeUserId(), content, null, replyToEvent);
            attachRelation(content, relation);
            if (replyToEvent) {
                addReplyToMessageContent(content, replyToEvent);
                // Clear reply_to_event as we put the message into the queue
                // if the send fails, retry will handle resending.
                defaultDispatcher.dispatch({
                    action: "reply_to_event",
                    event: null,
                    context: this.context.timelineRenderingType,
                });
            }

            // we don't care if it fails, it'll get queued.
            void doMaybeLocalRoomAction(
                room.roomId,
                (actualRoomId: string) => client.sendMessage(actualRoomId, content),
                client,
            );
        } catch (e) {
            logger.error("Error sending voice message:", e);

            // Voice message should be in the timeline at this point, so let other things take care
            // of error handling. We also shouldn't need the recording anymore, so fall through to
            // disposal.
        }
        await this.disposeRecording(recorder);
    }

    private async disposeRecording(recorder: VoiceMessageRecording): Promise<void> {
        if (this.bound === recorder) this.bindNewRecorder(null);
        const store = VoiceRecordingStore.instance;
        if (store.getActiveRecording(this.voiceRecordingId) === recorder) {
            await store.disposeRecording(this.voiceRecordingId);
        } else {
            // A late permission result cannot discard a newer draft for the same room.
            recorder.destroy();
        }
        if (this.mounted && !this.bound) {
            this.setState({ recorder: undefined, recordingPhase: undefined, didUploadFail: false });
        }
    }

    public onRecordStartEndClick = async (): Promise<void> => {
        if (this.bound) {
            await this.bound.stop();
        } else {
            await this.startRecording();
        }
    };

    public async startRecording(): Promise<boolean> {
        if (!this.mounted || this.bound || this.opening || this.sending) return false;
        const opening: { recorder?: VoiceMessageRecording } = {};
        this.opening = opening;

        // The "microphone access error" dialogs are used a lot, so let's functionify them
        const accessError = (): void => {
            Modal.createDialog(ErrorDialog, {
                title: _t("voip|unable_to_access_audio_input_title"),
                description: <p>{_t("voip|unable_to_access_audio_input_description")}</p>,
            });
        };

        try {
            const devices = await MediaDeviceHandler.getDevices();
            if (this.opening !== opening) return false;
            if (!devices?.[MediaDeviceKindEnum.AudioInput]?.length) {
                Modal.createDialog(ErrorDialog, {
                    title: _t("voip|no_audio_input_title"),
                    description: <p>{_t("voip|no_audio_input_description")}</p>,
                });
                return false;
            }

            PlaybackManager.instance.pauseAllExcept();
            const recorder = VoiceRecordingStore.instance.startRecording(this.voiceRecordingId);
            opening.recorder = recorder;
            await recorder.start();
            if (this.opening !== opening) return false;

            this.bindNewRecorder(recorder);
            this.setState({ recorder, recordingPhase: RecordingState.Started });
            return true;
        } catch (e) {
            if (this.opening !== opening) return false;
            logger.error("Error starting recording: ", e);
            accessError();
            if (opening.recorder) await this.disposeRecording(opening.recorder);
            return false;
        } finally {
            if (this.opening === opening) this.opening = undefined;
        }
    }

    private bindNewRecorder(recorder: VoiceMessageRecording | null): void {
        this.bound?.off(UPDATE_EVENT, this.onRecordingUpdate);
        this.bound = recorder ?? undefined;
        if (recorder) {
            recorder.on(UPDATE_EVENT, this.onRecordingUpdate);
        }
    }

    private onRecordingUpdate = (ev: RecordingState): void => {
        if (ev === RecordingState.EndingSoon) return; // ignore this state: it has no UI purpose here
        this.setState({ recordingPhase: ev });
    };

    private renderWaveformArea(): ReactNode {
        if (!this.state.recorder) return null; // no recorder means we're not recording: no waveform

        if (this.state.recordingPhase !== RecordingState.Started) {
            return <RecordingPlayback playback={this.state.recorder.getPlayback()} layout={PlaybackLayout.Composer} />;
        }

        // only other UI is the recording-in-progress UI
        return (
            <MediaBody className="mx_VoiceMessagePrimaryContainer mx_VoiceRecordComposerTile_recording">
                <LiveRecordingClock recorder={this.state.recorder} />
                <LiveRecordingWaveform recorder={this.state.recorder} />
            </MediaBody>
        );
    }

    public render(): ReactNode {
        if (!this.state.recordingPhase) return null;

        let stopBtn;
        let deleteButton;
        if (this.state.recordingPhase === RecordingState.Started) {
            let tooltip = _t("composer|send_voice_message");
            if (!!this.state.recorder) {
                tooltip = _t("composer|stop_voice_message");
            }

            stopBtn = (
                <AccessibleButton
                    className="mx_VoiceRecordComposerTile_stop"
                    onClick={this.onRecordStartEndClick}
                    title={tooltip}
                >
                    <StopSolidIcon />
                </AccessibleButton>
            );
            if (this.state.recorder && !this.state.recorder?.isRecording) {
                stopBtn = null;
            }
        }

        if (this.state.recorder && this.state.recordingPhase !== RecordingState.Uploading) {
            deleteButton = (
                <AccessibleButton
                    className="mx_VoiceRecordComposerTile_delete"
                    title={_t("action|delete")}
                    onClick={() => this.cancelRecording()}
                >
                    <DeleteIcon />
                </AccessibleButton>
            );
        }

        let uploadIndicator;
        if (this.state.recordingPhase === RecordingState.Uploading) {
            uploadIndicator = (
                <span className="mx_VoiceRecordComposerTile_uploadingState">
                    <InlineSpinner size={16} />
                </span>
            );
        } else if (this.state.didUploadFail && this.state.recordingPhase === RecordingState.Ended) {
            uploadIndicator = (
                <span className="mx_VoiceRecordComposerTile_failedState">
                    <span className="mx_VoiceRecordComposerTile_uploadState_badge">
                        {/* Need to stick the badge in a span to ensure it doesn't create a block component */}
                        <NotificationBadge
                            notification={StaticNotificationState.forSymbol("!", NotificationLevel.Highlight)}
                        />
                    </span>
                    <span className="text-warning">{_t("timeline|send_state_failed")}</span>
                </span>
            );
        }

        return (
            <>
                {uploadIndicator}
                {deleteButton}
                {stopBtn}
                {this.renderWaveformArea()}
            </>
        );
    }
}
