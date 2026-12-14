/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cameraChoices, saveCameraOrder } from "./cameraOrder";
import { circleTime, type CircleState, initialCircleState, VideoCircleRecorder } from "./VideoCircleRecorder";

const devices = ["wide", "selfie", "tele"].map(
    (deviceId) => ({ kind: "videoinput", label: deviceId, deviceId }) as MediaDeviceInfo,
);

function lens(deviceId: string, range?: { min: number; max: number; step: number }, zoom = 1) {
    return {
        stop: vi.fn(),
        getSettings: () => ({ deviceId, zoom }),
        getCapabilities: vi.fn(() => ({ zoom: range })),
        applyConstraints: vi.fn(async (constraints: { advanced: { zoom: number }[] }) => {
            zoom = constraints.advanced[0].zoom;
        }),
    };
}

function stream(camera: ReturnType<typeof lens>) {
    const mic = { stop: vi.fn() };
    return {
        getTracks: () => [camera, mic],
        getAudioTracks: () => [mic],
        getVideoTracks: () => [camera],
    };
}

describe("VideoCircleRecorder", () => {
    let recorder: VideoCircleRecorder;
    let state: CircleState;
    const getUserMedia = vi.fn<() => Promise<ReturnType<typeof stream>>>();
    const stop = vi.fn();
    const send = vi.fn();

    beforeEach(() => {
        vi.useFakeTimers();
        getUserMedia.mockReset();
        stop.mockClear();
        send.mockClear();
        state = initialCircleState;
        vi.stubGlobal("isSecureContext", true);
        vi.stubGlobal("navigator", { mediaDevices: { getUserMedia, enumerateDevices: async () => devices } });
        vi.stubGlobal("MediaStream", class {});
        vi.stubGlobal(
            "MediaRecorder",
            class {
                public start = vi.fn();
                public stop = stop;
            },
        );
        // The frame callback and pixel drawing are covered by the browser test.
        const live = {
            play: async () => {},
            requestVideoFrameCallback: () => 1,
            cancelVideoFrameCallback: vi.fn(),
        } as unknown as HTMLVideoElement;
        const canvas = {
            captureStream: () => ({ getTracks: () => [], addTrack: vi.fn() }),
            getContext: () => ({}),
        } as unknown as HTMLCanvasElement;
        recorder = new VideoCircleRecorder(
            live,
            canvas,
            (update) => {
                state = update;
            },
            send,
        );
    });

    afterEach(() => {
        recorder.dispose();
        localStorage.removeItem("mx_video_circle_camera_order");
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("keeps recording after one minute and preserves the true duration when stopped", async () => {
        getUserMedia.mockResolvedValueOnce(stream(lens("wide")));
        await recorder.start();
        await vi.advanceTimersByTimeAsync(125_000);
        expect(state.phase).toBe("recording");
        expect(circleTime(state.elapsed / 1000)).toBe("2:05");
        expect(stop).not.toHaveBeenCalled();
        recorder.interrupt();
        expect(state.elapsed).toBe(125_000);
        expect(send).not.toHaveBeenCalled();
    });

    it("coalesces pinch updates into native constraints and clamps at the edge for unselected cameras", async () => {
        const camera = lens("wide", { min: 1, max: 3, step: 0.1 });
        getUserMedia.mockResolvedValueOnce(stream(camera));
        await recorder.start();
        recorder.beginPinch();
        recorder.pinch(1.11);
        recorder.pinch(1.52);
        recorder.endPinch();
        recorder.pinch(10);
        await vi.advanceTimersByTimeAsync(32);
        expect(camera.applyConstraints).toHaveBeenCalledExactlyOnceWith({ advanced: [{ zoom: 1.5 }] });
        recorder.beginPinch();
        recorder.pinch(4);
        await vi.advanceTimersByTimeAsync(32);
        expect(camera.applyConstraints).toHaveBeenLastCalledWith({ advanced: [{ zoom: 3 }] });
        expect(getUserMedia).toHaveBeenCalledOnce();
    });

    it("only switches to selected lenses, one per pinch, and keeps the original microphone", async () => {
        saveCameraOrder(cameraChoices(devices).map((camera) => ({ ...camera, enabled: camera.deviceId !== "selfie" })));
        const wide = stream(lens("wide", { min: 1, max: 2, step: 0.1 }));
        const tele = lens("tele");
        const back = lens("wide", { min: 1, max: 2, step: 0.1 });
        getUserMedia
            .mockResolvedValueOnce(wide)
            .mockResolvedValueOnce(stream(tele))
            .mockResolvedValueOnce(stream(back));
        await recorder.start();
        recorder.beginPinch();
        recorder.pinch(2.1);
        await vi.advanceTimersByTimeAsync(32);
        expect(getUserMedia).toHaveBeenCalledOnce();
        recorder.pinch(2.5);
        recorder.pinch(3);
        await vi.advanceTimersByTimeAsync(32);
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        expect(getUserMedia).toHaveBeenLastCalledWith({
            audio: false,
            video: expect.objectContaining({ deviceId: { exact: "tele" } }),
        });
        expect(state.deviceId).toBe("tele");
        expect(wide.getVideoTracks()[0].stop).toHaveBeenCalledOnce();
        expect(wide.getAudioTracks()[0].stop).not.toHaveBeenCalled();
        recorder.pinch(0.7);
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        recorder.beginPinch();
        recorder.pinch(0.7);
        await vi.advanceTimersByTimeAsync(32);
        expect(state.deviceId).toBe("wide");
        expect(back.applyConstraints).toHaveBeenCalledWith({ advanced: [{ zoom: 2 }] });
        expect(stop).not.toHaveBeenCalled();
    });

    it("recovers if a selected lens disappears and restores the previous native zoom", async () => {
        saveCameraOrder(cameraChoices(devices).map((camera) => ({ ...camera, enabled: true })));
        const range = { min: 1, max: 2, step: 0.1 };
        const restored = lens("wide", range);
        getUserMedia
            .mockResolvedValueOnce(stream(lens("wide", range, 1.5)))
            .mockRejectedValueOnce(new DOMException("Device unplugged", "NotFoundError"))
            .mockResolvedValueOnce(stream(restored));
        await recorder.start();
        recorder.beginPinch();
        recorder.pinch(2);
        await vi.advanceTimersByTimeAsync(32);
        expect(state).toMatchObject({ deviceId: "wide", phase: "recording", error: "switch_failed" });
        expect(restored.applyConstraints).toHaveBeenCalledWith({ advanced: [{ zoom: 1.5 }] });
    });

    it("does not attempt software zoom when camera capabilities cannot be read", async () => {
        localStorage.setItem("mx_video_circle_camera_order", "not-json");
        const camera = lens("wide");
        camera.getCapabilities.mockImplementation(() => {
            throw new DOMException("No PTZ", "NotAllowedError");
        });
        getUserMedia.mockResolvedValueOnce(stream(camera));
        await recorder.start();
        await vi.advanceTimersByTimeAsync(1500);
        recorder.beginPinch();
        recorder.pinch(3);
        recorder.endPinch();
        await vi.advanceTimersByTimeAsync(32);
        expect(state.phase).toBe("recording");
        expect(camera.applyConstraints).not.toHaveBeenCalled();
        expect(getUserMedia).toHaveBeenCalledOnce();
    });

    it("releases the new camera if the recording was cancelled during a lens switch", async () => {
        saveCameraOrder(cameraChoices(devices).map((camera) => ({ ...camera, enabled: true })));
        const late = Promise.withResolvers<ReturnType<typeof stream>>();
        const camera = lens("selfie");
        getUserMedia.mockResolvedValueOnce(stream(lens("wide"))).mockReturnValueOnce(late.promise);
        await recorder.start();
        recorder.beginPinch();
        recorder.pinch(2);
        expect(state.switching).toBe(true);
        recorder.dispose();
        late.resolve(stream(camera));
        await vi.advanceTimersByTimeAsync(32);
        expect(camera.stop).toHaveBeenCalledOnce();
        expect(send).not.toHaveBeenCalled();
    });
});
