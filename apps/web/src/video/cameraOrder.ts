/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

const CAMERA_ORDER_KEY = "mx_video_circle_camera_order";

/** A physical camera exposed by the browser. Only explicitly selected cameras can switch during a pinch. */
export interface CameraChoice {
    deviceId: string;
    label: string;
    enabled: boolean;
}

/** Preserve the selected order, skip disconnected cameras and leave newly discovered ones unchecked. */
export function cameraChoices(devices: MediaDeviceInfo[]): CameraChoice[] {
    const available = new Map<string, CameraChoice>();
    for (const { kind, deviceId, label } of devices) {
        if (kind === "videoinput" && deviceId && deviceId !== "default") {
            available.set(deviceId, { deviceId, label, enabled: false });
        }
    }

    const ordered: CameraChoice[] = [];
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(CAMERA_ORDER_KEY) ?? "[]");
        if (Array.isArray(saved)) {
            for (const entry of saved) {
                const camera = available.get(entry?.deviceId);
                if (!camera) continue;
                ordered.push({ ...camera, enabled: entry.enabled === true });
                available.delete(camera.deviceId);
            }
        }
    } catch {
        // Storage can be disabled or corrupt. Native zoom still works without a saved order.
    }
    return [...ordered, ...available.values()];
}

/** Persist only opaque device IDs and selection in this profile, never camera names or Matrix account data. */
export function saveCameraOrder(cameras: CameraChoice[]): boolean {
    try {
        const entries = cameras.map(({ deviceId, enabled }) => ({ deviceId, enabled }));
        localStorage.setItem(CAMERA_ORDER_KEY, JSON.stringify(entries));
        return true;
    } catch {
        return false;
    }
}
