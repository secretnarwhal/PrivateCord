/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Channel, CloudUpload, User } from "@vencord/discord-types";
import { ChannelStore, DraftType, FluxDispatcher, Menu, MessageStore, showToast, UploadAttachmentStore } from "@webpack/common";

import { Accessory } from "./Accessory";
import { encryptChatFile } from "./encryptedAttachment";
import { ChatBarIcon, ShieldIcon } from "./Icon";
import { addEncoder, Outgoing } from "./outgoing";
import { SendKey } from "./protocol/engine";
import { isEncryptedText, MAX_TEXT_BYTES } from "./protocol/messages";
import { openSecureChatModal } from "./SecureChat";
import { connect, encryptForChat, endSecureChats, getEngine, interceptEvent, isSecureChat, mayBeSecure, prepareSend, startSecureChats, stopSecureChats, waitForKeys } from "./secureChats";
import { settings } from "./settings";
import { disabledChats } from "./store";
import { canEncrypt, getUploadPatches, noteDraftType, replaceFile } from "./uploads";

const logger = new Logger("SecureChats");

/** The user already knows why */
class NotSentError extends Error { }

const refuse = (text: string): never => {
    showToast({ text: `Message not sent: ${text}`, variant: "critical" });
    throw new NotSentError(text);
};

const PROBLEMS: Record<Extract<SendKey, string>, string> = {
    blocked: "this chat is waiting for a new key, or for you to decide about one.",
    "no-members": "nobody in this group has a secure chat with you. Start one with somebody here, or turn encryption off for this group."
};

const stickerWarnSeen = new Set<string>();

async function encode({ channelId, content, editedId, hasStickerOrPoll }: Outgoing) {
    // Everything that Discord sends ends up here, so it may be encrypted already. Failed messages can be sent again much later
    if (isEncryptedText(content) && !getEngine()) await waitForKeys();
    const sealed = isEncryptedText(content) ? getEngine()?.reopen(channelId, content, editedId) : undefined;
    const text = sealed?.text ?? content;
    // An edit of an encrypted message stays encrypted, also if encryption is off now
    const edited = editedId ? MessageStore.getMessage(channelId, editedId)?.content : undefined;
    const wasEncrypted = sealed !== undefined || edited !== undefined && isEncryptedText(edited);

    await disabledChats.ready;
    if (disabledChats.get(channelId) && !wasEncrypted) return;
    const key = await prepareSend(channelId);
    // The key decides, because the engine could have stopped in the meantime
    if (!key) return isSecureChat(channelId) || wasEncrypted ? refuse("this chat doesn't have a key.") : undefined;
    if (typeof key === "string") {
        if (key === "blocked") openSecureChatModal(channelId);
        return refuse(PROBLEMS[key]);
    }

    if (hasStickerOrPoll && !stickerWarnSeen.has(channelId)) {
        stickerWarnSeen.add(channelId);
        showToast({ text: "Stickers and polls can't be encrypted. Discord can see them." });
    }
    if (!text || sealed?.keyId === key.keyId) return;
    if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) refuse("it's too long to encrypt. Split it into shorter ones.");
    return encryptForChat(channelId, text, key, editedId);
}

const encodeOrRefuse = (outgoing: Outgoing) => encode(outgoing).catch(error => {
    if (error instanceof NotSentError) throw error;
    logger.error("Couldn't encrypt a message", error);
    return refuse("it couldn't be encrypted. Try again in a moment.");
});

// Voice messages need their waveform and duration in cleartext, so they are refused
const shouldEncryptUpload = (upload: CloudUpload) =>
    mayBeSecure(upload.channelId) && !disabledChats.get(upload.channelId) && canEncrypt(upload);

function renderMenuItems(channel: Channel | undefined) {
    if (!channel?.isDM() && !channel?.isGroupDM()) return [];
    const items = [
        <Menu.MenuItem
            key="vc-secure-chats-open"
            id="vc-secure-chats-open"
            label="Secure Chat"
            icon={ShieldIcon}
            action={() => openSecureChatModal(channel.id)}
        />
    ];
    if (isSecureChat(channel.id)) items.push(
        <Menu.MenuCheckboxItem
            key="vc-secure-chats-toggle"
            id="vc-secure-chats-toggle"
            label="Encrypt Messages"
            checked={!disabledChats.get(channel.id)}
            action={() => disabledChats.get(channel.id) ? disabledChats.remove(channel.id) : disabledChats.set(channel.id, true)}
        />
    );
    return items;
}

