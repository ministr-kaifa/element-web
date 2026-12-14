/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// Keep the original account in place. In particular, never copy or rename an existing Rust store.
const MAIN = "default";
const PREFIX = "element-web:profile:";
const ACTIVE = "element-web:selected-profile";
let active: AccountProfiles | undefined;

/** A profile identifier is a local storage namespace, never a Matrix credential or a URL parameter. */
export function isProfileId(id: unknown): id is string {
    return typeof id === "string" && (id === MAIN || /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id));
}

/** The document keeps its original namespace even if another tab changes the next-start preference. */
export function currentProfileId(): string {
    return active?.id ?? MAIN;
}

/** Shared by the page, the authenticated-media worker and the SDK store health checks. */
export function profileDatabase(name: string, id = currentProfileId()): string {
    if (!isProfileId(id)) throw new Error("Invalid account profile");
    return id === MAIN ? name : name + ":" + id;
}

/** Supply the SDK default for the original device, and a distinct Rust/meta prefix for every additional one. */
export function cryptoDatabasePrefix(): string | undefined {
    return currentProfileId() === MAIN ? undefined : profileDatabase("matrix-js-sdk");
}

// The original profile retains Element's existing keys. Unknown names still get a prefix even for the first
// profile: a login or logout must never clear unrelated applications hosted on the same origin.
function legacyKey(name: string): boolean {
    return (
        /^(mx_|mxjssdk_memory_filter_|react_sdk_session_lock_|widget_.*_approved_caps$)/.test(name) ||
        name === "notifications_hidden" ||
        name === "force_verification_on_at_login" ||
        name === "skip_mobile_redirect"
    );
}

function storageKey(id: string, name: string): string {
    return id === MAIN && legacyKey(name) ? name : PREFIX + id + ":" + name;
}

function localKey(id: string, key: string): string | undefined {
    if (id === MAIN && legacyKey(key)) return key;
    const prefix = PREFIX + id + ":";
    return key.startsWith(prefix) ? key.slice(prefix.length) : undefined;
}

/** A storage event contains the actual browser key; ignore other accounts' locks and settings. */
export function profileEventKey(key: string | null): string | null | undefined {
    return active && key !== null ? localKey(active.id, key) : key;
}

/**
 * Element, the JS SDK and the login flows all capture Web Storage at different points during startup.
 * Bind them once, before importing the application. Do not patch Storage.prototype or change the storage
 * used by other windows, including same-origin widget frames. This is data separation, not a new origin.
 */
function storageView(raw: Storage, id: string): Storage {
    let cachedKeys: string[] | undefined;
    const keys = (): string[] => {
        if (!cachedKeys) {
            cachedKeys = Object.keys(raw)
                .map((key) => localKey(id, key))
                .filter((k) => k !== undefined);
            // Calls such as the draft cleaner loop over length and key(i) in the same turn.
            queueMicrotask(() => {
                cachedKeys = undefined;
            });
        }
        return cachedKeys;
    };

    const view: Storage = {
        get length() {
            return keys().length;
        },
        key: (index) => keys()[index] ?? null,
        getItem: (key) => raw.getItem(storageKey(id, String(key))),
        setItem: (key, value) => {
            raw.setItem(storageKey(id, String(key)), value);
            cachedKeys = undefined;
        },
        removeItem: (key) => {
            raw.removeItem(storageKey(id, String(key)));
            cachedKeys = undefined;
        },
        clear: () => {
            for (const key of keys()) view.removeItem(key);
        },
    };

    // Preserve bracket access and Object.keys(storage), used by the SDK and the settings store.
    return new Proxy(view, {
        ownKeys: keys,
        getOwnPropertyDescriptor: (target, key) => {
            if (typeof key === "string" && view.getItem(key) !== null) {
                return { enumerable: true, configurable: true, writable: true, value: view.getItem(key) };
            }
            return Reflect.getOwnPropertyDescriptor(target, key);
        },
        get: (target, key) =>
            typeof key === "string" && !(key in target) ? (view.getItem(key) ?? undefined) : Reflect.get(target, key),
        has: (target, key) => key in target || (typeof key === "string" && view.getItem(key) !== null),
        set: (_, key, value) => {
            view.setItem(String(key), value);
            return true;
        },
        deleteProperty: (_, key) => {
            view.removeItem(String(key));
            return true;
        },
    });
}

