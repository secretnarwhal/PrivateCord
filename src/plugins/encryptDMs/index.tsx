/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2024 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import "./styles.css";

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { encryptText, encryptUpload, holdMessage, setPasswordOpener } from "@plugins/secureChats/encrypt";
import { addEncoder, NotSentError, Outgoing, refuse } from "@plugins/secureChats/outgoing";
import { parse } from "@plugins/secureChats/protocol/messages";
import { encryptsChat } from "@plugins/secureChats/secureChats";
import { canEncrypt, getUploadPatches, noteDraftType, replaceFile } from "@plugins/secureChats/uploads";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Channel, CloudUpload, Message, User } from "@vencord/discord-types";
import { ChannelStore, DraftType, Menu, showToast, UploadAttachmentStore } from "@webpack/common";

import { EncryptDMsAccessory, handleDecode } from "./EncryptDMsAccessory";
import { EncryptDMsChatBarIcon, EncryptDMsIcon, scheduleAutoEncodeTooltipHide, setAutoEncodeTooltip } from "./EncryptDMsIcon";
import { encryptFile } from "./encryptedAttachment";
import { openChannelKeyModal, openUserKeyModal } from "./KeyModal";
import { channelKeys, getReceiveKeys, hasOwnKey, isChannelEncrypted, keysReady, resolveSendKey, toggleChannelEncryption } from "./keys";
import { settings } from "./settings";
import { decrypt, decryptWithKeys, encrypt } from "./utils";

function getMessageContent(message: Message): string {
    // When the auto_moderation_message branch fires, the content is what AutoMod
    // intercepted, not what the user typed — same value, but it surfaces a
    // message that Discord blocked.
    return message.content
        || message.messageSnapshots?.[0]?.message.content
        || message.embeds?.find(e => e.type === "auto_moderation_message")?.rawDescription
        || "";
}

async function triggerManualDecode(message: Message) {
    const content = getMessageContent(message);
    const result = await decryptWithKeys(content, getReceiveKeys(message, ChannelStore.getChannel(message.channel_id)));
    if (result != null) {
        handleDecode(message.id, result);
    } else {
        showToast({ text: "Could not decrypt this message. Check your shared secret, channel key or per-user key.", variant: "critical" });
    }
}

const messageCtxPatch: NavContextMenuPatchCallback = (children, { message }: { message: Message; }) => {
    const content = getMessageContent(message);
    // Messages of secure chats are always decrypted
    if (!content || parse(content)) return;

    const group = findGroupChildrenByChildId("copy-text", children);
    if (!group) return;

    group.splice(group.findIndex(c => c?.props?.id === "copy-text") + 1, 0, (
        <Menu.MenuItem
            id="vc-encryptdms"
            label="Decrypt Message"
            icon={EncryptDMsIcon}
            action={() => triggerManualDecode(message)}
        />
    ));
};

// Only channels with their own key get a toggle; the rest follow the global chat bar button.
function renderChannelToggle(channel: Channel | undefined) {
    if (!channel || !hasOwnKey(channel)) return null;
    return (
        <Menu.MenuCheckboxItem
            key="vc-encryptdms-toggle-channel"
            id="vc-encryptdms-toggle-channel"
            label="Encrypt With Secret Key"
            checked={isChannelEncrypted(channel)}
            action={() => toggleChannelEncryption(channel.id)}
        />
    );
}

const userContextPatch: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (!user) return;

    const dmChannelId = ChannelStore.getDMFromUserId(user.id);
    const items = [
        <Menu.MenuItem
            key="vc-encryptdms-set-user-key"
            id="vc-encryptdms-set-user-key"
            label="Set AES Secret Key"
            icon={EncryptDMsIcon}
            action={() => openUserKeyModal(user.id, user.username)}
        />,
        renderChannelToggle(dmChannelId ? ChannelStore.getChannel(dmChannelId) : undefined),
    ];

    // In DM sidebar: insert before "Close DM" so the items are in the visible section.
    const dmGroup = findGroupChildrenByChildId("close-dm", children);
    if (dmGroup) {
        const idx = dmGroup.findIndex(c => c?.props?.id === "close-dm");
        dmGroup.splice(idx, 0, ...items);
        return;
    }

    // In server / other contexts: place just above the devmode copy-id item
    // when present; otherwise append.
    const devGroup = findGroupChildrenByChildId(`devmode-copy-id-${user.id}`, children);
    if (devGroup) devGroup.splice(-1, 0, ...items);
    else children.push(...items);
};

// Text/voice channels, threads and group DMs.
const channelContextPatch: NavContextMenuPatchCallback = (children, { channel }: { channel?: Channel; }) => {
    if (!channel) return;

    children.push(
        <Menu.MenuGroup>
            <Menu.MenuItem
                id="vc-encryptdms-set-channel-key"
                label={channelKeys.get(channel.id) ? "Edit AES Secret Key" : "Set AES Secret Key"}
                icon={EncryptDMsIcon}
                action={() => openChannelKeyModal(channel.id)}
            />
            {renderChannelToggle(channel)}
        </Menu.MenuGroup>
    );
};

let tooltipTimeout: ReturnType<typeof setTimeout> | undefined;

const logger = new Logger("EncryptDMs");
const attachmentWarnSeen = new Set<string>();

const showEncodeTooltip = () => {
    setAutoEncodeTooltip(true);
    if (tooltipTimeout) clearTimeout(tooltipTimeout);
    const t = scheduleAutoEncodeTooltipHide(2000);
    if (t) tooltipTimeout = t;
};

const getPassword = (channelId: string) =>
    // Encryption is on for this channel, so never fall back to sending plaintext.
    resolveSendKey(ChannelStore.getChannel(channelId)).key || refuse("auto-encrypt is on but no shared secret is set. Set one in EncryptDMs settings, set a key for this channel, or turn auto-encrypt off.");

