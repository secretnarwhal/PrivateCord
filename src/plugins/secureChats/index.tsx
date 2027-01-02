/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { copyWithToast } from "@utils/discord";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Channel, CloudUpload, Message, User } from "@vencord/discord-types";
import { ChannelStore, DraftType, FluxDispatcher, Menu, showToast, UploadAttachmentStore } from "@webpack/common";

import { Accessory } from "./Accessory";
import { hasDetails, openDetails } from "./Details";
import { encryptText, encryptUpload, hideText, holdMessage, mayEncrypt } from "./encrypt";
import { ChatBarIcon } from "./Icon";
import { addEncoder, NotSentError, Outgoing, refuse, waitingMessages } from "./outgoing";
import { isEncryptedText } from "./protocol/messages";
import { DETAILS } from "./protocol/texts";
import { openSecureChatModal } from "./SecureChat";
import { connect, endSecureChats, getEngine, interceptEvent, isSecureChat, mayBeSecure, readMessage, startSecureChats, stopSecureChats, useAttention } from "./secureChats";
import { settings } from "./settings";
import { ShieldIcon } from "./ShieldIcon";
import { disabledChats } from "./store";
import { canEncrypt, getUploadPatches, noteDraftType } from "./uploads";

const logger = new Logger("SecureChats");

/** Chats where the text box waits for an answer */
const checking = new Set<string>();

const encodeOrRefuse = (outgoing: Outgoing) => encryptText(outgoing).catch(error => {
    if (error instanceof NotSentError) throw error;
    logger.error("Couldn't encrypt a message", error);
    return refuse("it couldn't be encrypted. Try again in a moment.");
});

const encodeAndHide = async (outgoing: Outgoing) => {
    const encrypted = await encodeOrRefuse(outgoing);
    return encrypted && { ...encrypted, content: await hideText(outgoing, encrypted.content) };
};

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

/** Otherwise this would copy the phrase that the message is hidden in */
const messageContextPatch: NavContextMenuPatchCallback = (children, { message }: { message?: Message; }) => {
    const result = message && readMessage(message);
    const text = result?.kind === "text" ? result.text : message && waitingMessages.get(message.id)?.text;
    const item = findGroupChildrenByChildId("copy-text", children)?.find(child => child?.props?.id === "copy-text");
    if (item && text !== undefined) item.props.action = () => copyWithToast(text);
    if (message && hasDetails(message)) children.push(
        <Menu.MenuGroup>
            <Menu.MenuItem id="vc-secure-chats-details" label={DETAILS} icon={ShieldIcon} action={() => openDetails(message)} />
        </Menu.MenuGroup>
    );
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
            await encryptUpload(upload);
            return true;
        } catch (e) {
            logger.error("Failed to encrypt an attachment", e);
            if (!(e instanceof NotSentError)) showToast({ text: "Message not sent: an attachment couldn't be encrypted.", variant: "critical" });
            return false;
        }
    },

    contextMenus: {
        "message": messageContextPatch,
        "user-context": userContextPatch,
        "gdm-context": groupContextPatch,
    },

    renderMessageAccessory: props => <Accessory message={props.message} />,

    chatBarButton: {
        icon: ShieldIcon,
        render: ChatBarIcon,
        useBadge: useAttention,
    },

    /** Everything is encrypted once Discord sends it, see outgoing.ts */
    async onBeforeMessageSend(channelId, message, _options, props) {
        // The text is still in the text box, so this would send it twice
        if (checking.has(channelId)) return { cancel: true };
        checking.add(channelId);
        try {
            await holdMessage(channelId, message);
        } catch {
            return { cancel: true };
        } finally {
            checking.delete(channelId);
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
            message.content = (await encodeOrRefuse({ channelId, content: message.content, editedId, hasStickerOrPoll: false }))?.content ?? message.content;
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
        removeEncoder = addEncoder(encodeAndHide, {
            isEncrypting: channelId => isSecureChat(channelId) && !disabledChats.get(channelId),
            mayEncrypt,
            isOff: channelId => Boolean(disabledChats.get(channelId)),
            open: (channelId, content) => isEncryptedText(content) ? getEngine()?.reopen(channelId, content)?.text : undefined
        });
        FluxDispatcher.addInterceptor(interceptEvent);
        startSecureChats(openSecureChatModal);
    },

    stop() {
        removeEncoder?.();
        FluxDispatcher._interceptors = FluxDispatcher._interceptors.filter((it: unknown) => it !== interceptEvent);
        endSecureChats();
    },
});
