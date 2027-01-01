/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl, XLargeIcon } from "@plugins/mobileLayout.browser/common";
import { closeOverlay, openSheet } from "@plugins/mobileLayout.browser/overlays";
import { Button, Group, IconButton, Row, Sheet } from "@plugins/mobileLayout.browser/ui";
import { findByCodeLazy, findByPropsLazy, findLazy } from "@webpack";
import {
    Alerts,
    AuthorizedAppsStore,
    ConnectedAccountsStore,
    lodash,
    ThemeStore,
    useEffect,
    useStateFromStores,
} from "@webpack/common";

import { getOriginal } from "./nodes";
import { openPage } from "./SettingsPage";

interface Platform {
    type: string;
    name: string;
    icon: { lightSVG: string; darkSVG: string };
    enabled: boolean;
    hasMetadata?: boolean;
    migrationData?: object;
}

const Platforms = findByPropsLazy("isSupported", "getByUrl") as {
    get(type: string): Platform;
    filter(filter: (platform: Platform) => boolean): Platform[];
};
const ConnectionActions = findByPropsLazy("setMetadataVisibility", "disconnect");
const connect: (options: { platformType: string; location: string }) => void = findByCodeLazy(
    "overrideUrl:",
    "successRedirect:",
    ".isFederated===!0",
);
const AuthorizedAppActions = findLazy(m =>
    m?.fetch?.toString().includes(".getFetchState()"),
);
const describeScope: (scope: string, scopes: string[]) => string[] =
    findByCodeLazy(".GATEWAY_CONNECT:return[");

const PlatformIcon = ({ platform }: { platform: Platform }) => {
    const isLight = useStateFromStores([ThemeStore], () => ThemeStore.theme === "light");
    return (
        <img
            className={cl("platform")}
            src={isLight ? platform.icon.lightSVG : platform.icon.darkSVG}
            alt=""
        />
    );
};

const TILES = ["spotify", "steam", "twitch", "youtube"];
const FRIEND_SYNC = ["facebook", "contacts"];
const STATUS = ["spotify", "xbox", "playstation", "crunchyroll"];

const add = (platform: Platform) => connect({ platformType: platform.type, location: "User Settings" });

const openAddConnection = () =>
    openSheet(
        <Sheet title="Add New Connection">
            <Group>
                {Platforms.filter(p => p.enabled && !p.migrationData).map(platform => (
                    <Row
                        key={platform.type}
                        icon={<PlatformIcon platform={platform} />}
                        label={platform.name}
                        hasArrow
                        onClick={() => {
                            closeOverlay();
                            add(platform);
                        }}
                    />
                ))}
            </Group>
        </Sheet>,
    );

function AccountCard({ account }: { account: any }) {
    const { type, id } = account;
    const platform = Platforms.get(type);
    const isVisible = account.visibility === 1;

    const disconnect = () =>
        Alerts.show({
            title: `Disconnect ${platform.name}`,
            body: "Disconnecting your account might remove you from servers you joined via this account.",
            confirmText: "Disconnect",
            cancelText: "Cancel",
            onConfirm: () => ConnectionActions.disconnect(type, id),
        });

    return (
        <Group>
            <Row
                icon={<PlatformIcon platform={platform} />}
                label={account.name}
                subLabel={platform.name}
                trailing={<IconButton icon={XLargeIcon} label="Disconnect" onClick={disconnect} />}
            />
            <Row
                label="Display on profile"
                isOn={isVisible}
                onClick={() => ConnectionActions.setVisibility(type, id, isVisible ? 0 : 1)}
            />
            {platform.hasMetadata && (
                <Row
                    label="Display details on profile"
                    isOn={account.metadataVisibility === 1}
                    isDisabled={!isVisible}
                    onClick={() =>
                        ConnectionActions.setMetadataVisibility(
                            type,
                            id,
                            account.metadataVisibility === 1 ? 0 : 1,
                        )
                    }
                />
            )}
            {FRIEND_SYNC.includes(type) && (
                <Row
                    label="Sync friends to Discord"
                    isOn={account.friendSync}
                    onClick={() => ConnectionActions.setFriendSync(type, id, !account.friendSync)}
                />
            )}
            {STATUS.includes(type) && (
                <Row
                    label={`Display ${platform.name} as your status`}
                    isOn={account.showActivity}
                    onClick={() => ConnectionActions.setShowActivity(type, id, !account.showActivity)}
                />
            )}
        </Group>
    );
}

