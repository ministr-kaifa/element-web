/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, beforeEach } from "vitest";

import { AccountProfiles, isProfileId, profileDatabase } from "./accountProfiles";

function save(profile: AccountProfiles, user: string): void {
    profile.localStorage.setItem("mx_hs_url", "https://example.test");
    profile.localStorage.setItem("mx_user_id", user);
    profile.localStorage.setItem("mx_device_id", user + "-device");
    profile.localStorage.setItem("mx_has_access_token", "true");
    profile.remember();
}

describe("browser account profiles", () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
    });

    it("keeps an existing device, settings and its original Rust and pickle stores in place", () => {
        localStorage.setItem("mx_user_id", "@a:test");
        localStorage.setItem("mx_hs_url", "https://example.test");
        localStorage.setItem("mx_device_id", "old");
        localStorage.setItem("mx_local_settings", "settings");
        const profile = new AccountProfiles(localStorage, sessionStorage);
        expect(profile.localStorage.getItem("mx_device_id")).toBe("old");
        expect(profile.localStorage.getItem("mx_local_settings")).toBe("settings");
        for (const name of ["matrix-react-sdk", "riot-web-sync", "matrix-js-sdk"]) {
            expect(profileDatabase(name, profile.id)).toBe(name);
        }
    });

    it("keeps credentials, drafts, OAuth, storage enumeration, locks and clear() isolated in both directions", () => {
        localStorage.setItem("bazagon:matrix-widgets:v2:session", "untouched");
        const a = new AccountProfiles(localStorage, sessionStorage);
        save(a, "@a:test");
        a.localStorage.setItem("react_sdk_session_lock_ping", "first");
        a.localStorage.setItem("mx_pending_events_room", "first");
        a.localStorage.setItem("draft", "first");
        a.sessionStorage.setItem("mx_oauth_state", "first");
        a.select();

        const b = new AccountProfiles(localStorage, sessionStorage);
        expect(b.localStorage.length).toBe(0);
        expect(b.localStorage.key(0)).toBeNull();
        expect(b.localStorage.getItem("mx_user_id")).toBeNull();
        expect(b.localStorage.getItem("react_sdk_session_lock_ping")).toBeNull();
        expect(b.localStorage.getItem("mx_pending_events_room")).toBeNull();
        expect(b.sessionStorage.getItem("mx_oauth_state")).toBeNull();
        b.sessionStorage.setItem("mx_oauth_state", "other");
        expect(new AccountProfiles(localStorage, sessionStorage).sessionStorage.getItem("mx_oauth_state")).toBe(
            "other",
        );
        b.localStorage["draft"] = "second";
        expect(b.localStorage.key(0)).toBe("draft");
        expect(b.localStorage.length).toBe(1);
        expect(Object.keys(b.localStorage)).toEqual(["draft"]);
        expect("draft" in b.localStorage).toBe(true);
        delete b.localStorage["draft"];
        expect(b.localStorage.length).toBe(0);
        b.localStorage.clear();
        b.sessionStorage.clear();
        save(b, "@b:test");
        expect(b.others()).toEqual([{ id: a.id, userId: "@a:test" }]);
        expect(a.others()).toEqual([{ id: b.id, userId: "@b:test" }]);
        expect(a.localStorage["draft"]).toBe("first");
        expect(a.localStorage.getItem("react_sdk_session_lock_ping")).toBe("first");
        expect(a.sessionStorage.getItem("mx_oauth_state")).toBe("first");
        for (const name of ["matrix-react-sdk", "riot-web-sync", "matrix-js-sdk"]) {
            expect(profileDatabase(name, b.id)).not.toBe(profileDatabase(name, a.id));
        }
        b.select(a.id);
        const firstAgain = new AccountProfiles(localStorage, sessionStorage);
        expect(firstAgain.localStorage.getItem("mx_user_id")).toBe("@a:test");
        firstAgain.localStorage.clear();
        firstAgain.sessionStorage.clear();
        expect(b.localStorage.getItem("mx_user_id")).toBe("@b:test");
        expect(b.others()).toEqual([]);
        expect(localStorage.getItem("bazagon:matrix-widgets:v2:session")).toBe("untouched");
    });

    it("remembers a completed login for new tabs, but not a cancelled one or a guest", () => {
        const a = new AccountProfiles(localStorage, sessionStorage);
        save(a, "@a:test");
        a.select();
        const b = new AccountProfiles(localStorage, sessionStorage);
        sessionStorage.clear();
        expect(new AccountProfiles(localStorage, sessionStorage).id).toBe(a.id);
        b.localStorage.setItem("mx_is_guest", "true");
        save(b, "@guest:test");
        expect(a.others()).toEqual([]);
        sessionStorage.clear();
        expect(new AccountProfiles(localStorage, sessionStorage).id).toBe(a.id);
        b.localStorage.clear();
        save(b, "@b:test");
        sessionStorage.clear();
        expect(new AccountProfiles(localStorage, sessionStorage).id).toBe(b.id);
        expect(a.localStorage.getItem("mx_user_id")).toBe("@a:test");
        b.localStorage.clear();
        sessionStorage.clear();
        expect(new AccountProfiles(localStorage, sessionStorage).id).toBe(a.id);
    });

    it("does not interpret a URL, a Matrix ID or an arbitrary namespace as a profile", () => {
        const a = new AccountProfiles(localStorage, sessionStorage);
        for (const value of ["", "@a:test", "../default", "x:mx_user_id", "https://example.test"]) {
            expect(isProfileId(value)).toBe(false);
            expect(() => profileDatabase("test", value)).toThrow();
            expect(() => a.select(value)).toThrow();
        }
        expect(() => a.select(crypto.randomUUID())).toThrow();
    });
});
