/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { deflateSync, inflateSync, strFromU8, strToU8 } from "fflate";

import { mergeVaults } from "../../../src/plugins/gifVault/merge";
import { onModule } from "../../shared/discord";
import { openAlert } from "../../shared/sheets";
import { Store } from "./sheets";

// Vencord's Settings Sync. On desktop, GifVault keeps its vault in the settings that this uploads
const CLOUD_URL = "https://api.vencord.dev/v1";

export interface Cloud {
    userId: string;
    secret: string;
    /** The version of the cloud's settings that has everything this vault has. Not set while there are changes to upload */
    version?: string;
}

const getUserId = (): string => valenced.discord.flux.Stores.UserStore.getCurrentUser()?.id;

function check(response: Response) {
    if (response.status === 404) throw new Error("Turn on Settings Sync in Vencord's Cloud settings on desktop first");
    if (response.status === 401) throw new Error("Turn sync off and on again to reconnect to the cloud");
    if (!response.ok) throw new Error(`The cloud can't be reached (${response.status})`);
    return response;
}

/** The same as pressing Authorize on Discord's page for the cloud */
const authorize = (clientId: string, redirectUri: string) => new Promise<string>((resolve, reject) => {
    onModule("../discord_common/js/packages/http-utils/HTTPUtils.tsx", ({ HTTP }) => {
        HTTP.post({
            url: "/oauth2/authorize",
            query: { client_id: clientId, response_type: "code", redirect_uri: redirectUri, scope: "identify" },
            body: { permissions: "0", authorize: true },
            rejectWithError: true
        }).then(({ body }: any) => resolve(body.location), reject);
    });
});

/** Gets the same secret as desktop, because the cloud has one for each Discord account */
export const connect = (): Promise<Cloud> =>
    fetch(`${CLOUD_URL}/oauth/settings`)
        .then(response => check(response).json())
        .then(({ clientId, redirectUri }) => authorize(clientId, redirectUri))
        .then(location => fetch(location, { headers: { Accept: "application/json" } }))
        .then(response => check(response).json())
        .then(({ secret }) => ({ userId: getUserId(), secret }));

function ConnectText() {
    const { Text } = valenced.discord.design.Design;
    return (
        <Text variant="body-md/medium" color="text-default">
            This connects your Discord account to Vencord's cloud, api.vencord.dev. It can see your username and avatar. Use the account that you use on desktop.
        </Text>
    );
}

export const openConnect = (onConfirm: () => void) =>
    openAlert("Sync with Vencord's cloud?", <ConnectText />, "Authorize", false, onConfirm);

function syncOnce(store: Store): Promise<void> {
    const { cloud } = store.get();
    if (!cloud || cloud.userId !== getUserId()) return Promise.resolve();

    const Authorization = btoa(`${cloud.secret}:${cloud.userId}`);
    const saveVersion = (version: string) => store.set({ cloud: { ...cloud, version } });

    return fetch(`${CLOUD_URL}/settings`, {
        headers: { Authorization, Accept: "application/octet-stream", "If-None-Match": cloud.version ?? "" }
    }).then(response => {
        // There can be changes since the request
        if (response.status === 304) return store.get().cloud?.version ? undefined : syncOnce(store);

        const version = check(response).headers.get("etag")!;
        return response.arrayBuffer().then(buffer => {
            // Everything but the vault has to stay as it is, these are all of the settings on desktop
            const backup = JSON.parse(strFromU8(inflateSync(new Uint8Array(buffer))));
            const { plugins } = backup.settings;
            const json = plugins.GifVault?.syncedVaultData;
            const inCloud = json ? JSON.parse(json) : { folders: [], gifs: {} };

            // It was turned off in the meantime
            if (!store.get().cloud) return;
            const merged = mergeVaults(store.get(), inCloud);
            store.set(merged);
            if (JSON.stringify(merged) === JSON.stringify(mergeVaults(inCloud, inCloud))) return saveVersion(version);

            plugins.GifVault = { ...plugins.GifVault, syncedVaultData: JSON.stringify({ version: 1, ...merged }) };
            return fetch(`${CLOUD_URL}/settings`, {
                method: "PUT",
                headers: { Authorization, "Content-Type": "application/octet-stream" },
                body: deflateSync(strToU8(JSON.stringify(backup))) as Uint8Array<ArrayBuffer>
            }).then(result => check(result).json()).then(({ written }) => {
                const { cloud, folders, gifs } = store.get();
                if (!cloud) return;
                if (folders === merged.folders && gifs === merged.gifs) return saveVersion(String(written));
                return syncOnce(store);
            });
        });
    });
}

let syncing: Promise<void> | undefined;

/** Brings the vault and the cloud to the same state, with the changes of both */
export function sync(store: Store) {
    syncing ??= syncOnce(store).finally(() => { syncing = undefined; });
    return syncing;
}
