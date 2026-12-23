/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
    cl,
    getName,
    icon,
    LinkIcon,
    text,
} from "@plugins/mobileLayout.browser/common";
import { closeOverlay, openSheet } from "@plugins/mobileLayout.browser/overlays";
import {
    Button,
    Empty,
    Group,
    LabelledButton,
    Row,
    SearchInput,
    Sheet,
    UserAvatar,
} from "@plugins/mobileLayout.browser/ui";
import { isAndroidApp, sendToAndroidApp } from "@utils/androidApp";
import { copyWithToast, sendMessage } from "@utils/discord";
import { Channel, Guild } from "@vencord/discord-types";
import {
    ChannelActionCreators,
    ChannelStore,
    Constants,
    GuildChannelStore,
    GuildMemberStore,
    PrivateChannelSortStore,
    RelationshipStore,
    RestAPI,
    SelectedChannelStore,
    showToast,
    useEffect,
    useMemo,
    UserStore,
    useState,
} from "@webpack/common";

export interface InviteProps {
    guild: Guild;
    channel?: Channel;
    guildScheduledEvent?: object;
    streamUserId?: string;
    applicationId?: string;
    onClose(): void;
}

interface InviteSettings {
    max_age: number;
    max_uses: number;
    temporary: boolean;
}

const HOUR = 3600;
const DAY = 24 * HOUR;
const AGES = [HOUR / 2, HOUR, 6 * HOUR, 12 * HOUR, DAY, 7 * DAY, 0];
const USES = [0, 1, 5, 10, 25, 50, 100];

const ShareIcon = icon("ShareIcon");

export const isServerInvite = ({ guild, guildScheduledEvent, streamUserId, applicationId }: InviteProps) =>
    !!guild && !guildScheduledEvent && !streamUserId && !applicationId;

// In place of Discord's own dialog
export function InviteDialog({ guild, channel, onClose }: InviteProps) {
    useEffect(() => {
        onClose();
        openSheet(<InviteSheet guild={guild} channelId={getInviteChannelId(guild, channel)} />);
    }, []);
    return null;
}

function getInviteChannelId(guild: Guild, channel?: Channel) {
    if (channel) return channel.id;
    const selected = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
    if (selected?.guild_id === guild.id) return selected.isThread() ? selected.parent_id : selected.id;
    return GuildChannelStore.getDefaultChannel(guild.id)?.id;
}

function getAge(seconds: number): string {
    if (!seconds) return text("PqEzn8");
    if (seconds < HOUR) return text("TS3eJb", { minutes: seconds / 60 });
    if (seconds < DAY) return text("Rea2gR", { hours: seconds / HOUR });
    return text("k2UNz+", { days: seconds / DAY });
}

function getDescription({ max_age, max_uses: numUses }: InviteSettings) {
    if (!max_age) return numUses ? text("yJnTxI", { numUses }) : text("QrHBnC");
    if (max_age < HOUR) return numUses ? text("eDRWJK", { numUses }) : text("/WbTXD");
    if (max_age < DAY) return text(numUses ? "NgZgAB" : "ZVdJMy", { numHours: max_age / HOUR, numUses });
    return text(numUses ? "TfuB9B" : "T96qss", { numDays: max_age / DAY, numUses });
}

function getFriends(guildId: string) {
    const recent = PrivateChannelSortStore.getPrivateChannelIds()
        .map(id => ChannelStore.getChannel(id))
        .filter(channel => channel?.isDM())
        .map(channel => channel.getRecipientId()!);
    const friends = new Set(RelationshipStore.getFriendIDs());
    const sorted = new Set([...recent.filter(id => friends.has(id)), ...friends]);
    return [...sorted].filter(id => !GuildMemberStore.isMember(guildId, id)).map(id => UserStore.getUser(id)).filter(Boolean);
}

