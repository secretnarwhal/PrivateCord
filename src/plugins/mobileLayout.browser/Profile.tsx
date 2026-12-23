/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { closeAllModals } from "@utils/modal";
import { User } from "@vencord/discord-types";
import { RelationshipType } from "@vencord/discord-types/enums";
import { findStoreLazy } from "@webpack";
import { SettingsRouter, UserStore, useStateFromStores } from "@webpack/common";

import { openAccount } from "./Account";
import { ChevronSmallDownIcon, ChevronSmallRightIcon, cl, getAvatar, goTo, OrbsIcon, PencilIcon } from "./common";
import { openFriends, useRelationships } from "./Friends";
import { Button, Icon } from "./ui";

const VirtualCurrencyStore = findStoreLazy("VirtualCurrencyStore");

const MAX_FACES = 5;

function editProfile() {
    closeAllModals();
    SettingsRouter.openUserSettings("profile_panel");
}

function showFriends() {
    closeAllModals();
    openFriends();
}

// What only your own profile has. The css puts them in their places
export function ProfileCards({ user }: { user: User }) {
    const friends = useRelationships(RelationshipType.FRIEND);
    const orbs = useStateFromStores([VirtualCurrencyStore as any], () => VirtualCurrencyStore.balance);
    if (user.id !== UserStore.getCurrentUser().id) return null;

    return (
        <>
            <button className={cl("own-name")} onClick={openAccount}>
                {user.globalName ?? user.username}
                <Icon as={ChevronSmallDownIcon} size={20} />
            </button>
            <div className={cl("edit-profile")}>
                <Button variant="primary" icon={PencilIcon} onClick={editProfile}>
                    Edit Profile
                </Button>
            </div>
            {orbs != null && (
                <button className={cl("profile-card")} onClick={() => goTo("/shop")}>
                    <Icon as={OrbsIcon} size={20} />
                    {orbs.toLocaleString()} Orbs
                </button>
            )}
            <button className={cl("profile-card")} onClick={showFriends}>
                Friends
                <span className={cl("faces")}>
                    {friends.slice(0, MAX_FACES).map(friend => (
                        <img key={friend.id} src={getAvatar(friend)} alt="" />
                    ))}
                </span>
                <Icon as={ChevronSmallRightIcon} size={20} />
            </button>
        </>
    );
}
