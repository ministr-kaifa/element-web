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
        await vi.advanceTimersByTimeAsync(17);
        expect(camera.applyConstraints).toHaveBeenCalledExactlyOnceWith({ advanced: [{ zoom: 1.5 }] });
        recorder.endPinch();
        recorder.pinch(10);
        expect(state.zoom?.value).toBe(1.5);
        await vi.advanceTimersByTimeAsync(64);
        expect(state.zoom?.value).toBeGreaterThan(1);
        expect(state.zoom?.value).toBeLessThan(1.5);
        await vi.advanceTimersByTimeAsync(145);
        expect(state.zoom?.value).toBe(1);
        recorder.beginPinch();
        recorder.pinch(4);
        await vi.advanceTimersByTimeAsync(32);
        expect(camera.applyConstraints).toHaveBeenLastCalledWith({ advanced: [{ zoom: 3 }] });
        expect(getUserMedia).toHaveBeenCalledOnce();
    });

    it("skips disabled lenses, ignores jitter and restores the original camera without stopping the mic", async () => {
        saveCameraOrder(cameraChoices(devices).map((camera) => ({ ...camera, enabled: camera.deviceId !== "selfie" })));
        const wide = stream(lens("wide", { min: 1, max: 2, step: 0.1 }));
        const tele = lens("tele");
        const back = lens("wide", { min: 1, max: 2, step: 0.1 }, 2);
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
        recorder.pinch(2.25);
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        recorder.endPinch();
        await vi.advanceTimersByTimeAsync(64);
        expect(state.deviceId).toBe("wide");
        expect(state.zoom?.value).toBeLessThan(2);
        expect(state.zoom?.value).toBeGreaterThan(1);
        await vi.advanceTimersByTimeAsync(150);
        expect(back.applyConstraints).toHaveBeenLastCalledWith({ advanced: [{ zoom: 1 }] });
        expect(tele.stop).toHaveBeenCalledOnce();
        expect(wide.getAudioTracks()[0].stop).not.toHaveBeenCalled();
        expect(stop).not.toHaveBeenCalled();
    });

    it("traverses several fixed cameras in the saved order and reverses with hysteresis", async () => {
        const [wide, selfie, tele] = cameraChoices(devices);
        saveCameraOrder([wide, tele, selfie].map((camera) => ({ ...camera, enabled: true })));
        const cameras = ["wide", "tele", "selfie", "tele", "wide"].map((id) => lens(id));
        for (const camera of cameras) getUserMedia.mockResolvedValueOnce(stream(camera));
        await recorder.start();
        recorder.beginPinch();
        for (const [scale, id] of [
            [1.12, "wide"],
            [1.2, "tele"],
            [1.12, "tele"],
            [2.2, "selfie"],
            [2, "selfie"],
            [1.8, "tele"],
        ] as const) {
            recorder.pinch(scale);
            await vi.advanceTimersByTimeAsync(20);
            expect(state.deviceId).toBe(id);
        }
        recorder.endPinch();
        await vi.advanceTimersByTimeAsync(300);
        expect(state.deviceId).toBe("wide");
        expect(getUserMedia).toHaveBeenCalledTimes(cameras.length);
        for (const camera of cameras) expect(camera.applyConstraints).not.toHaveBeenCalled();
    });

    it("pinches inward from a manually flipped camera and returns to its own native baseline", async () => {
        saveCameraOrder(cameraChoices(devices).map((camera) => ({ ...camera, enabled: true })));
        const range = { min: 1, max: 4, step: 0.1 };
        getUserMedia
            .mockResolvedValueOnce(stream(lens("wide")))
            .mockResolvedValueOnce(stream(lens("tele", range, 1.5)))
            .mockResolvedValueOnce(stream(lens("selfie")))
            .mockResolvedValueOnce(stream(lens("tele", range)));
        await recorder.start();
        await recorder.flip();
        recorder.beginPinch();
        recorder.pinch(0.5);
        await vi.advanceTimersByTimeAsync(20);
        expect(state.deviceId).toBe("selfie");
        recorder.endPinch();
        await vi.advanceTimersByTimeAsync(210);
        expect(state).toMatchObject({ deviceId: "tele", zoom: { value: 1.5 }, switching: false });
    });

    it("drops a stale in-flight lens and goes straight home after release", async () => {
        saveCameraOrder(cameraChoices(devices).map((camera) => ({ ...camera, enabled: true })));
        const late = Promise.withResolvers<ReturnType<typeof stream>>();
        const camera = lens("selfie");
        getUserMedia
            .mockResolvedValueOnce(stream(lens("wide")))
            .mockReturnValueOnce(late.promise)
            .mockResolvedValueOnce(stream(lens("wide")));
        await recorder.start();
        recorder.beginPinch();
        recorder.pinch(1.3);
        recorder.pinch(3);
        recorder.endPinch();
        recorder.endPinch();
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        late.resolve(stream(camera));
        await vi.advanceTimersByTimeAsync(32);
        expect(getUserMedia).toHaveBeenCalledTimes(3);
        expect(getUserMedia).toHaveBeenLastCalledWith({
            audio: false,
            video: expect.objectContaining({ deviceId: { exact: "wide" } }),
        });
        expect(camera.stop).toHaveBeenCalledOnce();
        expect(state).toMatchObject({ deviceId: "wide", switching: false, phase: "recording" });
    });

    it("retargets a pending lens open to a new gesture without overlapping camera requests", async () => {
        saveCameraOrder(cameraChoices(devices).map((camera) => ({ ...camera, enabled: true })));
        const late = Promise.withResolvers<ReturnType<typeof stream>>();
        const camera = lens("selfie");
        getUserMedia
            .mockResolvedValueOnce(stream(lens("wide")))
            .mockReturnValueOnce(late.promise)
            .mockResolvedValueOnce(stream(lens("tele")))
            .mockResolvedValueOnce(stream(lens("wide")));
        await recorder.start();
        recorder.beginPinch();
        recorder.pinch(1.3);
        recorder.endPinch();
        recorder.beginPinch();
        recorder.pinch(2.5);
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        late.resolve(stream(camera));
        await vi.advanceTimersByTimeAsync(32);
        expect(camera.stop).toHaveBeenCalledOnce();
        expect(state).toMatchObject({ deviceId: "tele", switching: false });
        recorder.endPinch();
        await vi.advanceTimersByTimeAsync(32);
        expect(state.deviceId).toBe("wide");
        expect(getUserMedia).toHaveBeenCalledTimes(4);
    });

    it("interrupts a return without redefining the resting zoom on a single camera", async () => {
        vi.spyOn(navigator.mediaDevices, "enumerateDevices").mockResolvedValue([devices[0]]);
        saveCameraOrder(cameraChoices(devices).map((camera) => ({ ...camera, enabled: true })));
        const camera = lens("wide", { min: 0, max: 4, step: 0.1 }, 0);
        getUserMedia.mockResolvedValueOnce(stream(camera));
        await recorder.start();
        recorder.beginPinch();
        recorder.pinch(4);
        await vi.advanceTimersByTimeAsync(20);
        expect(state.zoom?.value).toBe(3);
        recorder.endPinch();
        await vi.advanceTimersByTimeAsync(64);
        recorder.beginPinch();
        recorder.pinch(2);
        await vi.advanceTimersByTimeAsync(250);
        expect(state.zoom?.value).toBeGreaterThan(1);
        recorder.endPinch();
        await vi.advanceTimersByTimeAsync(210);
        expect(state.zoom?.value).toBe(0);
        expect(getUserMedia).toHaveBeenCalledOnce();
    });

    it("queues the baseline behind a slow hardware zoom even when released before the first frame", async () => {
        const camera = lens("wide", { min: 1, max: 5, step: 0.1 });
        const late = Promise.withResolvers<void>();
        const apply = camera.applyConstraints.getMockImplementation()!;
        camera.applyConstraints.mockImplementationOnce(async (constraints) => {
            await late.promise;
            await apply(constraints);
        });
        getUserMedia.mockResolvedValueOnce(stream(camera));
        await recorder.start();
        recorder.beginPinch();
        recorder.pinch(2);
        recorder.endPinch();
        await vi.advanceTimersByTimeAsync(220);
        expect(camera.applyConstraints).toHaveBeenCalledExactlyOnceWith({ advanced: [{ zoom: 2 }] });
        late.resolve();
        await vi.advanceTimersByTimeAsync(32);
        expect(camera.applyConstraints).toHaveBeenCalledTimes(2);
        expect(state.zoom?.value).toBe(1);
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
