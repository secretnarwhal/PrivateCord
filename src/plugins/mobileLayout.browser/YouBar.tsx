/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ActivityType } from "@vencord/discord-types/enums";
import { findComponentByCodeLazy } from "@webpack";
import {
    Avatar,
    ComponentDispatch,
    FluxDispatcher,
    IconUtils,
    NavigationRouter,
    openUserProfileModal,
    PresenceStore,
    ReactDOM,
    SelfPresenceStore,
    SettingsRouter,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";

import {
    BellIcon,
    ChevronSmallDownIcon,
    cl,
    NitroWheelIcon,
    QuestsIcon,
    SettingsIcon,
    ShopIcon,
} from "./common";

const Nameplate = findComponentByCodeLazy<any>("nameplate:", ".maskImage},animate:");

const STATUS_LABELS: Record<string, string> = {
    online: "Online",
    idle: "Idle",
    dnd: "Do Not Disturb",
    invisible: "Invisible",
};

function openAccountSheet() {
    document
        .querySelector<HTMLElement>(
            '[class*="panels_"] [class*="accountPopoutButtonWrapper_"], [class*="panels_"] [class*="avatarWrapper_"]',
        )
        ?.click();
}

const closeProfile = () => FluxDispatcher.dispatch({ type: "USER_PROFILE_MODAL_CLOSE" });

function goTo(path: string) {
    closeProfile();
    NavigationRouter.transitionTo(path);
    FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_CLOSE" });
}

const LINKS = [
    { label: "Quests", Icon: QuestsIcon, onClick: () => goTo("/quest-home") },
    { label: "Shop", Icon: ShopIcon, onClick: () => goTo("/shop") },
    { label: "Nitro", Icon: NitroWheelIcon, onClick: () => goTo("/store") },
    {
        label: "Settings",
        Icon: SettingsIcon,
        onClick() {
            closeProfile();
            SettingsRouter.openUserSettings();
        },
    },
];

export function YouBar() {
    const [isProfileOpen, setProfileOpen] = useState(false);
    const user = useStateFromStores([UserStore], () => UserStore.getCurrentUser());
    const status = useStateFromStores([SelfPresenceStore], () => SelfPresenceStore.getStatus());
    const customStatus = useStateFromStores(
        [PresenceStore],
        () =>
            PresenceStore.getActivities(user?.id).find(a => a.type === ActivityType.CUSTOM_STATUS)
                ?.state,
        [user?.id],
    );
    if (!user) return null;

    function openProfile() {
        setProfileOpen(true);
        openUserProfileModal({ userId: user!.id, onModalClose: () => setProfileOpen(false) } as any);
    }

    return (
        <div className={cl("you")} onClick={openProfile}>
            <Nameplate nameplate={(user as any).nameplate} selected placement="account" />
            <div className={cl("you-avatar")}>
                <Avatar
                    src={IconUtils.getUserAvatarURL(user, false, 96)}
                    size="SIZE_48"
                    status={status}
                    aria-label="Your profile"
                />
            </div>
            <button
                className={cl("you-name")}
                onClick={e => {
                    e.stopPropagation();
                    openAccountSheet();
                }}
            >
                <span>
                    {user.globalName ?? user.username}
                    <ChevronSmallDownIcon width={16} height={16} size="custom" color="currentColor" />
                </span>
                <small>{customStatus || STATUS_LABELS[status]}</small>
            </button>
            <button
                className={cl("you-bell")}
                aria-label="Notifications"
                onClick={e => {
                    e.stopPropagation();
                    ComponentDispatch.dispatch("TOGGLE_INBOX");
                }}
            >
                <BellIcon width={18} height={18} size="custom" color="currentColor" />
            </button>

            {isProfileOpen &&
                ReactDOM.createPortal(
                    <nav className={cl("links")} onClick={e => e.stopPropagation()}>
                        {LINKS.map(({ label, Icon, onClick }) => (
                            <button key={label} onClick={onClick}>
                                <Icon width={24} height={24} size="custom" color="currentColor" />
                                {label}
                            </button>
                        ))}
                    </nav>,
                    document.body,
                )}
        </div>
    );
}
