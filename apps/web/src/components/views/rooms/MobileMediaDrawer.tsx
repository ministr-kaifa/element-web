/*
Copyright 2026 ministr-kaifa contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
    ArrowLeftIcon,
    AudioIcon,
    CheckIcon,
    CloseIcon,
    FavouriteIcon,
    FavouriteSolidIcon,
    HistoryIcon,
    PlusIcon,
    ReactionIcon,
    SearchIcon,
    StickerIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../../languageHandler";
import { EmojiPickerWithRecents } from "../../../emojipicker/EmojiPickerWithRecents";
import {
    loadMediaLibrary,
    saveMediaLibrary,
    updateMediaLibrary,
    type MediaPickerLibrary,
} from "../../../media/MediaPickerLibrary";
import { useMediaCatalogue } from "../../../media/useMediaCatalogue";
import type {
    MediaPickerId,
    MediaPickerItem,
    MediaPickerPack,
    MediaPickerProvider,
} from "../../../media/MediaPickerProvider";

interface CommonProps {
    accountId: string;
    providers: readonly MediaPickerProvider[];
    onClose: () => void;
}

type DrawerProps = CommonProps &
    (
        | { mode?: "composer"; initialTab?: MediaPickerId; addEmoji: (unicode: string) => boolean }
        | { mode: "reaction"; onReaction: (item: MediaPickerItem) => Promise<void> }
    );

function tabLabel(id: MediaPickerId): string {
    if (id === "emoji") return _t("common|emoji");
    if (id === "stickers") return _t("media_picker|stickers");
    return "MemeAlerts";
}

function placeholder(id: MediaPickerId): string {
    if (id === "emoji") return _t("media_picker|emoji_search");
    if (id === "stickers") return _t("media_picker|sticker_search");
    return _t("media_picker|meme_search");
}

function Thumbnail({ entry, audio }: { entry: MediaPickerPack; audio?: boolean }): JSX.Element {
    const [failed, setFailed] = useState(false);
    return entry.previewUrl && !failed ? (
        <img
            src={entry.previewUrl}
            referrerPolicy="no-referrer"
            crossOrigin="anonymous"
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailed(true)}
        />
    ) : audio ? (
        <AudioIcon />
    ) : (
        <StickerIcon />
    );
}

function Grid({
    items,
    choose,
    favouriteIds,
    isMemes,
}: {
    items: readonly MediaPickerItem[];
    choose: (item: MediaPickerItem) => void;
    favouriteIds: Set<string>;
    isMemes: boolean;
}): JSX.Element {
    return (
        <div className="mx_MediaDrawer_grid">
            {items.map((item) => (
                <button key={item.id} type="button" aria-label={item.title} onClick={() => choose(item)}>
                    <Thumbnail entry={item} audio={isMemes} />
                    {favouriteIds.has(item.id) && <FavouriteSolidIcon className="mx_MediaDrawer_badge" />}
                    {(isMemes || !item.previewUrl) && <span>{item.title}</span>}
                </button>
            ))}
        </div>
    );
}

function Preview({ item }: { item: MediaPickerItem }): JSX.Element {
    const audio = item.audioUrl ?? (item.mimeType?.startsWith("audio/") ? item.mediaUrl : undefined);
    const video = item.mimeType?.startsWith("video/") ? item.mediaUrl : undefined;
    return (
        <div className="mx_MediaDrawer_preview">
            {video ? (
                <video
                    src={video}
                    crossOrigin="anonymous"
                    poster={item.previewUrl}
                    playsInline
                    controls
                    preload="none"
                    aria-label={item.title}
                />
            ) : (
                <Thumbnail entry={item} audio={Boolean(audio)} />
            )}
            {audio && <audio src={audio} crossOrigin="anonymous" controls preload="none" aria-label={item.title} />}
        </div>
    );
}

interface CatalogueProps {
    provider: MediaPickerProvider;
    accountId: string;
    onClose: () => void;
    onReaction?: (item: MediaPickerItem) => Promise<void>;
    onUnicode?: () => void;
}

function Catalogue({ provider, accountId, onClose, onReaction, onUnicode }: CatalogueProps): JSX.Element {
    const [library, setLibrary] = useState(() => loadMediaLibrary(accountId, provider));
    const [saveFailed, setSaveFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [channel, setChannel] = useState(() => provider.getChannel?.() ?? "");
    const [editingChannel, setEditingChannel] = useState(false);
    const [channelInput, setChannelInput] = useState(channel);
    const [invalidChannel, setInvalidChannel] = useState(false);
    const needsChannel = Boolean(provider.setChannel) && !channel;
    const showChannelForm = needsChannel || editingChannel;
    const [searchOpen, setSearchOpen] = useState(!library.favourites.length && !library.recent.length);
    const [selected, setSelected] = useState<MediaPickerItem>();
    const [sending, setSending] = useState(false);
    const [sendFailed, setSendFailed] = useState(false);
    const [section, setSection] = useState<"favourites" | "recent">();
    const catalogue = useMediaCatalogue(provider);
    const { request, page, pending, failure } = catalogue;
    const pack = request?.pack;
    const favouriteIds = new Set(library.favourites.map(({ id }) => id));
    const packIds = new Set(library.packs.map(({ id }) => id));
    const body = useRef<HTMLDivElement>(null);
    const previewOffset = useRef(0);
    const search = useRef<HTMLInputElement>(null);
    const alive = useRef(false);
    const inFlight = useRef(false);

    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    useLayoutEffect(() => {
        if (body.current && !selected) {
            body.current.scrollTop = previewOffset.current;
            previewOffset.current = 0;
        }
    }, [selected]);

    useLayoutEffect(() => {
        if (body.current) body.current.scrollTop = 0;
    }, [request?.query, pack?.id, section]);

    function update(next: MediaPickerLibrary): void {
        if (section && !next[section].length) setSection(undefined);
        setLibrary(next);
        setSaveFailed(!saveMediaLibrary(accountId, provider, next));
    }

    function choose(item?: MediaPickerItem): void {
        if (item) previewOffset.current = body.current?.scrollTop ?? 0;
        setSelected(item);
        setSendFailed(false);
    }

    async function send(item: MediaPickerItem): Promise<void> {
        if (inFlight.current) return;
        inFlight.current = true;
        setSending(true);
        setSendFailed(false);
        try {
            if (onReaction) await onReaction(item);
            else await provider.send(item);
            const current = alive.current ? library : loadMediaLibrary(accountId, provider);
            saveMediaLibrary(accountId, provider, updateMediaLibrary(current, "recent", item));
            if (alive.current) onClose();
        } catch {
            if (alive.current) setSendFailed(true);
        } finally {
            inFlight.current = false;
            if (alive.current) setSending(false);
        }
    }

    function showSection(next?: "favourites" | "recent"): void {
        setSection(section === next ? undefined : next);
        catalogue.clear();
        setQuery("");
        setSearchOpen(false);
    }

    function back(): void {
        if (sending) return;
        if (selected) return choose();
        if (editingChannel) {
            setEditingChannel(false);
            setChannelInput(channel);
            setInvalidChannel(false);
            return;
        }
        if (pack && query.trim()) {
            catalogue.search(query);
            return;
        }
        showSection();
    }

    function togglePack(entry: MediaPickerPack): JSX.Element {
        const saved = packIds.has(entry.id);
        const label = saved ? _t("media_picker|remove_pack") : _t("media_picker|add_pack");
        return (
            <button
                type="button"
                aria-pressed={saved}
                aria-label={label + ": " + entry.title}
                onClick={() => update(updateMediaLibrary(library, "packs", entry))}
            >
                {saved ? <CheckIcon /> : <PlusIcon />}
            </button>
        );
    }

    function grid(items: readonly MediaPickerItem[]): JSX.Element {
        return <Grid items={items} choose={choose} favouriteIds={favouriteIds} isMemes={provider.id === "memalerts"} />;
    }

    function content(): JSX.Element {
        if (request) {
            return (
                <>
                    {provider.loadPack &&
                        page?.packs?.map((entry) => (
                            <div key={entry.id} className="mx_MediaDrawer_pack">
                                <button type="button" onClick={() => catalogue.open(entry)}>
                                    <Thumbnail entry={entry} />
                                    <span>{entry.title}</span>
                                </button>
                                {togglePack(entry)}
                            </div>
                        ))}
                    {page && grid(page.items)}
                    {page && !page.nextCursor && !page.items.length && !page.packs?.length && (
                        <p role="status">{_t("common|no_results")}</p>
                    )}
                    {pending ? (
                        <p role="status">{_t("common|loading")}</p>
                    ) : failure ? (
                        <div className="mx_MediaDrawer_notice">
                            <span role="alert">
                                {failure.retrySeconds
                                    ? _t("media_picker|rate_limit", { seconds: failure.retrySeconds })
                                    : _t("media_picker|load_failed")}
                            </span>
                            <button type="button" onClick={catalogue.retry}>
                                {_t("action|retry")}
                            </button>
                        </div>
                    ) : (
                        page?.nextCursor && (
                            <button className="mx_MediaDrawer_more" type="button" onClick={catalogue.more}>
                                {_t("common|show_more")}
                            </button>
                        )
                    )}
                </>
            );
        }
        return (
            <>
                {section !== "recent" && library.favourites.length > 0 && (
                    <>
                        <h3>{_t("room_list|section|favourites")}</h3>
                        {grid(library.favourites)}
                    </>
                )}
                {section !== "favourites" && library.recent.length > 0 && (
                    <>
                        <h3>
                            {_t("media_picker|recent")}
                            <button
                                type="button"
                                aria-label={_t("media_picker|clear_recent")}
                                onClick={() => {
                                    update({ ...library, recent: [] });
                                    setSection(undefined);
                                }}
                            >
                                <CloseIcon />
                            </button>
                        </h3>
                        {grid(library.recent)}
                    </>
                )}
                {provider.canBrowse && !section && !showChannelForm && (
                    <button className="mx_MediaDrawer_more" type="button" onClick={() => catalogue.search("")}>
                        <SearchIcon />
                        {provider.id === "memalerts" ? _t("media_picker|browse_memes") : _t("media_picker|browse")}
                    </button>
                )}
            </>
        );
    }

    const favourite = selected && favouriteIds.has(selected.id);
    return (
        <div
            className="mx_MediaDrawer_catalogue"
            data-catalogue={provider.id}
            onKeyDown={(event) => {
                if (event.key === "Escape" && (selected || request || section || editingChannel)) {
                    event.stopPropagation();
                    back();
                }
            }}
        >
            {selected ? (
                <>
                    <div className="mx_MediaDrawer_bar">
                        <button type="button" disabled={sending} onClick={back} aria-label={_t("action|back")}>
                            <ArrowLeftIcon />
                        </button>
                        <strong>{selected.title}</strong>
                        <button
                            type="button"
                            aria-pressed={favourite}
                            disabled={sending}
                            aria-label={
                                favourite ? _t("media_picker|remove_favourite") : _t("media_picker|add_favourite")
                            }
                            onClick={() => update(updateMediaLibrary(library, "favourites", selected))}
                        >
                            {favourite ? <FavouriteSolidIcon /> : <FavouriteIcon />}
                        </button>
                    </div>
                    <Preview item={selected} />
                    <div className="mx_MediaDrawer_actions">
                        {sendFailed && <span role="alert">{_t("media_picker|send_failed")}</span>}
                        {!sendFailed && selected.pack && provider.loadPack && (
                            <button
                                type="button"
                                disabled={sending}
                                onClick={() => {
                                    choose();
                                    if (selected.pack && selected.pack.id !== pack?.id) catalogue.open(selected.pack);
                                }}
                            >
                                {_t("media_picker|open_pack")}
                            </button>
                        )}
                        <button
                            type="button"
                            className="mx_MediaDrawer_send"
                            disabled={sending}
                            onClick={() => void send(selected)}
                        >
                            {sending
                                ? _t("common|loading")
                                : onReaction
                                  ? _t("action|react")
                                  : provider.id === "emoji"
                                    ? _t("media_picker|insert")
                                    : _t("media_picker|send")}
                        </button>
                    </div>
                </>
            ) : (
                <>
                    <div className="mx_MediaDrawer_bar">
                        {pack ? (
                            <>
                                <button type="button" aria-label={_t("action|back")} onClick={back}>
                                    <ArrowLeftIcon />
                                </button>
                                <strong>{pack.title}</strong>
                                {togglePack(pack)}
                            </>
                        ) : (
                            <>
                                <button
                                    type="button"
                                    aria-label={_t("room_list|section|favourites")}
                                    aria-pressed={section === "favourites"}
                                    disabled={!library.favourites.length}
                                    onClick={() => showSection("favourites")}
                                >
                                    <FavouriteIcon />
                                </button>
                                <button
                                    type="button"
                                    aria-label={_t("media_picker|recent")}
                                    aria-pressed={section === "recent"}
                                    disabled={!library.recent.length}
                                    onClick={() => showSection("recent")}
                                >
                                    <HistoryIcon />
                                </button>
                                <div className="mx_MediaDrawer_saved">
                                    {channel && provider.setChannel && (
                                        <button
                                            className="mx_MediaDrawer_channel"
                                            type="button"
                                            aria-label={_t("media_picker|change_channel") + ": " + channel}
                                            aria-expanded={editingChannel}
                                            onClick={() => {
                                                if (editingChannel) return back();
                                                catalogue.clear();
                                                setQuery("");
                                                setEditingChannel(true);
                                            }}
                                        >
                                            {channel}
                                        </button>
                                    )}
                                    {provider.loadPack &&
                                        library.packs.map((entry) => (
                                            <button
                                                key={entry.id}
                                                type="button"
                                                aria-label={entry.title}
                                                title={entry.title}
                                                onClick={() => catalogue.open(entry)}
                                            >
                                                <Thumbnail entry={entry} />
                                            </button>
                                        ))}
                                </div>
                                {onUnicode && (
                                    <button
                                        type="button"
                                        aria-label={_t("media_picker|native_emoji")}
                                        onClick={onUnicode}
                                    >
                                        <ReactionIcon />
                                    </button>
                                )}
                                {!showChannelForm && (
                                    <button
                                        type="button"
                                        aria-label={_t("action|search")}
                                        aria-expanded={searchOpen}
                                        onClick={() => {
                                            flushSync(() => setSearchOpen(true));
                                            search.current?.focus();
                                        }}
                                    >
                                        <SearchIcon />
                                    </button>
                                )}
                            </>
                        )}
                    </div>
                    {showChannelForm && (
                        <form
                            className="mx_MediaDrawer_search mx_no_textinput"
                            onSubmit={(event) => {
                                event.preventDefault();
                                if (!provider.setChannel?.(channelInput)) {
                                    setInvalidChannel(true);
                                    return;
                                }
                                const saved = provider.getChannel?.() ?? "";
                                setChannel(saved);
                                setChannelInput(saved);
                                setInvalidChannel(false);
                                setEditingChannel(false);
                                setSection(undefined);
                                setSearchOpen(true);
                            }}
                        >
                            <input
                                type="text"
                                maxLength={256}
                                value={channelInput}
                                autoComplete="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                aria-invalid={invalidChannel}
                                aria-label={_t("media_picker|channel")}
                                placeholder={_t("media_picker|channel_placeholder")}
                                onChange={(event) => {
                                    setChannelInput(event.target.value);
                                    setInvalidChannel(false);
                                }}
                            />
                            <button
                                type="submit"
                                disabled={!channel && !channelInput.trim()}
                                aria-label={_t("action|save")}
                            >
                                <CheckIcon />
                            </button>
                            {editingChannel && (
                                <button type="button" aria-label={_t("action|cancel")} onClick={back}>
                                    <CloseIcon />
                                </button>
                            )}
                        </form>
                    )}
                    {invalidChannel && <span role="alert">{_t("media_picker|invalid_channel")}</span>}
                    <form
                        hidden={showChannelForm || !searchOpen || Boolean(pack)}
                        className="mx_MediaDrawer_search mx_no_textinput"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (!showChannelForm) catalogue.search(query);
                        }}
                    >
                        <input
                            type="search"
                            ref={search}
                            value={query}
                            maxLength={128}
                            placeholder={placeholder(provider.id)}
                            aria-label={placeholder(provider.id)}
                            autoComplete="off"
                            enterKeyHint="search"
                            onChange={(event) => {
                                setQuery(event.target.value);
                                setSection(undefined);
                                catalogue.search(event.target.value, true);
                            }}
                        />
                        <button type="button" aria-label={_t("action|cancel")} onClick={back}>
                            <CloseIcon />
                        </button>
                    </form>
                    <div ref={body} className="mx_MediaDrawer_body" aria-busy={pending}>
                        {content()}
                    </div>
                </>
            )}
            {saveFailed && <span role="alert">{_t("media_picker|save_failed")}</span>}
        </div>
    );
}

/** A keyboard-height drawer in a composer, or a single-purpose emoji picker in a reaction overlay. */
export function MobileMediaDrawer(props: DrawerProps): JSX.Element | null {
    const providers = props.providers.filter(({ id }) => props.mode !== "reaction" || id === "emoji");
    const [active, setActive] = useState<MediaPickerId>(
        props.mode === "reaction" ? "emoji" : (props.initialTab ?? "emoji"),
    );
    const [native, setNative] = useState(false);
    const provider = providers.find(({ id }) => id === active);
    const root = useRef<HTMLDivElement>(null);
    const { onClose, accountId, mode } = props;

    useEffect(() => {
        if (mode === "reaction") return;
        const outside = (event: PointerEvent): void => {
            if (
                event.target instanceof Element &&
                !root.current?.contains(event.target) &&
                !event.target.closest(".mx_MediaDrawer_toggle")
            )
                onClose();
        };
        document.addEventListener("pointerdown", outside, true);
        return () => document.removeEventListener("pointerdown", outside, true);
    }, [onClose, mode]);

    if (!providers.length) return null;
    const tabs: MediaPickerId[] = ["emoji", ...providers.filter(({ id }) => id !== "emoji").map(({ id }) => id)];
    return (
        <div
            ref={root}
            className="mx_MediaDrawer"
            role="region"
            aria-label={_t("media_picker|drawer")}
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.stopPropagation();
                    onClose();
                }
            }}
        >
            {mode !== "reaction" && (native || !provider) ? (
                <div className="mx_MediaDrawer_unicode">
                    <EmojiPickerWithRecents onChoose={props.addEmoji} onFinished={onClose} showQuickReactions={false} />
                </div>
            ) : (
                provider && (
                    <Catalogue
                        key={JSON.stringify([accountId, provider.id])}
                        provider={provider}
                        accountId={accountId}
                        onClose={onClose}
                        onReaction={props.mode === "reaction" ? props.onReaction : undefined}
                        onUnicode={mode !== "reaction" && active === "emoji" ? () => setNative(true) : undefined}
                    />
                )
            )}
            {mode !== "reaction" && (
                <div className="mx_MediaDrawer_footer">
                    <div role="group" aria-label={_t("media_picker|drawer")}>
                        {tabs.map((tab) => (
                            <button
                                type="button"
                                key={tab}
                                aria-pressed={active === tab}
                                onClick={() => {
                                    setNative(false);
                                    setActive(tab);
                                }}
                            >
                                {tabLabel(tab)}
                            </button>
                        ))}
                    </div>
                    {native ? (
                        <button
                            type="button"
                            aria-label={_t("media_picker|custom_emoji")}
                            onClick={() => setNative(false)}
                        >
                            <ArrowLeftIcon />
                        </button>
                    ) : (
                        <button type="button" onClick={onClose} aria-label={_t("action|close")}>
                            <CloseIcon />
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