function AppIcon({ app }: { app: any }) {
    const url = app.getIconURL?.(64) ??
        (app.icon && `https://cdn.discordapp.com/app-icons/${app.id}/${app.icon}.png?size=64`);
    return url ? (
        <img className={cl("app-icon")} src={url} alt="" />
    ) : (
        <span className={cl("app-icon")}>{app.name[0]}</span>
    );
}

function AuthorizedApp({ token }: { token: any }) {
    const { application, scopes } = token;

    const deauthorize = () =>
        Alerts.show({
            title: `Deauthorize ${application.name}?`,
            body: `${application.name} will no longer have access to your Discord account.`,
            confirmText: "Deauthorize",
            cancelText: "Cancel",
            onConfirm() {
                AuthorizedAppActions.delete(token.id);
                closeOverlay();
            },
        });

    return (
        <>
            <div className={cl("app")}>
                <AppIcon app={application} />
                <h2>{application.name}</h2>
                {application.description && <p>{application.description}</p>}
            </div>
            <Group title="Permissions">
                {lodash
                    .uniq(scopes.flatMap((scope: string) => describeScope(scope, scopes) ?? []))
                    .map((text: any) => (
                        <Row key={text} label={text} />
                    ))}
            </Group>
            <Button size="lg" variant="danger" onClick={deauthorize}>
                Deauthorize
            </Button>
        </>
    );
}

export function ConnectedApps() {
    const accounts: any[] = useStateFromStores(
        [ConnectedAccountsStore],
        () => (ConnectedAccountsStore as any).getAccounts().map((account: any) => ({ ...account })),
        [],
        lodash.isEqual,
    );
    const tokens: any[] = useStateFromStores([AuthorizedAppsStore], () =>
        (AuthorizedAppsStore as any).getNewestTokensForNonChildrenApplications(),
    );
    const isFetched = useStateFromStores(
        [AuthorizedAppsStore],
        () => (AuthorizedAppsStore as any).getFetchState() === "FETCHED",
    );
    useEffect(() => void getOriginal("authorized_apps_category")?.initialize?.(), []);

    return (
        <div className={cl("settings")}>
            <section className={cl("intro-section")}>
                <header>
                    <h2>Connections</h2>
                    <button onClick={openAddConnection}>Add</button>
                </header>
                <p>
                    These are accounts from other platforms. Connecting them here can unlock new
                    features on Discord, like the ability to share what you're currently listening
                    to, get paid safely and securely, and more.
                </p>
                {!accounts.length && (
                    <div className={cl("platforms")}>
                        {TILES.map(type => {
                            const platform = Platforms.get(type);
                            return (
                                <button
                                    key={type}
                                    aria-label={platform.name}
                                    onClick={() => add(platform)}
                                >
                                    <PlatformIcon platform={platform} />
                                </button>
                            );
                        })}
                        <button onClick={openAddConnection}>More</button>
                    </div>
                )}
            </section>
            {accounts.map(account => (
                <AccountCard key={account.type + account.id} account={account} />
            ))}
            <section className={cl("intro-section")}>
                <header>
                    <h2>Authorized Apps</h2>
                </header>
                <p>
                    These include third-party services you've given permission to access your Discord
                    account. You can review what each app can do and revoke access anytime.
                </p>
                {isFetched && !tokens.length && <p>No Authorized Apps</p>}
            </section>
            {tokens.length > 0 && (
                <Group>
                    {lodash.orderBy(tokens, token => Number(token.id), "desc").map(token => (
                        <Row
                            key={token.id}
                            icon={<AppIcon app={token.application} />}
                            label={token.application.name}
                            hasArrow
                            onClick={() =>
                                openPage(token.application.name, <AuthorizedApp token={token} />)
                            }
                        />
                    ))}
                </Group>
            )}
        </div>
    );
}
