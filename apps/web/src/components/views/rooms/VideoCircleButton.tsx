/*
Copyright 2026 ministr-kaifa

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useRef, useState } from "react";
import {
    CloseIcon,
    SendSolidIcon,
    SwitchCameraSolidIcon,
    VideoCallSolidIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../../languageHandler";
import {
    circleTime,
    type CircleState,
    initialCircleState,
    VideoCircleRecorder,
} from "../../../video/VideoCircleRecorder";
import { useRoomUploadViewModel } from "../../../viewmodels/room/RoomUploadViewModel";
import AccessibleButton from "../elements/AccessibleButton";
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

/** Tap once to record. Only the explicit Send action can publish a video. */
export function VideoCircleButton(): JSX.Element {
    const upload = useRoomUploadViewModel();
    const [state, setState] = useState(initialCircleState);
    const dialog = useRef<HTMLDialogElement>(null);
    const live = useRef<HTMLVideoElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const session = useRef<VideoCircleRecorder | null>(null);
    const pinch = useRef<{ distance: number; value: number } | null>(null);

    const close = (): void => {
        session.current?.dispose();
        session.current = null;
        pinch.current = null;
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

    const open = (): void => {
        if (session.current || !live.current || !canvas.current || !dialog.current) return;
        if (!dialog.current.showModal) {
            Modal.createDialog(ErrorDialog, {
                title: _t("video_circle|record"),
                description: _t("video_circle|unsupported"),
            });
            return;
        }
        setState(initialCircleState);
        dialog.current.showModal();
        session.current = new VideoCircleRecorder(live.current, canvas.current, setState, (recording) => {
            close();
            void upload.sendVideoCircle(recording).catch(() => {
                Modal.createDialog(ErrorDialog, {
                    title: _t("upload_failed_title"),
                    description: _t("upload_failed_generic", { fileName: recording.file.name }),
                });
            });
        });
        void session.current.start();
    };

    const { phase, switching, elapsed, zoom, cameras, deviceId } = state;
    const recording = phase === "recording";
    const error = errorMessage(state.error);
    const distance = (touches: React.TouchList): number =>
        Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

    return (
        <>
            <AccessibleButton
                className="mx_MessageComposer_sendMessage mx_VideoCircle_button"
                title={_t("video_circle|record")}
                onClick={open}
            >
                <VideoCallSolidIcon />
            </AccessibleButton>
            <dialog
                ref={dialog}
                className="mx_VideoCircle_dialog"
                aria-label={_t("video_circle|record")}
                onCancel={(event) => {
                    event.preventDefault();
                    close();
                }}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    if (event.target === event.currentTarget) close();
                }}
            >
                <button
                    type="button"
                    className="mx_VideoCircle_cancel"
                    aria-label={_t("action|cancel")}
                    onClick={close}
                >
                    <CloseIcon />
                </button>
                <div className="mx_VideoCircle_capture">
                    <div
                        className="mx_VideoCircle_preview"
                        onTouchStart={({ touches }) => {
                            if (touches.length === 2 && zoom)
                                pinch.current = { distance: distance(touches), value: zoom.value };
                        }}
                        onTouchMove={({ touches }) => {
                            if (touches.length === 2 && pinch.current) {
                                session.current?.setZoom(
                                    (pinch.current.value * distance(touches)) / Math.max(1, pinch.current.distance),
                                );
                            }
                        }}
                        onTouchEnd={() => {
                            pinch.current = null;
                        }}
                        onTouchCancel={() => {
                            pinch.current = null;
                        }}
                    >
                        <video aria-hidden="true" ref={live} playsInline muted autoPlay />
                        <canvas ref={canvas} />
                    </div>
                    <div className="mx_VideoCircle_time" data-recording={recording}>
                        {phase === "opening" ? _t("common|loading") : circleTime(elapsed / 1000) + " / 1:00"}
                    </div>
                    {error && <div role="alert">{error}</div>}
                    {zoom && recording && (
                        <label className="mx_VideoCircle_zoom">
                            <input
                                type="range"
                                min={zoom.min}
                                max={zoom.max}
                                step={zoom.step}
                                value={zoom.value}
                                aria-label={_t("video_circle|zoom")}
                                onChange={(event) => session.current?.setZoom(event.target.valueAsNumber)}
                            />
                            <output>{Number(zoom.value.toFixed(2))}×</output>
                        </label>
                    )}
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
                            <button
                                type="button"
                                className="mx_VideoCircle_send"
                                disabled={!recording && phase !== "ready"}
                                onClick={() => session.current?.send()}
                            >
                                {_t("video_circle|send")}
                                <SendSolidIcon />
                            </button>
                        </div>
                    )}
                </div>
            </dialog>
        </>
    );
}
