/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import { vi, describe, it, expect } from "vitest";

import { tearDownAfterTest } from "test-utils/teardown";
import { DisambiguatedProfileViewModel } from "./DisambiguatedProfileViewModel";

describe("DisambiguatedProfileViewModel", () => {
    const member = {
        userId: "@alice:example.org",
        roomId: "!room:example.org",
        rawDisplayName: "Alice",
        disambiguate: true,
    };
    const nonDisambiguatedMember = {
        ...member,
        disambiguate: false,
    };

    it("should return the snapshot from props", () => {
        const vm = new DisambiguatedProfileViewModel({
            member,
            fallbackName: "Fallback",
            colored: true,
            emphasizeDisplayName: true,
            withTooltip: true,
        });
        tearDownAfterTest(vm);

        expect(vm.getSnapshot()).toEqual({
            displayName: "Alice",
            colorClass: "mx_Username_color5",
            displayIdentifier: "@alice:example.org",
            title: "Alice (@alice:example.org)",
            emphasizeDisplayName: true,
        });
    });

    it("colors the visible nickname independently of the Matrix ID and updates it on rename", () => {
        const vm = new DisambiguatedProfileViewModel({ member, fallbackName: member.userId, colored: true });
        tearDownAfterTest(vm);
        const initialColor = vm.getSnapshot().colorClass;

        const otherMember = { ...member, userId: "@bob:example.org" };
        vm.setMember(otherMember.userId, otherMember);
        expect(vm.getSnapshot()).toMatchObject({ colorClass: initialColor, displayIdentifier: otherMember.userId });

        vm.setMember(otherMember.userId, { ...otherMember, rawDisplayName: "Алиса" });
        expect(vm.getSnapshot()).toMatchObject({ displayName: "Алиса", colorClass: "mx_Username_color1" });
    });

    it("colors the displayed fallback even without a member, but not an empty name", () => {
        const vm = new DisambiguatedProfileViewModel({ fallbackName: member.userId, colored: true });
        tearDownAfterTest(vm);
        expect(vm.getSnapshot().colorClass).toBe("mx_Username_color3");

        vm.setMember(member.userId, { ...member, rawDisplayName: "" });
        expect(vm.getSnapshot().colorClass).toBe("mx_Username_color3");

        vm.setMember("");
        expect(vm.getSnapshot().colorClass).toBeUndefined();
    });

    it("should default member fields when member is null", () => {
        const vm = new DisambiguatedProfileViewModel({
            member: null,
            fallbackName: "Fallback",
        });
        tearDownAfterTest(vm);

        expect(vm.getSnapshot()).toMatchObject({
            displayName: "Fallback",
            colorClass: undefined,
            displayIdentifier: undefined,
            title: undefined,
            emphasizeDisplayName: undefined,
        });
    });

    it("should delegate onClick without emitting a snapshot update", () => {
        const onClick = vi.fn();
        const vm = new DisambiguatedProfileViewModel({
            member,
            fallbackName: "Fallback",
            onClick,
        });
        tearDownAfterTest(vm);
        const prevSnapshot = vm.getSnapshot();
        const subscriber = vi.fn();

        vm.subscribe(subscriber);
        vm.onClick?.({} as never);

        expect(onClick).toHaveBeenCalledTimes(1);
        expect(subscriber).not.toHaveBeenCalled();
        expect(vm.getSnapshot()).toBe(prevSnapshot);
    });

    it("should keep onClick bound when extracted as a callback", () => {
        const onClick = vi.fn();
        const vm = new DisambiguatedProfileViewModel({
            member,
            fallbackName: "Fallback",
            onClick,
        });
        tearDownAfterTest(vm);

        const clickHandler = vm.onClick;

        expect(() => clickHandler?.({} as never)).not.toThrow();
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("should emit snapshot update when fallbackName changes", () => {
        const vm = new DisambiguatedProfileViewModel({
            member: null,
            fallbackName: "Fallback",
        });
        tearDownAfterTest(vm);
        const subscriber = vi.fn();

        vm.subscribe(subscriber);
        vm.setMember("Updated");

        expect(subscriber).toHaveBeenCalledTimes(1);
        expect(vm.getSnapshot().displayName).toBe("Updated");
    });

    it("should emit snapshot update when setMember is called even if fallbackName is unchanged", () => {
        const vm = new DisambiguatedProfileViewModel({
            member: null,
            fallbackName: "Fallback",
        });
        tearDownAfterTest(vm);
        const subscriber = vi.fn();

        vm.subscribe(subscriber);
        vm.setMember("Fallback");

        expect(subscriber).toHaveBeenCalledTimes(1);
    });

    it("should compute tooltip title from constructor props when withTooltip is true", () => {
        const vm = new DisambiguatedProfileViewModel({
            member,
            fallbackName: "Fallback",
            withTooltip: true,
        });
        tearDownAfterTest(vm);

        expect(vm.getSnapshot().title).toBe("Alice (@alice:example.org)");
    });

    it("should compute tooltip title even when disambiguation is not needed", () => {
        const vm = new DisambiguatedProfileViewModel({
            member: nonDisambiguatedMember,
            fallbackName: "Fallback",
            withTooltip: true,
        });
        tearDownAfterTest(vm);

        expect(vm.getSnapshot().title).toBe("Alice (@alice:example.org)");
    });

    it("should emit snapshot update when member changes via setMember", () => {
        const vm = new DisambiguatedProfileViewModel({
            member: null,
            fallbackName: "Fallback",
        });
        tearDownAfterTest(vm);
        const subscriber = vi.fn();

        vm.subscribe(subscriber);
        vm.setMember("Fallback", member);

        expect(subscriber).toHaveBeenCalledTimes(1);
        expect(vm.getSnapshot().displayName).toBe("Alice");
    });

    it("should emit snapshot update when setMember is called with unchanged member", () => {
        const vm = new DisambiguatedProfileViewModel({
            member,
            fallbackName: "Fallback",
        });
        tearDownAfterTest(vm);
        const subscriber = vi.fn();

        vm.subscribe(subscriber);
        vm.setMember("Fallback", member);

        expect(subscriber).toHaveBeenCalledTimes(1);
    });
});
