/*
Copyright 2026 ministr-kaifa

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { cameraChoices } from "./cameraOrder";

/**
 * A circle is still an m.video attachment, so unmodified clients can play it.
 * Only recordings created by this composer receive the additional marker.
 */
export const VIDEO_CIRCLE = "link.bazagon.video_circle";
export const CIRCLE_SIZE = 720;
export const POSTER_SIZE = 256;
// Crossing a lens boundary requires a deliberate extra pinch beyond the end of the current range.
const LENS_THRESHOLD = 1.18;

/** Metadata captured alongside the video, without decoding it again on a phone. */
export interface VideoCircle {
    file: File;
    duration: number;
    poster?: Blob;
}

interface Zoom {
    min: number;
    max: number;
    step: number;
    value: number;
}

/** State rendered in the recorder overlay; media stays in the recorder. */
export interface CircleState {
    phase: "opening" | "recording" | "stopping" | "ready" | "error";
    elapsed: number;
    switching: boolean;
    zoom?: Zoom;
    cameras?: MediaDeviceInfo[];
    deviceId?: string;
    error?: "unsupported" | "permission" | "unavailable" | "failed" | "switch_failed" | "zoom_failed";
}

export const initialCircleState: CircleState = { phase: "opening", elapsed: 0, switching: false };

type Direction = "user" | "environment";
type InitialZoom = "min" | "max" | number;

/** Formats the timer in the recorder and the remaining time on messages. */
export function circleTime(seconds: number): string {
    return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

function makeRecorder(stream: MediaStream, frameRate: number): MediaRecorder {
    // Prefer AVC/AAC when available, so Android recordings are playable in Safari too.
    const types = ["video/mp4;codecs=avc1.42001f,mp4a.40.2", "video/mp4", "video/webm;codecs=vp8,opus", "video/webm"];
    for (const mimeType of types) {
        if (!MediaRecorder.isTypeSupported?.(mimeType)) continue;
        try {
            return new MediaRecorder(stream, {
                mimeType,
                audioBitsPerSecond: 128000,
                videoBitsPerSecond: frameRate > 45 ? 4500000 : 3000000,
            });
        } catch {
            // Some mobile encoders advertise a codec they cannot initialise with these bitrate settings.
        }
    }
    return new MediaRecorder(stream);
}

function cameraOptions(direction: Direction, deviceId?: string, exact = false): MediaTrackConstraints {
    const options = {
        ...(deviceId
            ? { deviceId: { exact: deviceId } }
            : { facingMode: exact ? { exact: direction } : { ideal: direction } }),
        zoom: true,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 60, max: 60 },
    };
    return options;
}

/**
 * One recording owns its camera, microphone, output and frame loop. Camera changes
 * replace only the preview track: MediaRecorder always sees the same stream.
 */
export class VideoCircleRecorder {
    private state = initialCircleState;
    private disposed = false;
    private mic?: MediaStreamTrack;
    private camera?: MediaStreamTrack;
    private facing: Direction = "user";
    private output?: MediaStream;
    private recorder?: MediaRecorder;
    private ctx?: CanvasRenderingContext2D;
    private stopFrames?: () => void;
    private startTime = 0;
    private timer?: number;
    private zoomRetry?: number;
    private wakeLock?: WakeLockSentinel;
    private lensOrder: string[] = [];
    private pinchAnchor?: number;
    private pendingZoom?: number;
    private zoomFrame?: number;
    private zoomBusy?: MediaStreamTrack;
    private parts: Blob[] = [];
    private poster?: Promise<Blob | undefined>;
    private draft?: VideoCircle;
    private sendWhenReady = false;

    public constructor(
        private readonly live: HTMLVideoElement,
        private readonly canvas: HTMLCanvasElement,
        private readonly notify: (state: CircleState) => void,
        private readonly onSend: (recording: VideoCircle) => void,
    ) {}

    private update(patch: Partial<CircleState>): void {
        if (this.disposed) return;
        this.state = { ...this.state, ...patch };
        this.notify(this.state);
    }

    private get capturing(): boolean {
        return !this.disposed && (this.state.phase === "opening" || this.state.phase === "recording");
    }