const userContextPatch: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    const channelId = user && ChannelStore.getDMFromUserId(user.id);
    const items = channelId ? renderMenuItems(ChannelStore.getChannel(channelId)) : [];
    const dmGroup = findGroupChildrenByChildId("close-dm", children);
    if (dmGroup) dmGroup.splice(dmGroup.findIndex(c => c?.props?.id === "close-dm"), 0, ...items);
    else children.push(...items);
};

const groupContextPatch: NavContextMenuPatchCallback = (children, { channel }: { channel?: Channel; }) => {
    children.push(<Menu.MenuGroup>{renderMenuItems(channel)}</Menu.MenuGroup>);
};

let removeEncoder: (() => void) | undefined;

export default definePlugin({
    name: "SecureChats",
    description: "End-to-end encrypts DMs and group DMs, with files. The keys are made automatically and are safe against quantum computers, so you don't need a password.",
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
            await disabledChats.ready;
            if (disabledChats.get(upload.channelId)) return true;
            const key = await prepareSend(upload.channelId);
            if (!key && !isSecureChat(upload.channelId) || !canEncrypt(upload)) return true;
            if (typeof key !== "object") throw new Error(key ? PROBLEMS[key] : "There is no key");
            if (upload.waveform != null) throw new Error("Voice messages can't be encrypted on desktop");
            replaceFile(upload, await encryptChatFile(upload.item.file, getEngine()!.startFile(upload.channelId, key)));
            return true;
        } catch (e) {
            logger.error("Failed to encrypt an attachment", e);
            showToast({ text: `Message not sent: ${upload.waveform == null ? "an attachment couldn't be encrypted" : "voice messages can't be encrypted on desktop"}.`, variant: "critical" });
            return false;
        }
    },

    contextMenus: {
        "user-context": userContextPatch,
        "gdm-context": groupContextPatch,
    },

    renderMessageAccessory: props => <Accessory message={props.message} />,

    chatBarButton: {
        icon: ShieldIcon,
        render: ChatBarIcon,
    },

    /** Also in the text box, so that the message stays there if it can't be sent */
    async onBeforeMessageSend(channelId, message, _options, props) {
        try {
            message.content = await encodeOrRefuse({ channelId, content: message.content, hasStickerOrPoll: false }) ?? message.content;
        } catch {
            return { cancel: true };
        }
        if (!props.hasAttachments || !isSecureChat(channelId)) return;
        const uploads = UploadAttachmentStore.getUploads(channelId, props.type?.drafts?.type ?? DraftType.ChannelMessage);
        if (uploads.some(upload => shouldEncryptUpload(upload) && upload.status !== "NOT_STARTED")) {
            showToast({ text: "Message not sent: a file was attached before encryption was on, so Discord already has it. Attach it again to encrypt it.", variant: "critical" });
            return { cancel: true };
        }
    },

    async onBeforeMessageEdit(channelId, editedId, message) {
        if (!message.content) return;
        try {
            message.content = await encodeOrRefuse({ channelId, content: message.content, editedId, hasStickerOrPoll: false }) ?? message.content;
        } catch {
            return { cancel: true };
        }
    },

    flux: {
        CONNECTION_OPEN: () => connect(),
        LOGOUT: () => stopSecureChats(),
        MESSAGE_DELETE: ({ channelId, id }: { channelId: string; id: string; }) => getEngine()?.onDeleted(channelId, id),
        MESSAGE_DELETE_BULK: ({ channelId, ids }: { channelId: string; ids: string[]; }) => ids.forEach(id => getEngine()?.onDeleted(channelId, id))
    },

    start() {
        removeEncoder = addEncoder(encodeOrRefuse);
        FluxDispatcher.addInterceptor(interceptEvent);
        startSecureChats(openSecureChatModal);
    },

    stop() {
        removeEncoder?.();
        FluxDispatcher._interceptors = FluxDispatcher._interceptors.filter((it: unknown) => it !== interceptEvent);
        endSecureChats();
    },
});
