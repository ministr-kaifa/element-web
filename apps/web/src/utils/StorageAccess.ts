/*
Copyright 2024 New Vector Ltd.
Copyright 2019-2021 , 2024 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { currentProfileId, profileDatabase } from "./accountProfiles";

/**
 * Retrieves the IndexedDB factory object.
 *
 * @returns {IDBFactory | undefined} The IndexedDB factory object if available, or undefined if it is not supported.
 */
export function getIDBFactory(): IDBFactory | undefined {
    // IndexedDB loading is lazy for easier testing.

    // just *accessing* _indexedDB throws an exception in firefox with
    // indexeddb disabled.
    try {
        // `self` is preferred for service workers, which access this file's functions.
        // We check `self` first because `window` returns something which doesn't work for service workers.
        // Note: `self?.indexedDB ?? window.indexedDB` breaks in service workers for unknown reasons.
        return self?.indexedDB ? self.indexedDB : window.indexedDB;
    } catch {}
}

// A shared service worker may be authenticating media for two tabs at once. Never use a mutable
// "current database" in the worker: resolve and retain the handle for the individual request.
const databases = new Map<string, Promise<IDBDatabase>>();

function openDatabase(profileId: string): Promise<IDBDatabase> {
    const name = profileDatabase("matrix-react-sdk", profileId);
    const existing = databases.get(name);
    if (existing) return existing;
    const pending = new Promise<IDBDatabase>((resolve, reject) => {
        const factory = getIDBFactory();
        if (!factory) throw new Error("IndexedDB not available");
        const request = factory.open(name, 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = (): void => {
            const db = request.result;
            db.onversionchange = () => {
                databases.delete(name);
                db.close();
            };
            db.onclose = () => databases.delete(name);
            resolve(db);
        };
        request.onupgradeneeded = (): void => {
            const db = request.result;
            db.createObjectStore("pickleKey");
            db.createObjectStore("account");
        };
    });
    databases.set(name, pending);
    pending.catch(() => databases.delete(name));
    return pending;
}

async function idbTransaction(
    table: string,
    mode: IDBTransactionMode,
    fn: (objectStore: IDBObjectStore) => IDBRequest,
    profileId = currentProfileId(),
): Promise<any> {
    const idb = await openDatabase(profileId);
    return new Promise((resolve, reject) => {
        // Strict durability: this database holds the pickle key, whose loss
        // makes the crypto store unreadable. Chromium's default (relaxed)
        // durability does not flush on commit, so an unclean shutdown can lose
        // a committed write (https://github.com/element-hq/element-web/issues/27969).
        const txn = idb.transaction([table], mode, { durability: "strict" });
        txn.onerror = reject;

        const objectStore = txn.objectStore(table);
        const request = fn(objectStore);
        request.onerror = reject;
        request.onsuccess = (): void => {
            resolve(request.result);
        };
    });
}

/**
 * Loads an item from an IndexedDB table within the underlying `matrix-react-sdk` database.
 *
 * If IndexedDB access is not supported in the environment, an error is thrown.
 *
 * @param {string} table The name of the object store in IndexedDB.
 * @param {string | string[]} key The key where the data is stored.
 * @param profileId Optional originating tab profile for service worker requests.
 * @returns {Promise<any>} A promise that resolves with the retrieved item from the table.
 */
export async function idbLoad(table: string, key: string | string[], profileId?: string): Promise<any> {
    return idbTransaction(table, "readonly", (objectStore) => objectStore.get(key), profileId);
}

/**
 * Saves data to an IndexedDB table within the underlying `matrix-react-sdk` database.
 *
 * If IndexedDB access is not supported in the environment, an error is thrown.
 *
 * @param {string} table The name of the object store in the IndexedDB.
 * @param {string|string[]} key The key to use for storing the data.
 * @param {*} data The data to be saved.
 * @returns {Promise<void>} A promise that resolves when the data is saved successfully.
 */
export async function idbSave(table: string, key: string | string[], data: any): Promise<void> {
    return idbTransaction(table, "readwrite", (objectStore) => objectStore.put(data, key));
}

/**
 * Deletes a record from an IndexedDB table within the underlying `matrix-react-sdk` database.
 *
 * If IndexedDB access is not supported in the environment, an error is thrown.
 *
 * @param {string} table The name of the object store where the record is stored.
 * @param {string|string[]} key The key of the record to be deleted.
 * @returns {Promise<void>} A Promise that resolves when the record(s) have been successfully deleted.
 */
export async function idbDelete(table: string, key: string | string[]): Promise<void> {
    return idbTransaction(table, "readwrite", (objectStore) => objectStore.delete(key));
}

/**
 * Clears all records from an IndexedDB table within the underlying `matrix-react-sdk` database.
 *
 * If IndexedDB access is not supported in the environment, an error is thrown.
 *
 * @param {string} table The name of the object store where the records are stored.
 * @returns {Promise<void>} A Promise that resolves when the record(s) have been successfully deleted.
 */
export async function idbClear(table: string): Promise<void> {
    return idbTransaction(table, "readwrite", (objectStore) => objectStore.clear());
}