    /** Called directly from the user's recording gesture, never when the composer merely mounts. */
    public async start(): Promise<void> {
        if (this.disposed || this.state.phase !== "opening") return;
        if (
            !window.isSecureContext ||
            !navigator.mediaDevices?.getUserMedia ||
            !window.MediaRecorder ||
            !this.canvas.captureStream
        ) {
            this.fail("unsupported");
            return;
        }
        try {
            this.canvas.width = this.canvas.height = CIRCLE_SIZE;
            this.ctx = this.canvas.getContext("2d", { alpha: false, desynchronized: true }) ?? undefined;
            if (!this.ctx) throw new Error("Missing canvas context");

            const source = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: true,
                    sampleRate: { ideal: 48000 },
                    channelCount: { ideal: 1 },
                },
                video: cameraOptions(this.facing),
            });
            if (!this.capturing) {
                source.getTracks().forEach((track) => track.stop());
                return;
            }
            this.mic = source.getAudioTracks()[0];
            const camera = source.getVideoTracks()[0];
            if (!this.mic || !camera) {
                source.getTracks().forEach((track) => track.stop());
                this.fail("unavailable");
                return;
            }
            this.mic.onended = this.interrupt;
            await this.attach(camera, this.facing);
            if (!this.capturing) return;

            this.output = this.canvas.captureStream();
            this.output.addTrack(this.mic);
            const recorder = makeRecorder(this.output, camera.getSettings().frameRate ?? 30);
            this.recorder = recorder;
            recorder.ondataavailable = ({ data }): void => {
                if (!this.disposed && data.size) this.parts.push(data);
            };
            recorder.onerror = (): void => this.fail("failed");
            recorder.onstop = (): void => void this.finalize(recorder);
            recorder.start(500);
            this.startTime = performance.now();
            this.update({ phase: "recording" });
            this.paint();
            this.timer = window.setInterval(() => {
                const elapsed = this.elapsedMs();
                if (Math.floor(elapsed / 1000) !== Math.floor(this.state.elapsed / 1000)) this.update({ elapsed });
            }, 200);
            void navigator.wakeLock
                ?.request("screen")
                .then((lock) => {
                    if (this.capturing) this.wakeLock = lock;
                    else void lock.release().catch(() => {});
                })
                .catch(() => {});
        } catch (error) {
            if (!this.capturing) return;
            const name = error instanceof DOMException ? error.name : "";
            if (name === "NotAllowedError" || name === "SecurityError") this.fail("permission");
            else if (name === "NotFoundError" || name === "NotReadableError") this.fail("unavailable");
            else this.fail("failed");
        }
    }

    private async attach(track: MediaStreamTrack, direction: Direction, initialZoom?: InitialZoom): Promise<void> {
        if (!this.capturing) {
            track.stop();
            return;
        }
        this.camera = track;
        track.onended = this.interrupt;
        this.live.muted = true;
        this.live.srcObject = new MediaStream([track]);
        await this.live.play();
        if (!this.capturing || track !== this.camera) return;
        const { facingMode, deviceId } = track.getSettings();
        this.facing = facingMode === "environment" || facingMode === "user" ? facingMode : direction;
        this.update({ deviceId });
        void navigator.mediaDevices
            .enumerateDevices?.()
            .then((devices) => {
                if (track !== this.camera) return;
                this.lensOrder = cameraChoices(devices)
                    .filter((camera) => camera.enabled)
                    .map((camera) => camera.deviceId);
                this.update({ cameras: devices.filter((d) => d.kind === "videoinput" && d.deviceId) });
            })
            .catch(() => {});
        this.checkZoom(track, initialZoom);
        this.draw(track);
    }

    private paint(): void {
        const { videoWidth: w, videoHeight: h } = this.live;
        const ctx = this.ctx;
        if (!ctx || !w || !h || this.live.readyState < 2) return;
        const side = Math.min(w, h);
        ctx.save();
        // Keep the corners outside the visible preview private, even when opened as a regular video.
        ctx.beginPath();
        ctx.arc(CIRCLE_SIZE / 2, CIRCLE_SIZE / 2, CIRCLE_SIZE / 2, 0, 2 * Math.PI);
        ctx.clip();
        if (this.facing === "user") {
            ctx.translate(CIRCLE_SIZE, 0);
            ctx.scale(-1, 1);
        }
        ctx.drawImage(this.live, (w - side) / 2, (h - side) / 2, side, side, 0, 0, CIRCLE_SIZE, CIRCLE_SIZE);
        ctx.restore();
        if (!this.poster) {
            const thumbnail = document.createElement("canvas");
            thumbnail.width = thumbnail.height = POSTER_SIZE;
            thumbnail.getContext("2d")?.drawImage(this.canvas, 0, 0, POSTER_SIZE, POSTER_SIZE);
            this.poster = new Promise((resolve) =>
                thumbnail.toBlob((blob) => resolve(blob ?? undefined), "image/jpeg", 0.8),
            );
        }
    }

    private draw(track: MediaStreamTrack): void {
        let last = -1;
        const frame = (): void => {
            if (!this.capturing || this.camera !== track) return;
            if (this.live.currentTime !== last) {
                this.paint();
                last = this.live.currentTime;
            }
            if (this.live.requestVideoFrameCallback) {
                const handle = this.live.requestVideoFrameCallback(frame);
                this.stopFrames = () => this.live.cancelVideoFrameCallback(handle);
            } else {
                const handle = requestAnimationFrame(frame);
                this.stopFrames = () => cancelAnimationFrame(handle);
            }
        };
        frame();
    }

    private checkZoom(track: MediaStreamTrack, initialZoom?: InitialZoom, retries = 4): void {
        if (track !== this.camera) return;
        // A few Android camera drivers expose zoom only after streaming has begun.
        let range: Partial<Zoom> | undefined;
        try {
            range = (track.getCapabilities?.() as (MediaTrackCapabilities & { zoom?: Partial<Zoom> }) | undefined)
                ?.zoom;
        } catch {
            // Missing PTZ permission or a driver without readable capabilities should not break recording.
        }
        const { min, max, step } = range ?? {};
        if (min === undefined || max === undefined || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
            if (retries) this.zoomRetry = window.setTimeout(() => this.checkZoom(track, initialZoom, retries - 1), 300);
            return;
        }
        const { zoom } = track.getSettings() as MediaTrackSettings & { zoom?: number };
        const value = Math.max(min, Math.min(zoom ?? 1, max));
        this.update({ zoom: { min, max, step: step && step > 0 ? step : 0.01, value } });
        if (initialZoom !== undefined) {
            const target = initialZoom === "min" ? min : initialZoom === "max" ? max : initialZoom;
            if (target !== value) this.setZoom(target);
        }
    }

    /** Capture the original magnification, even on a fixed lens that only supports switching cameras. */
    public beginPinch(): void {
        if (this.state.phase !== "recording" || this.state.switching || !this.camera) return;
        this.pinchAnchor = this.pendingZoom ?? this.state.zoom?.value ?? 1;
    }

    /** Scale is the finger separation relative to touch start. Switch at most one camera per pinch. */
    public pinch(scale: number): void {
        if (this.pinchAnchor === undefined || !Number.isFinite(scale) || scale <= 0 || !this.camera) return;
        const { zoom, deviceId } = this.state;
        const { min, max } = zoom ?? { min: 1, max: 1 };
        // Some drivers report a zero-based zoom rather than a ratio starting at 1.
        const offset = min === 0 ? 1 : 0;
        const value = (this.pinchAnchor + offset) * scale - offset;
        const index = deviceId ? this.lensOrder.indexOf(deviceId) : -1;
        if (index >= 0) {
            const next = value + offset >= (max + offset) * LENS_THRESHOLD;
            const previous = value + offset <= (min + offset) / LENS_THRESHOLD;
            const target = this.lensOrder[index + (next ? 1 : -1)];
            if ((next || previous) && target) {
                void this.changeCamera(target, next ? "min" : "max");
                return;
            }
        }
        if (zoom) this.setZoom(value);
    }

    /** Release the anchor without dropping the final pending camera constraint. */
    public endPinch(): void {
        this.pinchAnchor = undefined;
    }

    /** Coalesce pinch events and apply only native device zoom, never a digital canvas crop. */
    private setZoom(value: number): void {
        const zoom = this.state.zoom;
        if (!this.camera || !zoom || !this.capturing || !Number.isFinite(value)) return;
        const { min, max, step } = zoom;
        this.pendingZoom = Math.min(max, Math.max(min, min + Math.round((value - min) / step) * step));
        if (this.zoomFrame !== undefined || this.zoomBusy === this.camera) return;
        this.zoomFrame = requestAnimationFrame(() => void this.applyZoom());
    }

    private async applyZoom(): Promise<void> {
        this.zoomFrame = undefined;
        const track = this.camera;
        const value = this.pendingZoom;
        this.pendingZoom = undefined;
        if (!track || !this.state.zoom || value === undefined || !this.capturing) return;
        this.zoomBusy = track;
        try {
            await track.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] });
            if (track !== this.camera || !this.state.zoom) return;
            const { zoom } = track.getSettings() as MediaTrackSettings & { zoom?: number };
            this.update({
                zoom: { ...this.state.zoom, value: zoom ?? value },
                error: this.state.error === "switch_failed" ? "switch_failed" : undefined,
            });
        } catch {
            if (track === this.camera) this.update({ error: "zoom_failed" });
        } finally {
            if (this.zoomBusy === track) {
                this.zoomBusy = undefined;
                if (this.pendingZoom !== undefined) this.setZoom(this.pendingZoom);
            }
        }
    }

    /** Manual flipping remains independent of the pinch selection and starts at the device default. */
    public flip(deviceId?: string): Promise<void> {
        return this.changeCamera(deviceId);
    }

    /** On devices with a single camera pipeline the old camera must be released first. */
    private async changeCamera(deviceId?: string, initialZoom?: InitialZoom): Promise<void> {
        if (this.state.phase !== "recording" || this.state.switching || !this.camera) return;
        const previous = this.facing;
        const previousId = this.state.deviceId;
        const previousZoom = this.state.zoom?.value;
        const target = previous === "user" ? "environment" : "user";
        this.update({ switching: true, zoom: undefined, error: undefined });
        this.releaseCamera();
        try {
            try {
                const source = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: cameraOptions(target, deviceId, true),
                });
                await this.attach(source.getVideoTracks()[0], deviceId ? previous : target, initialZoom);
            } catch {
                if (!this.capturing) return;
                this.releaseCamera();
                this.update({ error: "switch_failed", zoom: undefined });
                const source = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: cameraOptions(previous, previousId),
                });
                await this.attach(source.getVideoTracks()[0], previous, previousZoom);
            }
        } catch {
            if (this.capturing) this.finish(false);
        } finally {
            if (this.capturing) this.update({ switching: false });
        }
    }

    private elapsedMs(): number {
        return Math.max(0, Math.round(performance.now() - this.startTime));
    }

    /** Backgrounding or losing a device must never implicitly send a recording. */
    public interrupt = (): void => {
        if (this.state.phase === "recording") this.finish(false);
        else if (this.state.phase === "opening") this.fail("unavailable");
    };

    public send = (): void => {
        if (this.disposed) return;
        if (this.state.phase === "recording") this.finish(true);
        else if (this.state.phase === "ready" && this.draft) {
            const recording = this.draft;
            this.dispose();
            this.onSend(recording);
        }
    };

    private finish(send: boolean): void {
        this.sendWhenReady = send;
        this.update({
            phase: "stopping",
            elapsed: this.elapsedMs(),
            switching: false,
            zoom: undefined,
            error: undefined,
        });
        if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
        this.releaseMedia();
    }

    private async finalize(recorder: MediaRecorder): Promise<void> {
        if (this.disposed || this.state.phase === "error") return;
        if (this.state.phase === "recording") this.finish(false);
        const mime = (recorder.mimeType || this.parts[0]?.type || "").split(";")[0].toLowerCase();
        if (!this.parts.length || !this.poster || !mime.startsWith("video/")) {
            this.fail("failed");
            return;
        }
        const extension = mime === "video/mp4" ? "mp4" : "webm";
        const file = new File(this.parts, "video-circle." + extension, { type: mime });
        this.parts = [];
        const poster = await this.poster;
        if (this.disposed) return;
        this.draft = { file, duration: this.state.elapsed, poster };
        this.update({ phase: "ready" });
        if (this.sendWhenReady) this.send();
    }

    private fail(error: CircleState["error"]): void {
        this.update({ phase: "error", switching: false, zoom: undefined, error });
        this.releaseMedia();
    }

    private releaseCamera(): void {
        this.endPinch();
        this.stopFrames?.();
        this.stopFrames = undefined;
        clearTimeout(this.zoomRetry);
        if (this.zoomFrame !== undefined) cancelAnimationFrame(this.zoomFrame);
        this.zoomFrame = this.pendingZoom = undefined;
        this.camera?.stop();
        this.camera = undefined;
        this.live.srcObject = null;
    }

    private releaseMedia(): void {
        clearInterval(this.timer);
        this.releaseCamera();
        if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
        this.mic?.stop();
        this.output?.getTracks().forEach((track) => track.stop());
        this.output = undefined;
        this.mic = undefined;
        void this.wakeLock?.release().catch(() => {});
        this.wakeLock = undefined;
    }

    /** Cancel also invalidates pending permission, camera-switch and onstop callbacks. */
    public dispose = (): void => {
        this.disposed = true;
        this.releaseMedia();
        this.draft = undefined;
        this.parts = [];
    };
}
