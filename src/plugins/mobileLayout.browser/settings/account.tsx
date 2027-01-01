/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl, icon, XLargeIcon } from "@plugins/mobileLayout.browser/common";
import { Button, Group, Icon, IconButton, Row } from "@plugins/mobileLayout.browser/ui";
import { findByCodeLazy, findStoreLazy } from "@webpack";
import {
    Alerts,
    AuthenticationStore,
    moment,
    RelationshipStore,
    SettingsRouter,
    useEffect,
    UserStore,
    useStateFromStores,
} from "@webpack/common";

import { getOriginal } from "./nodes";

const AuthSessionsStore = findStoreLazy("AuthSessionsStore");
const fetchSessions = findByCodeLazy("FETCH_AUTH_SESSIONS_SUCCESS", ".user_sessions");
const logOutSessions: (hashes: string | string[]) => Promise<unknown> = findByCodeLazy("LOGOUT_AUTH_SESSIONS_SUCCESS", "session_id_hashes");

const LaptopIcon = icon("LaptopPhoneIcon");
const MobilePhoneIcon = icon("MobilePhoneIcon");

const useSelf = <T,>(getValue: (user: any) => T) =>
    useStateFromStores([UserStore], () => getValue(UserStore.getCurrentUser()));

export const useUsername = () => ({ text: useSelf(user => user.username) });
export const useDisplayName = () => ({ text: useSelf(user => user.globalName ?? user.username) });
export const useEmail = () => ({ text: useSelf(user => user.email) });
export const usePhone = () => ({ text: useSelf(user => user.phone) });

export const useIsUnverified = () => useSelf(user => !user.verified);
const useHasAuthenticator = () =>
    useStateFromStores([AuthenticationStore], () => (AuthenticationStore as any).hasTOTPEnabled());

// What Discord's website has as buttons next to a title
const useHeaderButton = (key: string) =>
    (getOriginal(key) as any)?.useHeaderDecoration?.()?.buttons?.[0];

export function AuthenticatorRow() {
    const button = useHeaderButton("authenticator_app_category");
    const isUnverified = useIsUnverified();
    const hasAuthenticator = useHasAuthenticator();
    if (hasAuthenticator) return null;

    function enable() {
        if (!isUnverified) return button?.onClick();
        Alerts.show({
            title: "Verify Account",
            body: "You must verify your account before you can enable two-factor authentication.",
        });
    }

    return <Row label="Enable Authenticator App" hasArrow onClick={enable} />;
}

export function SmsBackupRow() {
    const button = useHeaderButton("sms_auth_category");
    const hasAuthenticator = useHasAuthenticator();
    const isOn = useSelf(user => user.hasFlag(1 << 4));
    if (!hasAuthenticator) return null;

    return (
        <Row
            label="SMS Backup Authentication"
            isOn={isOn}
            isDisabled={!isOn && !button || button?.disabled}
            onClick={() => (isOn ? getOriginal("sms_auth_disable_button")?.onClick!() : button.onClick())}
        />
    );
}

const useRestrictedCount = () =>
    useStateFromStores(
        [RelationshipStore],
        () => RelationshipStore.getBlockedIDs().length + RelationshipStore.getIgnoredIDs().length,
    );

export function RestrictedNotice() {
    const count = useRestrictedCount();
    if (!count) return null;
    return (
        <p className={cl("notice")}>
            Looking for accounts you've blocked or ignored?{" "}
            <button onClick={() => SettingsRouter.openUserSettings("restricted_users_category")}>
                Go to settings
            </button>
        </p>
    );
}

// ---- Devices ----

interface Session {
    id_hash: string;
    approx_last_used_time: string;
    client_info: { os?: string; platform?: string; location?: string; ip?: string } | null;
}

function SessionRow({ session, isCurrent }: { session: Session; isCurrent?: boolean }) {
    const { os, platform, location } = session.client_info ?? {};
    const isPhone = /android|ios|mobile/i.test(`${os} ${platform}`);
    const age = isCurrent ? undefined : moment(new Date(session.approx_last_used_time)).fromNow();
    return (
        <Row
            icon={<Icon as={isPhone ? MobilePhoneIcon : LaptopIcon} />}
            label={[os, platform].filter(Boolean).join(" · ") || "Unknown"}
            subLabel={[location, age].filter(Boolean).join(" · ")}
            trailing={
                !isCurrent && (
                    <IconButton
                        icon={XLargeIcon}
                        label="Log out"
                        onClick={() => logOutSessions(session.id_hash)}
                    />
                )
            }
        />
    );
}

export function Devices() {
    const sessions: Session[] = useStateFromStores([AuthSessionsStore], () => AuthSessionsStore.getSessions());
    const currentId = useStateFromStores([AuthenticationStore], () =>
        (AuthenticationStore as any).getAuthSessionIdHash(),
    );
    const hasMfa = useSelf(user => user.mfaEnabled);
    useEffect(() => void fetchSessions(), []);

    const current = sessions.find(session => session.id_hash === currentId);
    const others = sessions.filter(session => session !== current);

    return (
        <div className={cl("settings")}>
            <p className={cl("intro")}>
                Here are all the devices that are currently logged in with your Discord account. You
                can log out of each one individually or all other devices.
                <br />
                <br />
                If you see an entry you don't recognize, log out of that device and change your
                Discord account password immediately.
            </p>
            {current && (
                <Group title="Current Device">
                    <SessionRow session={current} isCurrent />
                </Group>
            )}
            {(others.length > 0 || !hasMfa) && (
                <Group title="Other Devices">
                    {others.map(session => (
                        <SessionRow key={session.id_hash} session={session} />
                    ))}
                    {!hasMfa && (
                        <Row
                            icon={<Icon as={LaptopIcon} />}
                            label="Some older devices may not be shown here"
                            subLabel="To log them out, please change your password"
                            onClick={() => SettingsRouter.openUserSettings("account_panel")}
                        />
                    )}
                </Group>
            )}
            {others.length > 0 && (
                <Button
                    size="lg"
                    variant="danger"
                    onClick={() => logOutSessions(others.map(session => session.id_hash))}
                >
                    Log Out All Known Devices
                </Button>
            )}
        </div>
    );
}
