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
import { MessageObject, SendMessageProps } from "@api/MessageEvents";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Channel, CloudUpload, Message, User } from "@vencord/discord-types";
import { ChannelStore, DraftType, FluxDispatcher, Menu, MessageActions, MessageStore, showToast, UploadAttachmentStore } from "@webpack/common";

import { EncryptDMsAccessory, handleDecode } from "./EncryptDMsAccessory";
import { EncryptDMsChatBarIcon, EncryptDMsIcon, scheduleAutoEncodeTooltipHide, setAutoEncodeTooltip } from "./EncryptDMsIcon";
import { encryptChatFile, encryptFile } from "./encryptedAttachment";
import { openChannelKeyModal, openUserKeyModal } from "./KeyModal";
import { channelKeys, disabledChannels, getReceiveKeys, hasOwnKey, isChannelEncrypted, keysReady, resolveSendKey, toggleChannelEncryption } from "./keys";
import { SendKey } from "./protocol/engine";
import { MAX_TEXT_BYTES, parse } from "./protocol/messages";
import { openSecureChatModal } from "./SecureChat";
import { connect, connectIfStopped, encryptForChat, getEngine, interceptEvent, isSecureChat, mayBeSecure, prepareSend, startSecureChats, stopSecureChats, waitForKeys } from "./secureChats";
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
    if (result) {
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

function renderSecureChatItem(channel: Channel | undefined) {
    if (!channel?.isDM() && !channel?.isGroupDM()) return null;
    return (
        <Menu.MenuItem
            key="vc-encryptdms-secure-chat"
            id="vc-encryptdms-secure-chat"
            label="Secure Chat"
            icon={EncryptDMsIcon}
            action={() => openSecureChatModal(channel.id)}
        />
    );
}

// Only channels with their own key get a toggle; the rest follow the global chat bar button.
function renderChannelToggle(channel: Channel | undefined) {
    if (!channel || !hasOwnKey(channel) && !isSecureChat(channel.id)) return null;
    return (
        <Menu.MenuCheckboxItem
            key="vc-encryptdms-toggle-channel"
            id="vc-encryptdms-toggle-channel"
            label={isSecureChat(channel.id) ? "Encrypt Messages" : "Encrypt With Secret Key"}
            checked={isChannelEncrypted(channel)}
            action={() => toggleChannelEncryption(channel.id)}
        />
    );
}

const userContextPatch: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (!user) return;

    const dmChannelId = ChannelStore.getDMFromUserId(user.id);
    const dm = dmChannelId ? ChannelStore.getChannel(dmChannelId) : undefined;
    const items = [
        renderSecureChatItem(dm),
        <Menu.MenuItem
            key="vc-encryptdms-set-user-key"
            id="vc-encryptdms-set-user-key"
            label="Set AES Secret Key"
            icon={EncryptDMsIcon}
            action={() => openUserKeyModal(user.id, user.username)}
        />,
        renderChannelToggle(dm),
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
            {renderSecureChatItem(channel)}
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

type EncodeOutcome =
    | { kind: "encoded"; content: string; }
    | { kind: "skip"; }
    | { kind: "refuse"; }
    | { kind: "warn-attachment-only"; };

const refuse = (text: string): EncodeOutcome => {
    showToast({ text: `Message not sent: ${text}`, variant: "critical" });
    return { kind: "refuse" };
};

/** Explains why nothing can be sent. Returns undefined if the key can be used, or if this chat has none */
function getProblem(channelId: string, key: SendKey) {
    if (key === "blocked") {
        openSecureChatModal(channelId);
        return "this chat is waiting for a new key, or for you to decide about one.";
    }
    if (key === "no-members") return "nobody in this group has a secure chat with you. Start one with somebody here, or turn encryption off for this group.";
}

const showEncodeTooltip = () => {
    setAutoEncodeTooltip(true);
    if (tooltipTimeout) clearTimeout(tooltipTimeout);
    const t = scheduleAutoEncodeTooltipHide(2000);
    if (t) tooltipTimeout = t;
};

const isEncryptedText = (content: string) => {
    const message = parse(content);
    return message !== undefined && message.type < 0x10;
};

interface EncodeOptions {
    /** The message that is edited */
    editedId?: string;
}

async function computeOutgoingEncoding(channelId: string, content: string, { editedId }: EncodeOptions = {}): Promise<EncodeOutcome> {
    const channel = ChannelStore.getChannel(channelId);
    // Everything that Discord sends ends up here, so it may be encrypted already. Failed messages can be sent again much later
    if (isEncryptedText(content) && !getEngine()) {
        try {
            await waitForKeys();
        } catch {
            return refuse("EncryptDMs couldn't load your keys. Try again in a moment.");
        }
    }
    const encrypted = isEncryptedText(content) ? getEngine()?.reopen(channelId, content, editedId) : undefined;
    const original = content;
    if (encrypted) content = encrypted.text;
    // An edit of an encrypted message stays encrypted, also if encryption is off now
    const edited = editedId ? MessageStore.getMessage(channelId, editedId)?.content : undefined;
    const wasEncrypted = encrypted !== undefined || edited !== undefined && isEncryptedText(edited);

    let key: SendKey;
    try {
        await keysReady();
        if (disabledChannels.get(channelId) && !wasEncrypted) return { kind: "skip" };
        key = await prepareSend(channelId);
    } catch (e) {
        logger.error("Couldn't prepare the key", e);
        return refuse("EncryptDMs couldn't get the key of this chat. Try again in a moment.");
    }
    // The key decides, because the engine could have stopped in the meantime
    if (!key && !isChannelEncrypted(channel) && !wasEncrypted) return { kind: "skip" };

    const problem = getProblem(channelId, key);
    if (problem) return refuse(problem);
    if (typeof key === "object") {
        if (encrypted?.keyId === key.keyId) return { kind: "encoded", content: original };
        if (!content) return { kind: "warn-attachment-only" };
        if (new TextEncoder().encode(content).length > MAX_TEXT_BYTES) return refuse("it's too long to encrypt. Split it into shorter ones.");
        showEncodeTooltip();
        return { kind: "encoded", content: encryptForChat(channelId, content, key, editedId) };
    }

    // Encryption is on for this channel, so never fall back to sending plaintext.
    const { key: password } = resolveSendKey(channel);
    if (!password) return refuse("auto-encrypt is on but no shared secret is set. Set one in EncryptDMs settings, set a key for this channel, or turn auto-encrypt off.");
    if (!content) return { kind: "warn-attachment-only" };
    if (await decrypt(content, password) != null) return { kind: "encoded", content };

    showEncodeTooltip();
    return { kind: "encoded", content: await encrypt(content, password) };
}

// Files for commands go to a bot, which can't decrypt them
const COMMAND_DRAFTS = [DraftType.SlashCommand, DraftType.ApplicationLauncherCommand, DraftType.InteractionModal];
const commandUploads = new WeakSet<CloudUpload>();
const encryptedUploads = new WeakSet<CloudUpload>();

// Voice messages need their waveform and duration in cleartext, so encrypting them would just break them
const shouldEncryptUpload = (upload: CloudUpload, isSecure = isSecureChat(upload.channelId)) =>
    (isSecure && !disabledChannels.get(upload.channelId) || isChannelEncrypted(ChannelStore.getChannel(upload.channelId)))
    && (isSecure || settings.store.encryptAttachments && upload.waveform == null)
    && !commandUploads.has(upload)
    && !encryptedUploads.has(upload);

async function encryptUploadFile({ channelId, item: { file }, waveform }: CloudUpload, key: SendKey) {
    if (typeof key === "object") {
        if (waveform != null) throw new Error("Voice messages can't be encrypted on desktop");
        return encryptChatFile(file, getEngine()!.startFile(channelId, key));
    }
    if (key) throw new Error(getProblem(channelId, key));

    const { key: password } = resolveSendKey(ChannelStore.getChannel(channelId));
    if (!password) throw new Error("No shared secret is set");
    return encryptFile(file, password);
}

async function encryptUpload(upload: CloudUpload, key: SendKey) {
    const encrypted = await encryptUploadFile(upload, key);
    // Spoiler status lives in the filename prefix, which must stay readable —
    // the original filename is sealed inside the ciphertext either way.
    const isSpoiler = upload.spoiler || upload.filename.startsWith("SPOILER_");
    const file = isSpoiler ? new File([encrypted], `SPOILER_${encrypted.name}`, { type: encrypted.type }) : encrypted;

    // Discord sends all of these along, so none of them can describe the original file
    Object.assign(upload, {
        item: { ...upload.item, file, originalMd5: undefined, compressionMetadata: undefined },
        filename: file.name,
        mimeType: file.type,
        currentSize: file.size,
        preCompressionSize: file.size,
        isImage: false,
        isVideo: false,
        isThumbnail: false,
        description: null,
        clip: undefined,
        allowOptimization: false,
        _originalMd5: null
    });
    encryptedUploads.add(upload);
}

async function handleBeforeSend(channelId: string, message: MessageObject, props: SendMessageProps) {
    const outcome = await computeOutgoingEncoding(channelId, message.content);
    if (outcome.kind === "refuse") return { cancel: true };
    if (outcome.kind === "encoded") message.content = outcome.content;

    // "encoded" and "warn-attachment-only" are the two outcomes where the user has
    // encryption intent AND a usable key — the same gate applies to attachments.
    const encryptionIntent = outcome.kind === "encoded" || outcome.kind === "warn-attachment-only";
    if (!encryptionIntent || !props.hasAttachments) return;

    if (settings.store.encryptAttachments || isSecureChat(channelId)) {
        const uploads = UploadAttachmentStore.getUploads(channelId, props.type?.drafts?.type ?? DraftType.ChannelMessage);
        if (uploads.some(upload => shouldEncryptUpload(upload) && upload.status !== "NOT_STARTED")) {
            showToast({ text: "Message not sent: a file was attached before encryption was on, so Discord already has it. Attach it again to encrypt it.", variant: "critical" });
            return { cancel: true };
        }
    } else if (!attachmentWarnSeen.has(channelId)) {
        attachmentWarnSeen.add(channelId);
        showToast({ text: "Attachments are not encrypted — only message text. Enable 'Encrypt attachments' in EncryptDMs settings." });
    }
}

async function handleBeforeEdit(channelId: string, messageId: string, message: MessageObject) {
    if (!message.content) return;
    const outcome = await computeOutgoingEncoding(channelId, message.content, { editedId: messageId });
    if (outcome.kind === "refuse") return { cancel: true };
    if (outcome.kind === "encoded") {
        message.content = outcome.content;
    }
}

/** Vencord would send the message anyway after an error */
function cancel(error: unknown) {
    logger.error("Couldn't encrypt a message", error);
    refuse("it couldn't be encrypted.");
    return { cancel: true };
}

let unpatchActions: (() => void) | undefined;
const stickerWarnSeen = new Set<string>();

/** GIFs, stickers, commands and other plugins don't go through the text box, but everything ends up in these functions */
function patchActions() {
    const { _sendMessage, editMessage } = MessageActions;

    MessageActions._sendMessage = async function (channelId: string, message: MessageObject, options: any, ...rest: unknown[]) {
        const outcome = await computeOutgoingEncoding(channelId, message.content);
        if (outcome.kind === "refuse") throw new Error("EncryptDMs didn't send this message");
        if (outcome.kind !== "skip" && (options?.stickerIds?.length || options?.poll) && !stickerWarnSeen.has(channelId)) {
            stickerWarnSeen.add(channelId);
            showToast({ text: "Stickers and polls can't be encrypted. Discord can see them." });
        }
        return _sendMessage.call(this, channelId, outcome.kind === "encoded" ? { ...message, content: outcome.content } : message, options, ...rest);
    };
    MessageActions.editMessage = async function (channelId: string, messageId: string, message: MessageObject, ...rest: unknown[]) {
        const outcome = message.content ? await computeOutgoingEncoding(channelId, message.content, { editedId: messageId }) : undefined;
        if (outcome?.kind === "refuse") throw new Error("EncryptDMs didn't send this edit");
        return editMessage.call(this, channelId, messageId, outcome?.kind === "encoded" ? { ...message, content: outcome.content } : message, ...rest);
    };
    return () => Object.assign(MessageActions, { _sendMessage, editMessage });
}

export default definePlugin({
    name: "EncryptDMs",
    description: "End-to-end encrypt DMs, group DMs and channels with AES-256-GCM. Secure chats agree on their keys by themselves, safe against quantum computers. Shared, per-user and per-channel passwords work too.",
    tags: ["Chat", "Utility", "Privacy"],
    // TODO: replace with your contributor entry from @utils/constants Devs before upstreaming
    authors: [{ name: "YourName", id: 0n }],

    settings,

    patches: [
        {
            // Discord uploads files as soon as they are attached, but encrypted ones have to wait until the message is sent
            find: 'displayName="UploadAttachmentStore"',
            replacement: {
                match: /(?<=draftType:(\i),allowOptimization:\i\}=.{0,500}?)(\i)\.upload\(\)/g,
                replace: "$self.startUpload($2,$1)"
            }
        },
        {
            find: "Unrecoverable error uploading",
            replacement: {
                match: /async upload\(\)\{if\("COMPLETED"===this\.status\)return;/,
                replace: "$&if(!await $self.prepareUpload(this))return void this.handleError(500);"
            }
        }
    ],

    startUpload(upload: CloudUpload, draftType: number) {
        if (COMMAND_DRAFTS.includes(draftType)) commandUploads.add(upload);
        const isUnsure = !getEngine() && mayBeSecure(upload.channelId);
        if (!isUnsure && !shouldEncryptUpload(upload)) upload.upload();
    },

    /** Every upload goes through this, so nothing is uploaded unencrypted by accident */
    async prepareUpload(upload: CloudUpload) {
        try {
            await keysReady();
            const key = disabledChannels.get(upload.channelId) ? undefined : await prepareSend(upload.channelId);
            if (shouldEncryptUpload(upload, key !== undefined || isSecureChat(upload.channelId))) await encryptUpload(upload, key);
            return true;
        } catch (e) {
            logger.error("Failed to encrypt an attachment", e);
            showToast({ text: `Message not sent: ${upload.waveform == null ? "an attachment couldn't be encrypted" : "voice messages can't be encrypted on desktop"}.`, variant: "critical" });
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

    onBeforeMessageSend: (channelId, message, _options, props) => handleBeforeSend(channelId, message, props).catch(cancel),
    onBeforeMessageEdit: (channelId, messageId, message) => handleBeforeEdit(channelId, messageId, message).catch(cancel),

    flux: {
        CONNECTION_OPEN: () => connect(),
        LOGOUT: () => stopSecureChats(),
        MESSAGE_DELETE: ({ channelId, id }: { channelId: string; id: string; }) => getEngine()?.onDeleted(channelId, id),
        MESSAGE_DELETE_BULK: ({ channelId, ids }: { channelId: string; ids: string[]; }) => ids.forEach(id => getEngine()?.onDeleted(channelId, id))
    },

    start() {
        unpatchActions = patchActions();
        FluxDispatcher.addInterceptor(interceptEvent);
        startSecureChats(openSecureChatModal);
    },

    stop() {
        unpatchActions?.();
        FluxDispatcher._interceptors = FluxDispatcher._interceptors.filter((it: unknown) => it !== interceptEvent);
        window.removeEventListener("focus", connectIfStopped);
        stopSecureChats();
    },
});
