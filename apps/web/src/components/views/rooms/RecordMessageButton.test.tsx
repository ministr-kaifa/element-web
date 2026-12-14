/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "test-utils-rtl";

import { RecordMessageButton, type RecordingControl } from "./RecordMessageButton";

const circle = vi.hoisted(() => ({
    startRecording: vi.fn(),
    releaseRecording: vi.fn(),
    cancelRecording: vi.fn(),
}));

vi.mock("./VideoCircleDialog", () => ({
    VideoCircleDialog: ({ ref }: { ref: React.Ref<RecordingControl> }) => {
        React.useImperativeHandle(ref, () => circle);
        return null;
    },
}));

describe("RecordMessageButton", () => {
    const voice = { startRecording: vi.fn(), releaseRecording: vi.fn(), cancelRecording: vi.fn() };
    const props = { voice: { current: voice }, showSendButton: false, haveRecording: false };
    const pointer = { isPrimary: true, button: 0, pointerId: 7, clientY: 400 };
    const hold = async (): Promise<void> => {
        await act(() => vi.advanceTimersByTimeAsync(260));
    };

    beforeEach(() => {
        localStorage.removeItem("mx_record_message_mode");
        vi.useFakeTimers();
        vi.resetAllMocks();
        voice.startRecording.mockResolvedValue(true);
        circle.startRecording.mockResolvedValue(true);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function setup(mode: "voice" | "circle" = "voice") {
        const view = render(<RecordMessageButton {...props} />);
        const button = screen.getByRole("button", { name: "Record voice message" });
        if (mode === "circle") {
            fireEvent.pointerDown(button, pointer);
            fireEvent.pointerUp(button, pointer);
        }
        expect(button).toHaveAttribute("data-mode", mode);
        return { ...view, button };
    }

    it("toggles mode exactly once per tap, even if a click follows pointerup", async () => {
        const { button } = setup();
        for (const mode of ["circle", "voice"]) {
            fireEvent.pointerDown(button, pointer);
            fireEvent.pointerUp(button, pointer);
            fireEvent.click(button, { detail: 1 });
            expect(button).toHaveAttribute("data-mode", mode);
        }
        await hold();
        expect(circle.startRecording).not.toHaveBeenCalled();
        expect(voice.startRecording).not.toHaveBeenCalled();
    });

    it("keeps the selected mode in a new room", () => {
        const { unmount } = setup("circle");
        unmount();
        render(<RecordMessageButton {...props} />);
        expect(screen.getByRole("button", { name: "Record video message" })).toBeVisible();
    });

    describe.each(["voice", "circle"] as const)("%s", (mode) => {
        const recorder = mode === "voice" ? voice : circle;

        it("sends on release outside the button, ignoring other fingers and a following click", async () => {
            const { button, rerender } = setup(mode);
            const capture = vi.fn();
            button.setPointerCapture = capture;
            fireEvent.pointerDown(button, pointer);
            await hold();
            expect(capture).toHaveBeenCalledWith(pointer.pointerId);
            expect(recorder.startRecording).toHaveBeenCalledOnce();
            if (mode === "voice") {
                rerender(<RecordMessageButton {...props} showSendButton haveRecording />);
                expect(button).toBeVisible();
            }
            fireEvent.pointerMove(document.body, { ...pointer, clientY: 100, pointerId: 8 });
            fireEvent.pointerUp(document.body, { ...pointer, pointerId: 8 });
            expect(recorder.releaseRecording).not.toHaveBeenCalled();
            fireEvent.pointerUp(document.body, { ...pointer, clientY: 345 });
            fireEvent.click(button, { detail: 1 });
            expect(recorder.releaseRecording).toHaveBeenCalledOnce();
            expect(recorder.cancelRecording).not.toHaveBeenCalled();
            expect(button).toHaveAttribute("data-mode", mode);
        });

        it("latches a high upward drag even when the finger slides back before release", async () => {
            const { button } = setup(mode);
            fireEvent.pointerDown(button, pointer);
            await hold();
            fireEvent.pointerMove(document.body, { ...pointer, clientY: 310 });
            expect(button).toHaveAttribute("data-gesture", "locked");
            fireEvent.pointerUp(document.body, pointer);
            expect(recorder.releaseRecording).not.toHaveBeenCalled();
            expect(recorder.cancelRecording).not.toHaveBeenCalled();
        });

        it("keeps a locked gesture when permission arrives after release", async () => {
            const { button } = setup(mode);
            const opening = Promise.withResolvers<boolean>();
            recorder.startRecording.mockReturnValueOnce(opening.promise);
            fireEvent.pointerDown(button, pointer);
            await hold();
            fireEvent.pointerUp(document.body, { ...pointer, clientY: 290 });
            await act(async () => opening.resolve(true));
            expect(recorder.releaseRecording).not.toHaveBeenCalled();
            expect(recorder.cancelRecording).not.toHaveBeenCalled();
        });

        it("ignores the release following a rejected recording", async () => {
            const { button } = setup(mode);
            recorder.startRecording.mockResolvedValueOnce(false);
            fireEvent.pointerDown(button, pointer);
            await hold();
            fireEvent.pointerUp(document.body, pointer);
            expect(recorder.releaseRecording).not.toHaveBeenCalled();
            expect(recorder.cancelRecording).not.toHaveBeenCalled();
        });

        it.each(["pointercancel", "lostpointercapture", "blur", "Escape", "unmount"])(
            "never sends on %s",
            async (why) => {
                const { button, unmount } = setup(mode);
                fireEvent.pointerDown(button, pointer);
                await hold();
                if (why === "unmount") unmount();
                else if (why === "Escape") fireEvent.keyDown(window, { key: "Escape" });
                else if (why === "blur") fireEvent(window, new Event("blur"));
                else fireEvent(button, new PointerEvent(why, { ...pointer, bubbles: true }));
                fireEvent.pointerUp(document.body, pointer);
                expect(recorder.cancelRecording).toHaveBeenCalledOnce();
                expect(recorder.releaseRecording).not.toHaveBeenCalled();
            },
        );

        it("allows explicit hands-free recording by keyboard", async () => {
            const { button } = setup(mode);
            await act(async () => {
                fireEvent.keyDown(button, { key: "Enter" });
                fireEvent.keyDown(button, { key: "Enter", repeat: true });
                fireEvent.keyUp(button, { key: "Enter" });
            });
            expect(recorder.startRecording).toHaveBeenCalledOnce();
            expect(recorder.releaseRecording).not.toHaveBeenCalled();
        });
    });

    it("cancels the timer on an interrupted tap and ignores secondary clicks", async () => {
        const { button } = setup();
        fireEvent.pointerDown(button, pointer);
        fireEvent.pointerCancel(button, pointer);
        fireEvent.pointerDown(button, { ...pointer, button: 2 });
        fireEvent.pointerDown(button, { ...pointer, isPrimary: false });
        await hold();
        expect(button).toHaveAttribute("data-mode", "voice");
        expect(voice.startRecording).not.toHaveBeenCalled();
    });
});
