/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { closeAllModals } from "@utils/modal";
import { ActivityType } from "@vencord/discord-types/enums";
import { findComponentByCodeLazy } from "@webpack";
import {
    Avatar,
    IconUtils,
    openUserProfileModal,
    PresenceStore,
    ReactDOM,
    SelfPresenceStore,
    SettingsRouter,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";

import { openAccount, STATUS_LABELS } from "./Account";
import {
    BellIcon,
    ChevronSmallDownIcon,
    cl,
    getAvatar,
    goTo,
    NitroWheelIcon,
    QuestsIcon,
    SettingsIcon,
    ShopIcon,
} from "./common";
import { openNotifications } from "./Notifications";
import { settings } from "./settings/stored";

const Nameplate = findComponentByCodeLazy<any>("nameplate:", ".maskImage},animate:");

const LINKS = [
    { label: "Quests", Icon: QuestsIcon, onClick: () => goTo("/quest-home") },
    { label: "Shop", Icon: ShopIcon, onClick: () => goTo("/shop") },
    { label: "Nitro", Icon: NitroWheelIcon, onClick: () => goTo("/store") },
    {
        label: "Settings",
        Icon: SettingsIcon,
        onClick() {
            closeAllModals();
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
    const { animatesNameplate, animatesDecoration } = settings.use([
        "animatesNameplate",
        "animatesDecoration",
    ]);
    if (!user) return null;

    const decoration =
        user.avatarDecoration &&
        IconUtils.getAvatarDecorationURL({
            avatarDecoration: user.avatarDecoration,
            size: 48,
            canAnimate: animatesDecoration,
        });

    function openProfile() {
        setProfileOpen(true);
        openUserProfileModal({ userId: user!.id, onModalClose: () => setProfileOpen(false) } as any);
    }

    return (
        <div className={cl("you")} onClick={openProfile}>
            <Nameplate nameplate={(user as any).nameplate} selected={animatesNameplate} placement="account" />
            <div className={cl("you-avatar")}>
                <Avatar
                    src={getAvatar(user)}
                    size="SIZE_48"
                    {...({ avatarDecoration: decoration } as any)}
                    status={status}
                    aria-label="Your profile"
                />
            </div>
            <button
                className={cl("you-name")}
                onClick={e => {
                    e.stopPropagation();
                    openAccount();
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
                    openNotifications();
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
