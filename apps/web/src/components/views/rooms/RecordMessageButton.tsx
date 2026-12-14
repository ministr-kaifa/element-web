/*
Copyright 2026 ministr-kaifa

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useId, useRef, useState } from "react";
import {
    ChevronUpIcon,
    LockSolidIcon,
    MicOnSolidIcon,
    VideoCallSolidIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../../languageHandler";
import { VideoCircleDialog } from "./VideoCircleDialog";

/** The gesture only decides when to start, send or discard. Each recorder owns its media and upload. */
export interface RecordingControl {
    startRecording(): Promise<boolean>;
    releaseRecording(): void;
    cancelRecording(): void;
}

interface Props {
    /** The voice tile also handles locked recording, drafts and upload retries. */
    voice: React.RefObject<RecordingControl | null>;
    /** Preserve pointer capture when the composer changes to its live voice UI. */
    showSendButton: boolean;
    haveRecording: boolean;
}

const HOLD_MS = 250;
const LOCK_DISTANCE = 72;
const MODE_KEY = "mx_record_message_mode";

function tapFeedback(duration: number): void {
    // Optional on the web. Keep all recording states usable without haptic support.
    try {
        navigator.vibrate?.(duration);
    } catch {
        // A browser or embedder may restrict vibration.
    }
}

function initialMode(): "voice" | "circle" {
    try {
        return localStorage.getItem(MODE_KEY) === "circle" ? "circle" : "voice";
    } catch {
        return "voice";
    }
}

/** Tap to choose voice/video, hold to record, slide up to keep recording hands-free. */
export function RecordMessageButton({ voice, showSendButton, haveRecording }: Props): JSX.Element {
    const [mode, setMode] = useState(initialMode);
    const [modeChanged, setModeChanged] = useState(false);
    const [pressing, setPressing] = useState(false);
    const [gesture, setGesture] = useState<"idle" | "held" | "locked">("idle");
    const circle = useRef<RecordingControl>(null);
    const button = useRef<HTMLButtonElement>(null);
    const descriptionId = useId();
    const active = useRef<{ cancel: () => void } | null>(null);
    const toggle = (): void => {
        const next = mode === "voice" ? "circle" : "voice";
        setModeChanged(true);
        setMode(next);
        try {
            localStorage.setItem(MODE_KEY, next);
        } catch {
            // Browsers can deny persistent storage. The current composer still works.
        }
    };

    useEffect(() => {
        // React's touchstart is passive. Prevent Android's long-press selection and context menu
        // on this control only; the pointer handlers already implement both tap and hold.
        const target = button.current!;
        const preventNativeHold = (event: TouchEvent): void => {
            if (event.cancelable) event.preventDefault();
        };
        target.addEventListener("touchstart", preventNativeHold, { passive: false });
        return () => {
            target.removeEventListener("touchstart", preventNativeHold);
            active.current?.cancel();
        };
    }, []);

    const begin = (pointer?: React.PointerEvent<HTMLButtonElement>): void => {
        const recorder = mode === "voice" ? voice.current : circle.current;
        if (!recorder || active.current || showSendButton) return;

        const listeners = new AbortController();
        const options = { capture: true, signal: listeners.signal };
        let started = false;
        let locked = !pointer;
        let released = !pointer;
        let ready = false;
        const finish = (): void => {
            window.clearTimeout(timer);
            listeners.abort();
            active.current = null;
            setPressing(false);
            setGesture("idle");
        };
        const cancel = (): void => {
            finish();
            if (started) recorder.cancelRecording();
        };
        active.current = { cancel };
        if (pointer) setPressing(true);

        const start = (): void => {
            started = true;
            setGesture(locked ? "locked" : "held");
            void recorder.startRecording().then((ok) => {
                if (listeners.signal.aborted) return;
                ready = ok;
                if (ready && !released && pointer?.pointerType === "touch") tapFeedback(locked ? 18 : 12);
                // Once locked, the existing controls take over as soon as the recorder opens.
                if (!ready || released) finish();
            });
        };

        const timer = pointer ? window.setTimeout(start, HOLD_MS) : undefined;
        window.addEventListener("pagehide", cancel, options);
        document.addEventListener(
            "visibilitychange",
            () => {
                if (document.hidden) cancel();
            },
            options,
        );
        window.addEventListener(
            "keydown",
            (event) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    cancel();
                }
            },
            options,
        );

        if (!pointer) {
            start();
            return;
        }

        const { pointerId, clientY, currentTarget } = pointer;
        try {
            currentTarget.setPointerCapture(pointerId);
        } catch {
            // Some webviews lack pointer capture. Window listeners still handle release outside the button.
        }
        const move = (event: PointerEvent): void => {
            if (event.pointerId !== pointerId || locked || released) return;
            if (clientY - event.clientY >= LOCK_DISTANCE) {
                locked = true;
                if (started) setGesture("locked");
                if (ready && pointer.pointerType === "touch") tapFeedback(18);
            }
        };
        const interrupt = (event: PointerEvent): void => {
            if (event.pointerId === pointerId && !released) cancel();
        };
        window.addEventListener("blur", cancel, { signal: listeners.signal });
        window.addEventListener("pointercancel", interrupt, options);
        // Mobile browsers may transfer capture as the camera UI opens. A touch still delivers
        // its matching pointerup or pointercancel to the window. Lost capture is neither one.
        if (pointer.pointerType !== "touch") window.addEventListener("lostpointercapture", interrupt, options);
        window.addEventListener("pointermove", move, options);
        window.addEventListener(
            "pointerup",
            (event) => {
                if (event.pointerId !== pointerId || released) return;
                move(event);
                released = true;
                if (!started) {
                    finish();
                    toggle();
                } else if (!locked) {
                    finish();
                    // Releasing before permission is granted must not start a later recording.
                    recorder.releaseRecording();
                } else if (ready) {
                    finish();
                }
            },
            options,
        );
    };

    return (
        <>
            <button
                ref={button}
                type="button"
                className="mx_MessageComposer_sendMessage mx_RecordMessageButton"
                hidden={showSendButton && gesture === "idle"}
                aria-label={mode === "voice" ? _t("composer|record_voice") : _t("video_circle|record")}
                aria-describedby={descriptionId}
                aria-keyshortcuts="Space Enter"
                data-mode={mode}
                data-mode-changed={modeChanged}
                data-pressing={pressing}
                data-gesture={haveRecording && gesture === "idle" ? "locked" : gesture}
                onPointerDown={(event) => {
                    if (event.button !== 0 || !event.isPrimary) return;
                    event.preventDefault();
                    begin(event);
                }}
                onContextMenu={(event) => event.preventDefault()}
                onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (!event.repeat) begin();
                }}
                onClick={(event) => {
                    // Pointer taps already toggled on release. Handle Space and assistive activation once.
                    if (event.detail === 0 && !active.current && !showSendButton) toggle();
                }}
            >
                <span className="mx_RecordMessageButton_icon" aria-hidden="true">
                    <span key={mode}>{mode === "voice" ? <MicOnSolidIcon /> : <VideoCallSolidIcon />}</span>
                </span>
                {gesture !== "idle" && mode === "voice" && (
                    <span className="mx_RecordMessageButton_lock" aria-hidden="true">
                        <LockSolidIcon />
                        {gesture === "held" && <ChevronUpIcon />}
                    </span>
                )}
            </button>
            <span id={descriptionId} hidden>
                {_t("composer|record_gestures")}
            </span>
            <VideoCircleDialog ref={circle} gesture={gesture} />
        </>
    );
}
