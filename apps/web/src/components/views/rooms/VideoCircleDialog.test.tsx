/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React, { createRef } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "test-utils-rtl";

import { VideoCircleDialog } from "./VideoCircleDialog";
import type { RecordingControl } from "./RecordMessageButton";
import type { CircleState } from "../../../video/VideoCircleRecorder";

const media = vi.hoisted(() => ({
    send: vi.fn(),
    flip: vi.fn(),
    dispose: vi.fn(),
    interrupt: vi.fn(),
    beginPinch: vi.fn(),
    pinch: vi.fn(),
    endPinch: vi.fn(),
    start: vi.fn(),
    state: vi.fn<(state: CircleState) => void>(),
}));

vi.mock("../../../viewmodels/room/RoomUploadViewModel", () => ({
    useRoomUploadViewModel: () => ({}),
}));

vi.mock("../../../video/VideoCircleRecorder", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../../video/VideoCircleRecorder")>();
    return {
        ...actual,
        VideoCircleRecorder: class {
            public constructor(
                _live: HTMLVideoElement,
                _canvas: HTMLCanvasElement,
                changed: (next: CircleState) => void,
            ) {
                media.state.mockImplementation(changed);
                Object.assign(this, media);
            }
        },
    };
});

describe("VideoCircleDialog", () => {
    const recording: CircleState = { phase: "recording", elapsed: 87_000, switching: false };
    const setup = (gesture: "idle" | "held" | "locked" = "idle") => {
        const ref = createRef<RecordingControl>();
        const { rerender } = render(<VideoCircleDialog ref={ref} gesture={gesture} />);
        const dialog = document.querySelector<HTMLDialogElement>(".mx_VideoCircle_dialog")!;
        dialog.showModal = vi.fn(() => {
            dialog.open = true;
        });
        dialog.close = () => {
            dialog.open = false;
        };
        return { ref, dialog, rerender };
    };

    beforeEach(() => {
        vi.resetAllMocks();
        media.start.mockImplementation(() => media.state(recording));
    });

    it("keeps the initiating control interactive while held and promotes the locked preview after release", async () => {
        const { ref, dialog, rerender } = setup("held");
        await act(async () => {
            await ref.current!.startRecording();
        });
        expect(dialog.open).toBe(true);
        expect(dialog.showModal).not.toHaveBeenCalled();
        rerender(<VideoCircleDialog ref={ref} gesture="locked" />);
        expect(dialog.showModal).not.toHaveBeenCalled();
        rerender(<VideoCircleDialog ref={ref} gesture="idle" />);
        expect(dialog.showModal).toHaveBeenCalledOnce();
        expect(media.dispose).not.toHaveBeenCalled();
        expect(media.send).not.toHaveBeenCalled();
    });

    it("leaves camera selection to settings, keeping a single quick flip even with three lenses", async () => {
        const { ref, dialog } = setup();
        const cameras = ["Wide", "Tele", "Front"].map((label) => ({ label, deviceId: label, kind: "videoinput" }));
        const withLenses = { ...recording, cameras: cameras as MediaDeviceInfo[], deviceId: "Front" };
        await act(async () => {
            await ref.current!.startRecording();
            media.state(withLenses);
        });
        expect(dialog.querySelector("select")).toBeNull();
        expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
        const flip = screen.getByRole("button", { name: "Flip camera" });
        fireEvent.click(flip);
        expect(media.flip).toHaveBeenCalledExactlyOnceWith();
        act(() => media.state({ ...withLenses, switching: true }));
        expect(flip).toBeDisabled();
    });

    it("renders elapsed time beyond a minute and handles pinch without a native zoom range", async () => {
        const { ref, dialog } = setup();
        await act(async () => {
            await ref.current!.startRecording();
        });
        expect(screen.getByText("1:27")).toBeVisible();
        expect(screen.queryByRole("slider")).not.toBeInTheDocument();
        const canvas = dialog.querySelector("canvas")!;
        const touches = (x: number) => [
            { clientX: 0, clientY: 0 },
            { clientX: x, clientY: 0 },
        ];
        fireEvent.touchStart(canvas, { touches: touches(40) });
        fireEvent.touchMove(canvas, { touches: touches(60) });
        fireEvent.touchEnd(canvas);
        expect(media.beginPinch).toHaveBeenCalledOnce();
        expect(media.pinch).toHaveBeenCalledWith(1.5);
        expect(media.endPinch).toHaveBeenCalledOnce();
        ref.current!.releaseRecording();
        expect(media.send).toHaveBeenCalledOnce();
    });

    it("ignores a trailing backdrop click while the released video is still encoding", async () => {
        const { ref, dialog } = setup();
        await act(async () => {
            await ref.current!.startRecording();
        });
        ref.current!.releaseRecording();
        fireEvent.click(dialog);
        expect(media.send).toHaveBeenCalledOnce();
        expect(media.dispose).not.toHaveBeenCalled();
        expect(dialog.open).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(media.dispose).toHaveBeenCalledOnce();
    });

    it("cancels the pending capture on early release instead of sending later", async () => {
        const { ref, dialog } = setup();
        const permission = Promise.withResolvers<void>();
        media.start.mockReturnValueOnce(permission.promise);
        await act(async () => {
            const opening = ref.current!.startRecording();
            ref.current!.releaseRecording();
            permission.resolve();
            expect(await opening).toBe(false);
        });
        expect(dialog.open).toBe(false);
        expect(media.dispose).toHaveBeenCalledOnce();
        expect(media.send).not.toHaveBeenCalled();
    });

    it("does not auto-send a recording interrupted by a lost camera", async () => {
        const { ref } = setup();
        await act(async () => {
            await ref.current!.startRecording();
            media.state({ ...recording, phase: "ready" });
        });
        ref.current!.releaseRecording();
        expect(media.send).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        expect(media.send).toHaveBeenCalledOnce();
    });
});
