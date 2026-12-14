/*
Copyright 2026 ministr-kaifa

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    CloseIcon,
    SendSolidIcon,
    SwitchCameraSolidIcon,
    ChevronUpIcon,
    LockSolidIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../../languageHandler";
import {
    circleTime,
    type CircleState,
    initialCircleState,
    VideoCircleRecorder,
} from "../../../video/VideoCircleRecorder";
import { useRoomUploadViewModel } from "../../../viewmodels/room/RoomUploadViewModel";
import type { RecordingControl } from "./RecordMessageButton";
import Modal from "../../../Modal";
import ErrorDialog from "../dialogs/ErrorDialog";

function errorMessage(error: CircleState["error"]): string | undefined {
    switch (error) {
        case "unsupported":
            return _t("video_circle|unsupported");
        case "permission":
            return _t("video_circle|permission");
        case "unavailable":
            return _t("video_circle|unavailable");
        case "failed":
            return _t("video_circle|failed");
        case "switch_failed":
            return _t("video_circle|switch_failed");
        case "zoom_failed":
            return _t("video_circle|zoom_failed");
    }
}

/** The dialog keeps its camera and canvas mounted while the composer owns the initiating pointer. */
export function VideoCircleDialog({
    ref,
    gesture,
}: {
    ref: React.Ref<RecordingControl>;
    gesture: "idle" | "held" | "locked";
}): JSX.Element {
    const upload = useRoomUploadViewModel();
    const [state, setState] = useState(initialCircleState);
    const dialog = useRef<HTMLDialogElement>(null);
    const pendingModal = useRef(false);
    const live = useRef<HTMLVideoElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const session = useRef<VideoCircleRecorder | null>(null);
    const pinch = useRef<number | null>(null);
    const phaseRef = useRef<CircleState["phase"]>("opening");

    const close = (): void => {
        session.current?.dispose();
        session.current = null;
        pinch.current = null;
        pendingModal.current = false;
        dialog.current?.close();
    };

    useEffect(() => {
        const interrupt = (): void => {
            if (document.hidden) session.current?.interrupt();
        };
        document.addEventListener("visibilitychange", interrupt);
        window.addEventListener("pagehide", close);
        return () => {
            document.removeEventListener("visibilitychange", interrupt);
            window.removeEventListener("pagehide", close);
            close();
        };
    }, []);

    // showModal makes the initiating button inert and moves focus. Android can invalidate
    // a live press in response. Keep the same full-screen preview non-modal until release.
    useLayoutEffect(() => {
        const node = dialog.current;
        if (gesture === "idle" && pendingModal.current && node?.open && state.phase !== "stopping") {
            pendingModal.current = false;
            node.open = false;
            node.showModal();
        }
    }, [gesture, state.phase]);

    const isRecording = (): boolean => phaseRef.current === "recording";
    const open = async (): Promise<boolean> => {
        if (session.current || !live.current || !canvas.current || !dialog.current) return false;
        if (!dialog.current.showModal) {
            Modal.createDialog(ErrorDialog, {
                title: _t("video_circle|record"),
                description: _t("video_circle|unsupported"),
            });
            return false;
        }
        phaseRef.current = "opening";
        setState(initialCircleState);
        pendingModal.current = true;
        dialog.current.open = true;
        session.current = new VideoCircleRecorder(
            live.current,
            canvas.current,
            (next) => {
                phaseRef.current = next.phase;
                setState(next);
            },
            (recording) => {
                close();
                void upload.sendVideoCircle(recording).catch(() => {
                    Modal.createDialog(ErrorDialog, {
                        title: _t("upload_failed_title"),
                        description: _t("upload_failed_generic", { fileName: recording.file.name }),
                    });
                });
            },
        );
        await session.current.start();
        return isRecording();
    };

    useImperativeHandle(ref, () => ({
        startRecording: open,
        cancelRecording: close,
        releaseRecording: () => {
            if (phaseRef.current === "opening") close();
            // Interrupted recordings stay as drafts; only a deliberate tap can publish them.
            else if (phaseRef.current === "recording") session.current?.send();
        },
    }));

    const { phase, switching, elapsed, cameras, deviceId } = state;
    const recording = phase === "recording";
    const error = errorMessage(state.error);
    const distance = (touches: React.TouchList): number =>
        Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

    const endPinch = (): void => {
        if (pinch.current === null) return;
        pinch.current = null;
        session.current?.endPinch();
    };

    return createPortal(
        <dialog
            ref={dialog}
            className="mx_VideoCircle_dialog"
            aria-label={_t("video_circle|record")}
            onCancel={(event) => {
                event.preventDefault();
                close();
            }}
            onKeyDown={(event) => event.stopPropagation()}
            // Touch browsers can deliver the initiating press's click to the backdrop after release.
            // Only explicit cancel or Escape should discard a recording while it is being encoded.
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
        >
            <button type="button" className="mx_VideoCircle_cancel" aria-label={_t("action|cancel")} onClick={close}>
                <CloseIcon />
            </button>
            <div className="mx_VideoCircle_capture">
                <div
                    className="mx_VideoCircle_preview"
                    onTouchStart={({ touches }) => {
                        if (touches.length === 2) {
                            pinch.current = Math.max(1, distance(touches));
                            session.current?.beginPinch();
                        }
                    }}
                    onTouchMove={({ touches }) => {
                        if (touches.length === 2 && pinch.current) {
                            session.current?.pinch(distance(touches) / pinch.current);
                        }
                    }}
                    onTouchEnd={endPinch}
                    onTouchCancel={endPinch}
                >
                    <video aria-hidden="true" ref={live} playsInline muted autoPlay />
                    <canvas ref={canvas} />
                </div>
                <div className="mx_VideoCircle_time" data-recording={recording}>
                    {phase === "opening" ? _t("common|loading") : circleTime(elapsed / 1000)}
                </div>
                {error && <div role="alert">{error}</div>}
                {recording && cameras && cameras.length > 2 && (
                    <select
                        aria-label={_t("video_circle|choose_camera")}
                        value={deviceId}
                        disabled={switching}
                        onChange={(event) => void session.current?.flip(event.target.value)}
                    >
                        {cameras.map((camera, i) => (
                            <option key={camera.deviceId} value={camera.deviceId}>
                                {camera.label || String(i + 1)}
                            </option>
                        ))}
                    </select>
                )}
                {phase !== "error" && (
                    <div className="mx_VideoCircle_actions">
                        {phase !== "ready" && (
                            <button
                                type="button"
                                onClick={() => void session.current?.flip()}
                                disabled={!recording || switching}
                            >
                                <SwitchCameraSolidIcon />
                                {_t("video_circle|flip")}
                            </button>
                        )}
                        {gesture === "held" && recording ? (
                            <span className="mx_RecordMessageButton_lock" aria-hidden="true">
                                <LockSolidIcon />
                                <ChevronUpIcon />
                            </span>
                        ) : (
                            <button
                                type="button"
                                className="mx_VideoCircle_send"
                                disabled={!recording && phase !== "ready"}
                                onClick={() => session.current?.send()}
                            >
                                {_t("video_circle|send")}
                                <SendSolidIcon />
                            </button>
                        )}
                    </div>
                )}
            </div>
        </dialog>,
        document.body,
    );
}
