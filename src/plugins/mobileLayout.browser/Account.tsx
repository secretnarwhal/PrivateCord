/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getUserSettingLazy } from "@api/UserSettings";
import { User } from "@vencord/discord-types";
import { findByCodeLazy, findStoreLazy } from "@webpack";
import { SelfPresenceStore, UserStore, useState, useStateFromStores } from "@webpack/common";

import { BellSlashIcon, CircleXIcon, cl, ReactionIcon } from "./common";
import { closeOverlay, closeOverlays, openSheet } from "./overlays";
import { Button, Group, Icon, Row, Sheet, UserAvatar } from "./ui";

const MultiAccountStore = findStoreLazy("MultiAccountStore");
const switchAccount = findByCodeLazy('type:"MULTI_ACCOUNT_SWITCH_START"') as (userId: string) => void;

const Status = getUserSettingLazy<string>("status", "status")!;
const StatusExpiry = getUserSettingLazy<string>("status", "statusExpiresAtMs")!;
const CustomStatus = getUserSettingLazy<
    | {
          text: string;
          emojiId: string;
          emojiName: string;
          expiresAtMs: string;
          createdAtMs: string;
      }
    | undefined
>("status", "customStatus")!;
const QuietMode = getUserSettingLazy<boolean>("notifications", "quietMode")!;

export const STATUS_LABELS: Record<string, string> = {
    online: "Online",
    idle: "Idle",
    dnd: "Do Not Disturb",
    invisible: "Invisible",
};

const HOUR = 60 * 60 * 1000;
const EXPIRIES = [
    { label: "Don't clear", ms: 0 },
    { label: "30 minutes", ms: HOUR / 2 },
    { label: "1 hour", ms: HOUR },
    { label: "4 hours", ms: 4 * HOUR },
    { label: "24 hours", ms: 24 * HOUR },
];

export const openAccount = () => openSheet(<Account />);
export const openCustomStatus = () => openSheet(<EditCustomStatus />);

function setStatus(status: string) {
    Status.updateSetting(status);
    StatusExpiry.updateSetting("0");
    closeOverlay();
}

// Discord's own account menu, which can also add accounts
function manageAccounts() {
    closeOverlays();
    document
        .querySelector<HTMLElement>(
            '[class*="panels_"] [class*="accountPopoutButtonWrapper_"], [class*="panels_"] [class*="avatarWrapper_"]',
        )
        ?.click();
}

function Account() {
    const status = useStateFromStores([SelfPresenceStore], () => SelfPresenceStore.getStatus());
    const customStatus = CustomStatus.useSetting();
    const isQuiet = QuietMode.useSetting();
    const currentUser = useStateFromStores([UserStore], () => UserStore.getCurrentUser());
    const accounts = useStateFromStores([MultiAccountStore as any], () =>
        MultiAccountStore.getUsers(),
    ) as { id: string; username: string }[];
    const otherAccounts = accounts
        .filter(account => account.id !== currentUser.id)
        .map(account => ({ ...account, ...UserStore.getUser(account.id) }) as unknown as User);

    return (
        <Sheet title="Account">
            <Group title="Online Status">
                {Object.entries(STATUS_LABELS).map(([id, label]) => (
                    <Row
                        key={id}
                        icon={<span className={cl("status-dot", `status-${id}`)} />}
                        label={label}
                        isSelected={id === status}
                        onClick={() => setStatus(id)}
                    />
                ))}
            </Group>
            <Group>
                <Row
                    icon={<Icon as={BellSlashIcon} />}
                    label="Focus Mode (BETA)"
                    subLabel="Turn off all notifications"
                    isOn={isQuiet}
                    onClick={() => QuietMode.updateSetting(!isQuiet)}
                />
            </Group>
            <Group>
                <Row
                    icon={customStatus?.emojiName || <Icon as={ReactionIcon} />}
                    label={customStatus?.text || "Set a custom status"}
                    onClick={openCustomStatus}
                    trailing={
                        customStatus && (
                            <button
                                className={cl("clear")}
                                aria-label="Clear custom status"
                                onClick={e => {
                                    e.stopPropagation();
                                    CustomStatus.updateSetting(undefined);
                                }}
                            >
                                <Icon as={CircleXIcon} size={20} />
                            </button>
                        )
                    }
                />
            </Group>
            <Group
                title="Switch Accounts"
                trailing={<button onClick={manageAccounts}>Manage</button>}
            >
                <Row
                    icon={<UserAvatar user={currentUser} hasStatus={false} />}
                    label={currentUser.username}
                    isSelected
                />
                {otherAccounts.map(user => (
                    <Row
                        key={user.id}
                        icon={<UserAvatar user={user} hasStatus={false} />}
                        label={user.username}
                        isSelected={false}
                        onClick={() => switchAccount(user.id)}
                    />
                ))}
            </Group>
        </Sheet>
    );
}

function EditCustomStatus() {
    const current = CustomStatus.getSetting();
    const [text, setText] = useState(current?.text ?? "");
    const [expiry, setExpiry] = useState(0);

    function save() {
        CustomStatus.updateSetting(
            text.trim()
                ? {
                      text: text.trim(),
                      emojiId: current?.emojiId ?? "0",
                      emojiName: current?.emojiName ?? "",
                      expiresAtMs: expiry ? String(Date.now() + expiry) : "0",
                      createdAtMs: String(Date.now()),
                  }
                : undefined,
        );
        closeOverlay();
    }

    return (
        <Sheet title="Set a custom status">
            <form
                className={cl("form")}
                onSubmit={e => {
                    e.preventDefault();
                    save();
                }}
            >
                <input
                    autoFocus
                    maxLength={128}
                    placeholder="What's on your mind?"
                    value={text}
                    onChange={e => setText(e.currentTarget.value)}
                />
            </form>
            <Group title="Clear after">
                {EXPIRIES.map(({ label, ms }) => (
                    <Row
                        key={ms}
                        label={label}
                        isSelected={ms === expiry}
                        onClick={() => setExpiry(ms)}
                    />
                ))}
            </Group>
            <Button size="lg" variant="primary" onClick={save}>
                Save
            </Button>
        </Sheet>
    );
}
