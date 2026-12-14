/*
 * Copyright (c) 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import React from "react";
import {
    type IEventRelation,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomEvent,
} from "matrix-js-sdk/src/matrix";
import { fireEvent, render, waitFor } from "test-utils-rtl";
import { vi, describe, it, expect, beforeEach, afterEach, afterAll, type MockedObject } from "vitest";
import { getRoomContext, mkEvent, mkStubRoom, stubClient, tearDownAfterTest } from "test-utils";

import { RoomUploadContextProvider, RoomUploadViewModel } from "./RoomUploadViewModel";
import { TimelineRenderingType } from "../../contexts/RoomContext";
import defaultDispatcher, { MatrixDispatcher } from "../../dispatcher/dispatcher";
import ContentMessages from "../../ContentMessages";
import { ComposerApi, LOCAL_MEDIA_UPLOAD } from "../../modules/ComposerApi";
import { MOBILE_LAYOUT_QUERY } from "../../utils/mobileLayout";
import type { ComposerInsertFilesPayload } from "../../dispatcher/payloads/ComposerInsertFilePayload";
import { ScopedRoomContextProvider } from "../../contexts/ScopedRoomContext";
import { Action } from "../../dispatcher/actions";
import MatrixClientContext from "../../contexts/MatrixClientContext";
import { PosthogAnalytics } from "../../PosthogAnalytics";

const sendContentListToRoomSpy = vi.spyOn(ContentMessages.sharedInstance(), "sendContentListToRoom");

describe("RoomUploadViewModel", () => {
    let client: MockedObject<MatrixClient>;
    let room: MockedObject<Room>;
    let dis: MockedObject<MatrixDispatcher>;
    beforeEach(() => {
        vi.clearAllMocks();
        client = stubClient() as MockedObject<MatrixClient>;
        room = mkStubRoom("!room", undefined, undefined) as MockedObject<Room>;
        dis = {
            dispatch: vi.fn(),
        } as Partial<MatrixDispatcher> as MockedObject<MatrixDispatcher>;
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it.each([true, false])("handles state when room.maySendMessage = %s", (maySendMessage) => {
        room.maySendMessage.mockReturnValue(maySendMessage);
        const vm = new RoomUploadViewModel(
            room,
            client,
            TimelineRenderingType.Room,
            dis,
            undefined,
            undefined,
            () => {},
        );
        tearDownAfterTest(vm);
        expect(vm.getSnapshot().options).toHaveLength(maySendMessage ? 1 : 0);
        room.maySendMessage.mockReturnValue(!maySendMessage);
        room.emit(RoomEvent.CurrentStateUpdated, room, null as any, null as any);
        expect(vm.getSnapshot().options).toHaveLength(maySendMessage ? 0 : 1);
    });

    it("offers a media picker separately from files on phones and keeps the desktop shortcut", () => {
        room.maySendMessage.mockReturnValue(true);
        let mobile = false;
        const query = new EventTarget();
        Object.defineProperty(query, "matches", { get: () => mobile });
        const matchMedia = vi.spyOn(window, "matchMedia").mockReturnValue(query as unknown as MediaQueryList);
        const openFiles = vi.fn();
        const openMedia = vi.fn();
        const vm = new RoomUploadViewModel(
            room,
            client,
            TimelineRenderingType.Room,
            dis,
            undefined,
            undefined,
            openFiles,
            undefined,
            openMedia,
        );
        try {
            expect(matchMedia).toHaveBeenCalledWith(MOBILE_LAYOUT_QUERY);
            expect(vm.getSnapshot().options.map((option) => option.type)).toEqual(["local"]);

            mobile = true;
            query.dispatchEvent(new Event("change"));
            expect(vm.getSnapshot().options).toMatchObject([
                { type: LOCAL_MEDIA_UPLOAD, label: "Photos and videos" },
                { type: "local", label: "Files" },
            ]);
            vm.onUploadOptionSelected(LOCAL_MEDIA_UPLOAD);
            expect(openMedia).toHaveBeenCalledOnce();
            expect(openFiles).not.toHaveBeenCalled();
            vm.onUploadOptionSelected("local");
            expect(openFiles).toHaveBeenCalledOnce();
        } finally {
            vm.dispose();
            matchMedia.mockRestore();
        }
    });

    it("handles custom upload option", async () => {
        const compApi = new ComposerApi(new MatrixDispatcher());
        const replyEv = mkEvent({ type: "fake", content: {}, user: "any", event: true });
        const vm = new RoomUploadViewModel(
            room,
            client,
            TimelineRenderingType.Room,
            dis,
            replyEv,
            {
                rel_type: "any_type",
            },
            () => {},
            compApi,
        );
        tearDownAfterTest(vm);
        const onSelected = vi.fn();
        const icon = { myicon: 5 } as any;
        compApi.addFileUploadOption({
            type: "org.example.test",
            label: "My uploader",
            icon,
            onSelected,
        });
        // The module option must appear exactly once, alongside the built-in local option.
        expect(vm.getSnapshot().options).toEqual([
            expect.objectContaining({ type: "local" }),
            { type: "org.example.test", label: "My uploader", icon },
        ]);
        vm.onUploadOptionSelected("org.example.test");
        expect(onSelected).toHaveBeenCalledWith(
            room.roomId,
            { view: "room" },
            {
                inReplyToEventId: replyEv.getId(),
                relType: "any_type",
            },
        );
    });

    describe("uploads via input", () => {
        it("redirected if guest", async () => {
            client.isGuest.mockReturnValue(true);
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Room,
                dis,
                undefined,
                undefined,
                () => {},
            );
            tearDownAfterTest(vm);
            await vm.initiateViaInputFiles([] as unknown as FileList);
            expect(dis.dispatch).toHaveBeenCalledWith({ action: "require_registration" });
        });
        it("skips empty files", async () => {
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Room,
                dis,
                undefined,
                undefined,
                () => {},
            );
            tearDownAfterTest(vm);
            await vm.initiateViaInputFiles([] as unknown as FileList);
            expect(dis.dispatch).not.toHaveBeenCalled();
        });
        it("uploads with correct context", async () => {
            sendContentListToRoomSpy.mockResolvedValue(undefined);
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Thread,
                dis,
                undefined,
                undefined,
                () => {},
            );
            tearDownAfterTest(vm);
            const replyEvent = mkEvent({ event: true, type: "anything", user: "anyone", content: {} });
            vm.setReplyToEvent(replyEvent);
            const threadRelation: IEventRelation = { key: "foo" };
            vm.setThreadRelation(threadRelation);
            const fileList = [
                {
                    name: "fake.png",
                    size: 1024,
                    type: "image/png",
                },
            ] as unknown as FileList;
            await vm.initiateViaInputFiles(fileList);
            expect(sendContentListToRoomSpy).toHaveBeenCalledWith(
                fileList,
                room.roomId,
                threadRelation,
                replyEvent,
                client,
                TimelineRenderingType.Thread,
            );
        });
    });

    describe("uploads via data transfer", () => {
        it("redirected if guest", async () => {
            client.isGuest.mockReturnValue(true);
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Room,
                dis,
                undefined,
                undefined,
                () => {},
            );
            tearDownAfterTest(vm);
            await vm.initiateViaDataTransfer({} as DataTransfer);
            expect(dis.dispatch).toHaveBeenCalledWith({ action: "require_registration" });
        });
        it("skips empty files", async () => {
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Room,
                dis,
                undefined,
                undefined,
                () => {},
            );
            tearDownAfterTest(vm);
            await vm.initiateViaDataTransfer({ files: [] as unknown as FileList } as DataTransfer);
            expect(dis.dispatch).not.toHaveBeenCalled();
        });
        it("uploads with correct context", async () => {
            sendContentListToRoomSpy.mockResolvedValue(undefined);
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Thread,
                dis,
                undefined,
                undefined,
                () => {},
            );
            tearDownAfterTest(vm);
            const replyEvent = mkEvent({ event: true, type: "anything", user: "anyone", content: {} });
            vm.setReplyToEvent(replyEvent);
            const threadRelation: IEventRelation = { key: "foo" };
            vm.setThreadRelation(threadRelation);
            const files = [
                {
                    name: "fake.png",
                    size: 1024,
                    type: "image/png",
                },
            ] as unknown as FileList;
            await vm.initiateViaDataTransfer({ files } as DataTransfer);
            expect(sendContentListToRoomSpy).toHaveBeenCalledWith(
                files,
                room.roomId,
                threadRelation,
                replyEvent,
                client,
                TimelineRenderingType.Thread,
            );
        });
    });

    describe("RoomUploadContextProvider", () => {
        it("offers separate native controls and sends a photo and a video through the normal upload flow", async () => {
            sendContentListToRoomSpy.mockResolvedValue(undefined);
            const view = render(
                <MatrixClientContext.Provider value={client}>
                    <ScopedRoomContextProvider {...getRoomContext(room, {})}>
                        <RoomUploadContextProvider>
                            <p>Any child</p>
                        </RoomUploadContextProvider>
                    </ScopedRoomContextProvider>
                </MatrixClientContext.Provider>,
            );
            const files = view.getByTestId("room-upload-context-input");
            const media = view.getByTestId("room-upload-context-media-input");
            expect(files).not.toHaveAttribute("accept");
            expect(media).toHaveAttribute("accept", "image/*,video/*");
            expect(media).toHaveAttribute("multiple");
            expect(media).not.toHaveAttribute("capture");
            const selected = [
                new File(["fake image"], "photo.png", { type: "image/png" }),
                new File(["fake video"], "video.mp4", { type: "video/mp4" }),
            ];
            fireEvent.change(media, { target: { files: selected } });
            await waitFor(() => {
                expect(sendContentListToRoomSpy).toHaveBeenCalledWith(
                    selected,
                    room.roomId,
                    undefined,
                    undefined,
                    client,
                    TimelineRenderingType.Room,
                );
            });
        });

        it("uploads when called via module API", async () => {
            sendContentListToRoomSpy.mockResolvedValue(undefined);
            render(
                <MatrixClientContext.Provider value={client}>
                    <ScopedRoomContextProvider {...getRoomContext(room, {})}>
                        <RoomUploadContextProvider>
                            <p>Any child</p>
                        </RoomUploadContextProvider>
                    </ScopedRoomContextProvider>
                </MatrixClientContext.Provider>,
            );
            const files = [
                {
                    name: "fake.png",
                    size: 1024,
                    type: "image/png",
                },
            ] as File[];
            defaultDispatcher.dispatch(
                {
                    action: Action.ComposerFileInsert,
                    files,
                    timelineRenderingType: TimelineRenderingType.Room,
                } satisfies ComposerInsertFilesPayload,
                true,
            );
            expect(sendContentListToRoomSpy).toHaveBeenCalledWith(
                files,
                room.roomId,
                undefined,
                undefined,
                client,
                TimelineRenderingType.Room,
            );
        });
    });

    describe("analytics", () => {
        let trackEvent: ReturnType<typeof vi.spyOn>;

        beforeEach(() => {
            trackEvent = vi.spyOn(PosthogAnalytics.instance, "trackEvent").mockImplementation(() => {});
        });

        afterEach(() => {
            trackEvent.mockRestore();
        });

        function createVm(
            openUploadDialog: () => void,
            replyToEvent?: MatrixEvent,
            threadRelation?: IEventRelation,
            timelineRenderingType = TimelineRenderingType.Room,
        ): RoomUploadViewModel {
            const vm = new RoomUploadViewModel(
                room,
                client,
                timelineRenderingType,
                dis,
                replyToEvent,
                threadRelation,
                openUploadDialog,
            );
            return tearDownAfterTest(vm);
        }

        it("tracks AttachmentOpen and invokes the upload function when 'local' is selected", () => {
            const openUploadDialog = vi.fn();
            const vm = createVm(openUploadDialog);
            vm.onUploadOptionSelected("local");

            expect(trackEvent).toHaveBeenCalledWith({
                eventName: "AttachmentOpen",
                isReply: false,
                inThread: false,
                kind: "local",
            });
            expect(openUploadDialog).toHaveBeenCalled();
        });

        it("marks the attachment as a reply and in-thread when applicable", () => {
            const replyToEvent = mkEvent({ event: true, type: "anything", user: "anyone", content: {} });
            const vm = createVm(vi.fn(), replyToEvent, { rel_type: "m.thread" });

            vm.onUploadOptionSelected("local");

            expect(trackEvent).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventName: "AttachmentOpen",
                    isReply: true,
                    inThread: true,
                }),
            );
        });

        it("throws for unknown upload types and does not track anything", () => {
            const vm = createVm(vi.fn());
            expect(() => vm.onUploadOptionSelected("unknown-module-type")).toThrow();
            expect(trackEvent).not.toHaveBeenCalled();
        });

        it("throws when the timeline rendering type is not Room or Thread", () => {
            const vm = createVm(vi.fn(), undefined, undefined, TimelineRenderingType.File);
            expect(() => vm.onUploadOptionSelected("local")).toThrow("TimelineRenderingType must be Room or Thread");
            expect(trackEvent).not.toHaveBeenCalled();
        });
    });
});
