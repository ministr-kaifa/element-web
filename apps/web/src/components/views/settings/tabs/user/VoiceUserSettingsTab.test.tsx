/*
Copyright 2024 New Vector Ltd.
Copyright 2020 The Matrix.org Foundation C.I.C.
Copyright 2019 New Vector Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, within } from "test-utils-rtl";
import { logger } from "matrix-js-sdk/src/logger";
import { flushPromises } from "test-utils";

import VoiceUserSettingsTab from "./VoiceUserSettingsTab";
import { requestMediaPermissions } from "../../../../../utils/media/requestMediaPermissions";
import MediaDeviceHandler, { type IMediaDevices, MediaDeviceKindEnum } from "../../../../../MediaDeviceHandler";

vi.mock("../../../../../MediaDeviceHandler");
vi.mock("../../../../../utils/media/requestMediaPermissions");
const MediaDeviceHandlerMock = vi.mocked(MediaDeviceHandler);

describe("<VoiceUserSettingsTab />", () => {
    const getComponent = (): React.ReactElement => <VoiceUserSettingsTab />;

    const audioIn1 = {
        deviceId: "1",
        groupId: "g1",
        kind: MediaDeviceKindEnum.AudioInput,
        label: "Audio input test 1",
    };
    const videoIn1 = {
        deviceId: "2",
        groupId: "g1",
        kind: MediaDeviceKindEnum.VideoInput,
        label: "Video input test 1",
    };
    const videoIn2 = {
        deviceId: "3",
        groupId: "g1",
        kind: MediaDeviceKindEnum.VideoInput,
        label: "Video input test 2",
    };
    const defaultMediaDevices = {
        [MediaDeviceKindEnum.AudioOutput]: [],
        [MediaDeviceKindEnum.AudioInput]: [audioIn1],
        [MediaDeviceKindEnum.VideoInput]: [videoIn1, videoIn2],
    } as unknown as IMediaDevices;

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.removeItem("mx_video_circle_camera_order");
        MediaDeviceHandlerMock.hasAnyLabeledDevices.mockResolvedValue(true);
        MediaDeviceHandlerMock.getDevices.mockResolvedValue(defaultMediaDevices);
        MediaDeviceHandlerMock.getVideoInput.mockReturnValue(videoIn1.deviceId);

        // @ts-ignore bad mocking
        vi.spyOn(MediaDeviceHandlerMock, "instance", "get").mockReturnValue({
            setDevice: vi.fn().mockResolvedValue(undefined),
        });
    });

    describe("devices", () => {
        it("renders dropdowns for input devices", async () => {
            render(getComponent());

            await expect(screen.findByLabelText("Microphone")).resolves.toHaveDisplayValue(audioIn1.label);
            await expect(screen.findByLabelText("Camera")).resolves.toHaveDisplayValue(videoIn1.label);
        });

        it("shows camera order before mobile permission and loads cameras only after a deliberate request", async () => {
            MediaDeviceHandlerMock.hasAnyLabeledDevices.mockResolvedValue(false);
            const stop = vi.fn();
            vi.mocked(requestMediaPermissions).mockResolvedValueOnce({
                getTracks: () => [{ stop }],
            } as unknown as MediaStream);
            render(getComponent());
            await flushPromises();

            expect(screen.getByRole("heading", { name: "Camera order for zoom" })).toBeVisible();
            expect(screen.queryByRole("list", { name: "Camera order for zoom" })).not.toBeInTheDocument();
            expect(requestMediaPermissions).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole("button", { name: "Request" }));

            expect(await screen.findByRole("list", { name: "Camera order for zoom" })).toBeVisible();
            expect(requestMediaPermissions).toHaveBeenCalledOnce();
            expect(stop).toHaveBeenCalledOnce();
            expect(screen.queryByRole("button", { name: "Request" })).not.toBeInTheDocument();
        });

        it("persists selected zoom cameras in user order without changing the call camera", async () => {
            const { unmount } = render(getComponent());
            const list = await screen.findByRole("list", { name: "Camera order for zoom" });
            const newCamera = within(list).getByRole("checkbox", { name: videoIn2.label });
            expect(newCamera).not.toBeChecked();
            fireEvent.click(newCamera);
            fireEvent.click(within(list).getByRole("button", { name: "Move Video input test 2 up" }));
            expect(within(list).getByRole("button", { name: "Move Video input test 2 up" })).toHaveAttribute(
                "aria-disabled",
                "true",
            );
            expect(MediaDeviceHandlerMock.instance.setDevice).not.toHaveBeenCalled();
            expect(localStorage.getItem("mx_video_circle_camera_order")).not.toContain(videoIn2.label);
            unmount();

            render(getComponent());
            const reloaded = await screen.findByRole("list", { name: "Camera order for zoom" });
            const checkboxes = within(reloaded).getAllByRole("checkbox");
            expect(checkboxes[0]).toHaveAccessibleName(videoIn2.label);
            expect(checkboxes[0]).toBeChecked();
            expect(checkboxes[1]).not.toBeChecked();
            fireEvent.click(within(reloaded).getByRole("button", { name: "Move Video input test 2 down" }));
            expect(within(reloaded).getAllByRole("checkbox")[0]).toHaveAccessibleName(videoIn1.label);
        });

        it("does not offer lens changes when the browser exposes a single camera", async () => {
            MediaDeviceHandlerMock.getDevices.mockResolvedValue({
                ...defaultMediaDevices,
                [MediaDeviceKindEnum.VideoInput]: defaultMediaDevices.videoinput.slice(0, 1),
            });
            render(getComponent());
            expect(await screen.findByText(/Your browser shows one camera/)).toBeInTheDocument();
            expect(screen.queryByRole("list", { name: "Camera order for zoom" })).not.toBeInTheDocument();
        });

        it("keeps a camera permission action if only the microphone has labels", async () => {
            MediaDeviceHandlerMock.getDevices.mockResolvedValue({
                ...defaultMediaDevices,
                [MediaDeviceKindEnum.VideoInput]: [],
            });
            render(getComponent());
            expect(await screen.findByRole("button", { name: "Allow microphone and camera access" })).toBeEnabled();
        });

        it("updates device", async () => {
            render(getComponent());
            await flushPromises();

            fireEvent.change(await screen.findByLabelText("Camera"), { target: { value: videoIn2.deviceId } });

            expect(MediaDeviceHandlerMock.instance.setDevice).toHaveBeenCalledWith(
                videoIn2.deviceId,
                MediaDeviceKindEnum.VideoInput,
            );

            expect(screen.getByLabelText("Camera")).toHaveDisplayValue(videoIn2.label);
        });

        it("logs and resets device when update fails", async () => {
            // stub to avoid littering console with expected error
            vi.spyOn(logger, "error").mockImplementation(() => {});
            vi.mocked(MediaDeviceHandlerMock.instance.setDevice).mockRejectedValue("oups!");
            render(getComponent());
            await flushPromises();

            fireEvent.change(screen.getByLabelText("Camera"), { target: { value: videoIn2.deviceId } });

            expect(MediaDeviceHandlerMock.instance.setDevice).toHaveBeenCalledWith(
                videoIn2.deviceId,
                MediaDeviceKindEnum.VideoInput,
            );

            expect(screen.getByLabelText("Camera")).toHaveDisplayValue(videoIn2.label);

            await flushPromises();

            expect(logger.error).toHaveBeenCalledWith("Failed to set device videoinput: 3");
            // reset to original
            expect(screen.getByLabelText("Camera")).toHaveDisplayValue(videoIn1.label);
        });

        it("does not render dropdown when no devices exist for type", async () => {
            render(getComponent());
            await flushPromises();

            expect(screen.getByText("No Audio Outputs detected")).toBeInTheDocument();
            expect(screen.queryByLabelText("Audio Output")).not.toBeInTheDocument();
        });
    });

    it("renders audio processing settings", () => {
        const { getByRole } = render(getComponent());
        expect(getByRole("switch", { name: "Automatically adjust the microphone volume" })).toBeTruthy();
        expect(getByRole("switch", { name: "Noise suppression" })).toBeTruthy();
        expect(getByRole("switch", { name: "Echo cancellation" })).toBeTruthy();
    });

    it("sets and displays audio processing settings", () => {
        MediaDeviceHandlerMock.getAudioAutoGainControl.mockReturnValue(false);
        MediaDeviceHandlerMock.getAudioEchoCancellation.mockReturnValue(true);
        MediaDeviceHandlerMock.getAudioNoiseSuppression.mockReturnValue(false);

        const { getByRole } = render(getComponent());

        getByRole("switch", { name: "Automatically adjust the microphone volume" }).click();
        getByRole("switch", { name: "Noise suppression" }).click();
        getByRole("switch", { name: "Echo cancellation" }).click();

        expect(MediaDeviceHandler.setAudioAutoGainControl).toHaveBeenCalledWith(true);
        expect(MediaDeviceHandler.setAudioEchoCancellation).toHaveBeenCalledWith(false);
        expect(MediaDeviceHandler.setAudioNoiseSuppression).toHaveBeenCalledWith(true);
    });
});
