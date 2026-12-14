/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { useEffect, useRef, useState } from "react";

import type { MediaPickerPack, MediaPickerProvider, MediaPickerResult } from "./MediaPickerProvider";

interface Request {
    query: string;
    pack?: MediaPickerPack;
    cursor?: string;
    delayed?: boolean;
}

interface Catalogue {
    request?: Request;
    page?: MediaPickerResult;
    pending: boolean;
    failure?: { retrySeconds?: number };
    clear: () => void;
    search: (value: string, delayed?: boolean) => void;
    open: (pack: MediaPickerPack) => void;
    retry: () => void;
    more: () => void;
}

function mergeById<T extends { id: string }>(previous: readonly T[], next: readonly T[]): T[] {
    return [...new Map([...previous, ...next].map((item) => [item.id, item])).values()];
}

/** Only an explicit browse, pack selection, or non-blank user query starts a request. */
export function useMediaCatalogue(provider: MediaPickerProvider): Catalogue {
    const [request, setRequest] = useState<Request>();
    const started = useRef<Request>(undefined);
    const [page, setPage] = useState<MediaPickerResult>();
    const [pending, setPending] = useState(false);
    const [failure, setFailure] = useState<{ retrySeconds?: number }>();

    const run = (next?: Request): void => {
        setFailure(undefined);
        if (!next?.cursor) setPage(undefined);
        setPending(Boolean(next));
        setRequest(next);
    };

    useEffect(() => {
        if (!request) return;
        const controller = new AbortController();
        const { signal } = controller;

        async function fetchPage({ pack, query, cursor }: Request): Promise<void> {
            try {
                const result =
                    pack && provider.loadPack
                        ? await provider.loadPack(pack, signal, cursor)
                        : await provider.search(query, signal, cursor);
                if (signal.aborted) return;
                setPage((previous) => ({
                    items: mergeById(cursor ? (previous?.items ?? []) : [], result.items),
                    packs: mergeById(cursor ? (previous?.packs ?? []) : [], result.packs ?? []),
                    nextCursor: result.nextCursor === cursor ? undefined : result.nextCursor,
                }));
            } catch (error) {
                if (signal.aborted) return;
                const delay = error && typeof error === "object" && "retryAfterMs" in error ? error.retryAfterMs : null;
                setFailure({
                    retrySeconds: typeof delay === "number" && delay > 0 ? Math.ceil(delay / 1000) : undefined,
                });
            } finally {
                if (!signal.aborted) setPending(false);
            }
        }

        const timer = window.setTimeout(
            () => {
                started.current = request;
                void fetchPage(request);
            },
            request.delayed ? 450 : 0,
        );
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [provider, request]);

    return {
        request,
        page,
        pending,
        failure,
        clear: (): void => run(),
        search: (value: string, delayed = false): void => {
            const query = value.trim();
            if (!query && (delayed || !provider.canBrowse)) return run();
            if (
                request?.query === query &&
                !request.pack &&
                (delayed || !request.delayed || started.current === request)
            )
                return;
            run({ query, delayed });
        },
        open: (pack: MediaPickerPack): void => run({ pack, query: "" }),
        retry: (): void => {
            if (request) run({ ...request, delayed: false });
        },
        more: (): void => {
            if (request && page?.nextCursor && !pending) run({ ...request, cursor: page.nextCursor, delayed: false });
        },
    };
}