function InviteSheet({ guild, channelId }: { guild: Guild; channelId?: string }) {
    const { vanityURLCode } = guild;
    const [settings, setSettings] = useState<InviteSettings>({ max_age: 7 * DAY, max_uses: 0, temporary: false });
    const [code, setCode] = useState<string | null>(vanityURLCode ?? null);
    const [error, setError] = useState<string>();
    const [query, setQuery] = useState("");
    const [sent, setSent] = useState<string[]>([]);

    useEffect(() => {
        if (vanityURLCode || !channelId) return;
        let isCurrent = true;
        setCode(null);
        RestAPI.post({ url: Constants.Endpoints.INSTANT_INVITES(channelId), body: settings }).then(
            ({ body }) => isCurrent && setCode(body.code),
            ({ body }) => isCurrent && setError(body?.message ?? text("QL1y93")),
        );
        return () => {
            isCurrent = false;
        };
    }, [settings]);

    const friends = useMemo(() => getFriends(guild.id), []);
    const lowerQuery = query.toLowerCase();
    const shown = friends.filter(user => `${getName(user)} ${user.username}`.toLowerCase().includes(lowerQuery));
    const url = `https://discord.gg/${code}`;

    async function invite(userId: string) {
        setSent(sent => [...sent, userId]);
        try {
            const id = await ChannelActionCreators.getOrEnsurePrivateChannel(userId);
            await sendMessage(id, { content: url }, false);
        } catch {
            setSent(sent => sent.filter(id => id !== userId));
            showToast({ text: text("QL1y93") });
        }
    }

    if (error) {
        return (
            <Sheet title={text("f1+QIK")}>
                <Empty title={error} />
            </Sheet>
        );
    }
    return (
        <Sheet title={text("f1+QIK")}>
            <div className={cl("labelled-buttons", "invite-share")}>
                {isAndroidApp && (
                    <LabelledButton
                        icon={ShareIcon}
                        label={text("wPadMa")}
                        onClick={() => code && sendToAndroidApp({ type: "share", text: url })}
                    />
                )}
                <LabelledButton icon={LinkIcon} label={text("WqhZss")} onClick={() => code && copyWithToast(url)} />
            </div>
            <div className={cl("invite-search")}>
                <SearchInput
                    value={query}
                    onChange={setQuery}
                    placeholder={text("1UgGdm", { groupname: guild.name })}
                />
                {!vanityURLCode && (
                    <p>
                        {getDescription(settings)}{" "}
                        <button onClick={() => openSheet(<LinkSettings settings={settings} onSave={setSettings} />)}>
                            {text("VNe8P/")}
                        </button>
                    </p>
                )}
            </div>
            {friends.length === 0 && <Empty title={text("dz4UlO")} text={text("MBQBI7")} />}
            {shown.length > 0 && (
                <Group>
                    {shown.map(user => {
                        const isSent = sent.includes(user.id);
                        return (
                            <Row
                                key={user.id}
                                icon={<UserAvatar user={user} hasStatus={false} />}
                                label={getName(user)}
                                subLabel={user.username}
                                trailing={
                                    <Button size="sm" disabled={!code || isSent} onClick={() => invite(user.id)}>
                                        {text(isSent ? "tWqcIF" : "VINpSK")}
                                    </Button>
                                }
                            />
                        );
                    })}
                </Group>
            )}
        </Sheet>
    );
}

function LinkSettings({ settings, onSave }: { settings: InviteSettings; onSave(settings: InviteSettings): void }) {
    const [{ max_age, max_uses, temporary }, setEdited] = useState(settings);
    const change = (changes: Partial<InviteSettings>) => setEdited(edited => ({ ...edited, ...changes }));

    return (
        <Sheet title={text("Yx4IiC")}>
            <Group title={text("gKmKP0")}>
                {AGES.map(age => (
                    <Row key={age} label={getAge(age)} isSelected={age === max_age} onClick={() => change({ max_age: age })} />
                ))}
            </Group>
            <Group title={text("+3vH1h")}>
                {USES.map(maxUses => (
                    <Row
                        key={maxUses}
                        label={text("r/IcuP", { maxUses })}
                        isSelected={maxUses === max_uses}
                        onClick={() => change({ max_uses: maxUses })}
                    />
                ))}
            </Group>
            <Group note={text("A53l87")}>
                <Row label={text("dy1ico")} isOn={temporary} onClick={() => change({ temporary: !temporary })} />
            </Group>
            <Button
                variant="primary"
                onClick={() => {
                    onSave({ max_age, max_uses, temporary });
                    closeOverlay();
                }}
            >
                {text("TY+auE")}
            </Button>
        </Sheet>
    );
}