const stickerWarnSeen = new Set<string>();

async function encode(outgoing: Outgoing) {
    const { channelId, content, hasStickerOrPoll } = outgoing;
    await keysReady();
    if (!isChannelEncrypted(ChannelStore.getChannel(channelId))) return;
    const secureText = await encryptText(outgoing);
    if (secureText !== undefined) return secureText;
    const password = getPassword(channelId);

    if (hasStickerOrPoll && !stickerWarnSeen.has(channelId)) {
        stickerWarnSeen.add(channelId);
        showToast({ text: "Stickers and polls can't be encrypted. Discord can see them." });
    }
    // Everything that Discord sends ends up here, so it may be encrypted already
    if (!content || parse(content) || await decrypt(content, password) != null) return;
    showEncodeTooltip();
    return { content: await encrypt(content, password) };
}

/** For messages that were encrypted right before the chat got its first key, or that failed back then */
async function openText(channelId: string, content: string) {
    await keysReady();
    const { key } = resolveSendKey(ChannelStore.getChannel(channelId));
    return key ? await decrypt(content, key) ?? undefined : undefined;
}

const encodeOrRefuse = (outgoing: Outgoing) => encode(outgoing).catch(error => {
    if (error instanceof NotSentError) throw error;
    logger.error("Couldn't encrypt a message", error);
    return refuse("it couldn't be encrypted. Try again in a moment.");
});

// Voice messages need their waveform and duration in cleartext, so encrypting them would just break them
const shouldEncryptUpload = (upload: CloudUpload) =>
    settings.store.encryptAttachments
    && isChannelEncrypted(ChannelStore.getChannel(upload.channelId))
    && upload.waveform == null
    && canEncrypt(upload);

let removeEncoder: (() => void) | undefined;

export default definePlugin({
    name: "EncryptDMs",
    description: "Encrypts messages and files in DMs, group DMs and channels with a password that you share with others. SecureChats is safer and doesn't need one, but only works in DMs and group DMs.",
    tags: ["Chat", "Utility", "Privacy"],
    // TODO: replace with your contributor entry from @utils/constants Devs before upstreaming
    authors: [{ name: "YourName", id: 0n }],

    settings,

    patches: getUploadPatches(),

    canUploadNow(upload: CloudUpload, draftType: number) {
        noteDraftType(upload, draftType);
        return !shouldEncryptUpload(upload);
    },

    /** Every upload goes through this, so nothing is uploaded unencrypted by accident */
    async prepareUpload(upload: CloudUpload) {
        try {
            await keysReady();
            if (!shouldEncryptUpload(upload) || await encryptUpload(upload)) return true;
            replaceFile(upload, await encryptFile(upload.item.file, getPassword(upload.channelId)), false);
            return true;
        } catch (e) {
            logger.error("Failed to encrypt an attachment", e);
            if (!(e instanceof NotSentError)) showToast({ text: "Message not sent: an attachment couldn't be encrypted.", variant: "critical" });
            return false;
        }
    },

    contextMenus: {
        "message": messageCtxPatch,
        "user-context": userContextPatch,
        "channel-context": channelContextPatch,
        "thread-context": channelContextPatch,
        "gdm-context": channelContextPatch,
    },

    renderMessageAccessory: props => <EncryptDMsAccessory message={props.message} />,

    chatBarButton: {
        icon: EncryptDMsIcon,
        render: EncryptDMsChatBarIcon,
    },

    messagePopoverButton: {
        icon: EncryptDMsIcon,
        render(message: Message) {
            const content = getMessageContent(message);
            if (!content || parse(content)) return null;

            return {
                label: "Decrypt Message",
                icon: EncryptDMsIcon,
                message,
                channel: ChannelStore.getChannel(message.channel_id),
                onClick: () => triggerManualDecode(message),
            };
        },
    },

    /** Also in the text box, so that the message stays there if it can't be sent */
    async onBeforeMessageSend(channelId, message, _options, props) {
        try {
            await holdMessage(channelId, message);
            const encoded = await encodeOrRefuse({ channelId, content: message.content, hasStickerOrPoll: false, part: "any" });
            // Long ones are split and encrypted once Discord sends them
            if (encoded && encoded.rest === undefined) message.content = encoded.content;
        } catch {
            return { cancel: true };
        }
        if (!props.hasAttachments || !isChannelEncrypted(ChannelStore.getChannel(channelId)) || encryptsChat(channelId)) return;

        if (settings.store.encryptAttachments) {
            const uploads = UploadAttachmentStore.getUploads(channelId, props.type?.drafts?.type ?? DraftType.ChannelMessage);
            if (uploads.some(upload => shouldEncryptUpload(upload) && upload.status !== "NOT_STARTED")) {
                showToast({ text: "Message not sent: a file was attached before encryption was on, so Discord already has it. Attach it again to encrypt it.", variant: "critical" });
                return { cancel: true };
            }
        } else if (!attachmentWarnSeen.has(channelId)) {
            attachmentWarnSeen.add(channelId);
            showToast({ text: "Attachments are not encrypted — only message text. Enable 'Encrypt attachments' in EncryptDMs settings." });
        }
    },

    async onBeforeMessageEdit(channelId, editedId, message) {
        if (!message.content) return;
        try {
            message.content = (await encodeOrRefuse({ channelId, content: message.content, editedId, hasStickerOrPoll: false }))?.content ?? message.content;
        } catch {
            return { cancel: true };
        }
    },

    start() {
        removeEncoder = addEncoder(encodeOrRefuse);
        setPasswordOpener(openText);
    },

    stop() {
        removeEncoder?.();
        setPasswordOpener(undefined);
    },
});
