/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { ChannelStore, RelationshipStore, useEffect, UsernameUtils, UserStore, useState } from "@webpack/common";

export interface KeyedStore<T> {
    ready: Promise<void>;
    get(id: string): T | undefined;
    set(id: string, value: T): Promise<void>;
    remove(id: string): Promise<void>;
    /** Re-renders the component whenever the store changes. */
    use(): Record<string, T>;
}

/** Not in the plugin settings, because those can be synced to a server */
export function createKeyedStore<T>(storeKey: string): KeyedStore<T> {
    let cache: Record<string, T> = {};
    let loaded = false;
    const subscribers = new Set<() => void>();
    const notify = () => subscribers.forEach(fn => fn());

    const ready = DataStore.get<Record<string, T>>(storeKey).then(v => {
        cache = v ?? {};
        loaded = true;
        notify();
    });
    // Nothing is sent then, because it could need something from here
    ready.catch(e => console.error(`Failed to load ${storeKey} from DataStore:`, e));

    return {
        ready,
        get: id => cache[id],
        async set(id, value) {
            await DataStore.update<Record<string, T>>(storeKey, old => ({ ...old, [id]: value }));
            cache = { ...cache, [id]: value };
            notify();
        },
        async remove(id) {
            await DataStore.update<Record<string, T>>(storeKey, old => {
                const { [id]: _, ...rest } = old ?? {};
                return rest;
            });
            const { [id]: _, ...rest } = cache;
            cache = rest;
            notify();
        },
        use() {
            const [, setTick] = useState(0);
            useEffect(() => {
                let active = true;
                const fn = () => { if (active) setTick(v => v + 1); };
                subscribers.add(fn);
                if (!loaded) ready.then(fn, () => { });
                return () => {
                    active = false;
                    subscribers.delete(fn);
                };
            }, []);
            return cache;
        },
    };
}

/** channelId -> true where the user turned encryption off */
export const disabledChats = createKeyedStore<true>("secureChats_disabled_v1");

/** The name that Discord shows for somebody in DMs and groups */
export function getDisplayName(userId: string): string {
    const user = UserStore.getUser(userId);
    return RelationshipStore.getNickname(userId) || (user ? UsernameUtils.getName(user) : "Somebody");
}

export function getChannelLabel(channelId: string): string {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return channelId;
    const recipients = channel.recipients ?? [];
    if (channel.isDM?.() && recipients.length === 1) return `@${UserStore.getUser(recipients[0])?.username ?? recipients[0]}`;
    if (channel.isPrivate?.()) {
        return channel.name || recipients.map(getDisplayName).join(", ");
    }
    return `#${channel.name}`;
}
