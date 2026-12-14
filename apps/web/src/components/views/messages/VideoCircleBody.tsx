/*
Copyright 2026 ministr-kaifa

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useRef, useState } from "react";
import { PlaySolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import { InlineSpinner } from "@vector-im/compound-web";

import { _t } from "../../../languageHandler";
import { type MediaEventHelper } from "../../../utils/MediaEventHelper";
import { circleTime } from "../../../video/VideoCircleRecorder";

let active: HTMLVideoElement | null = null;

/** A deliberately tap-to-play video, including when normal video autoplay is enabled. */
export function VideoCircleBody({ helper, duration }: { helper: MediaEventHelper; duration?: number }): JSX.Element {
    const ref = useRef<HTMLVideoElement>(null);
    const [poster, setPoster] = useState<string>();
    const [playing, setPlaying] = useState(false);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<string>();
    const [time, setTime] = useState(0);
    const [length, setLength] = useState(
        typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration / 1000 : 0,
    );

    useEffect(() => {
        const video = ref.current!;
        let disposed = false;
        // The helper owns the object URLs. It applies the normal Matrix media authentication,
        // local upload cache and attachment decryption policies to both poster and video.
        void helper.thumbnailUrl.value
            .then((url) => {
                if (!disposed && url) setPoster(url);
            })
            .catch(() => {}); // A missing thumbnail must not prevent playback.
        const pause = (): void => {
            if (active === video) active = null;
            video.pause();
        };
        const interrupt = (): void => {
            if (document.hidden) pause();
        };
        document.addEventListener("visibilitychange", interrupt);
        return () => {
            disposed = true;
            document.removeEventListener("visibilitychange", interrupt);
            pause();
            video.removeAttribute("src");
            video.load();
        };
    }, [helper]);

    const toggle = async (): Promise<void> => {
        const video = ref.current;
        if (!video || busy) return;
        if (!video.paused) {
            video.pause();
            return;
        }
        if (active && active !== video) active.pause();
        active = video;
        setNotice(undefined);
        setBusy(true);
        try {
            if (!video.src || video.error) {
                const url = await helper.sourceUrl.value;
                if (active !== video || ref.current !== video) return;
                if (!url) throw new Error("Missing video source");
                video.src = url;
            }
            await video.play();
            if (active !== video) video.pause();
        } catch (e) {
            // Safari can require a second tap after an asynchronous decryption.
            if (active === video) {
                setNotice(
                    e instanceof DOMException && e.name === "NotAllowedError"
                        ? _t("video_circle|tap_again")
                        : _t("video_circle|play_failed"),
                );
            }
        } finally {
            if (ref.current === video) setBusy(false);
        }
    };

    const fraction = length > 0 ? Math.min(time / length, 1) : 0;
    return (
        <span className="mx_MVideoBody">
            <button
                type="button"
                className="mx_MVideoBody_container mx_VideoCircle_body"
                aria-label={playing ? _t("video_circle|pause") : _t("video_circle|play")}
                aria-busy={busy}
                onClick={(event) => {
                    event.stopPropagation();
                    void toggle();
                }}
                data-video-body-mask-target=""
            >
                <video
                    ref={ref}
                    playsInline
                    preload="none"
                    poster={poster}
                    crossOrigin="anonymous"
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onLoadedMetadata={({ currentTarget }) => {
                        if (Number.isFinite(currentTarget.duration) && currentTarget.duration > 0)
                            setLength(currentTarget.duration);
                    }}
                    onTimeUpdate={({ currentTarget }) => setTime(currentTarget.currentTime)}
                    onEnded={({ currentTarget }) => {
                        currentTarget.currentTime = 0;
                        setPlaying(false);
                        setTime(0);
                    }}
                />
                {!playing && (
                    <span className="mx_VideoCircle_play">
                        {busy ? (
                            <InlineSpinner aria-label={_t("common|loading")} role="progressbar" />
                        ) : (
                            <PlaySolidIcon />
                        )}
                    </span>
                )}
                <span className="mx_VideoCircle_duration">
                    {notice ?? circleTime(Math.ceil(Math.max(0, length - time)))}
                </span>
                <svg className="mx_VideoCircle_progress" viewBox="0 0 100 100" aria-hidden="true">
                    <circle cx="50" cy="50" r="49" pathLength="1" strokeDasharray={fraction + " 1"} />
                </svg>
            </button>
        </span>
    );
}