/** Only the local selector and a display label are ever exposed to the UI. */
export interface SavedAccount {
    id: string;
    userId: string;
}

/** Browser account selection. Switching reloads the document, never signs out or re-uses a running crypto client. */
export class AccountProfiles {
    public readonly id: string;
    public readonly localStorage: Storage;
    public readonly sessionStorage: Storage;
    private readonly origin: Storage;
    private readonly tab: Storage;

    public constructor(origin: Storage, tab: Storage) {
        this.origin = origin;
        this.tab = tab;
        const inTab = tab.getItem(ACTIVE);
        const preferred = origin.getItem(ACTIVE);
        // Keep a pending login in this tab across OAuth redirects, but don't open it in a new tab.
        this.id = isProfileId(inTab)
            ? inTab
            : isProfileId(preferred) && this.account(preferred)
              ? preferred
              : this.account(MAIN)
                ? MAIN
                : (this.others()[0]?.id ?? MAIN);
        tab.setItem(ACTIVE, this.id);
        this.localStorage = storageView(origin, this.id);
        this.sessionStorage = storageView(tab, this.id);
    }

    private account(id: string): SavedAccount | undefined {
        const get = (name: string): string | null => this.origin.getItem(storageKey(id, name));
        const userId = get("mx_user_id");
        if (!userId || get("mx_is_guest") === "true" || !get("mx_hs_url")) return;
        return { id, userId };
    }

    /** Derive the list from existing session metadata, not a second registry of tokens or identities. */
    public others(): SavedAccount[] {
        const ids = new Set([MAIN]);
        for (const key of Object.keys(this.origin)) {
            if (!key.startsWith(PREFIX) || !key.endsWith(":mx_user_id")) continue;
            const id = key.slice(PREFIX.length, -":mx_user_id".length);
            if (isProfileId(id)) ids.add(id);
        }
        return [...ids]
            .filter((id) => id !== this.id)
            .map((id) => this.account(id))
            .filter((a) => a !== undefined);
    }

    /** Do not change the default on an abandoned login, a guest session or an idle tab's token refresh. */
    public remember(): void {
        if (this.account(this.id)) this.origin.setItem(ACTIVE, this.id);
    }

    /** Prepare the next page, leaving this page and its unload handlers bound to their original account. */
    public select(id?: string): void {
        const next = id ?? crypto.randomUUID();
        if (!isProfileId(next) || (id !== undefined && !this.account(id))) throw new Error("Unknown account");
        this.tab.setItem(ACTIVE, next);
        this.tab.removeItem(storageKey(next, "mx_screen_after_login"));
        if (id !== undefined) this.origin.setItem(ACTIVE, next);
    }
}

/** Install only in the main web app. Desktop has its own profiles and native key storage. */
export function enableBrowserProfiles(): void {
    if (active || window.electron) return;
    const profiles = new AccountProfiles(window.localStorage, window.sessionStorage);
    Object.defineProperties(window, {
        localStorage: { configurable: true, value: profiles.localStorage },
        sessionStorage: { configurable: true, value: profiles.sessionStorage },
    });
    active = profiles;
}

/** Undefined outside the web client. */
export function accountProfiles(): AccountProfiles | undefined {
    return active;
}

/** Start the ordinary login flow in a new profile, or restore a selected session and its own last room. */
export function switchAccount(id?: string): void {
    if (!active) return;
    active.select(id);
    // A hash-only navigation wouldn't end the old MatrixClient. Reload, without carrying forward a room,
    // a login token, a pending OAuth callback or other parameters from the old account.
    window.history.replaceState(null, "", window.location.pathname + (id === undefined ? "#/login" : ""));
    window.location.reload();
}
