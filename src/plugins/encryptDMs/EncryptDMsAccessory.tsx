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

import { DecryptedText, rememberText, useDecryptedReply } from "@plugins/secureChats/DecryptedMessage";
import { hasMagic, isEncryptedAttachmentName } from "@plugins/secureChats/encryptedAttachment";
import { AttachmentError, EncryptedAttachments } from "@plugins/secureChats/EncryptedAttachments";
import { LinkPreviews } from "@plugins/secureChats/LinkPreview";
import { parse } from "@plugins/secureChats/protocol/messages";
import { ENCRYPTED_LABEL, PASSWORD_ONLY } from "@plugins/secureChats/protocol/texts";
import { isSecureChat, useEngine } from "@plugins/secureChats/secureChats";
import { cl } from "@plugins/secureChats/utils";
import { Message } from "@vencord/discord-types";
import { ChannelStore, useEffect, useState } from "@webpack/common";

import { EncryptDMsIcon } from "./EncryptDMsIcon";
import { decryptAttachmentBytes } from "./encryptedAttachment";
import { channelKeys, getReceiveKeys, userKeys } from "./keys";
import { settings } from "./settings";
import { decryptWithKeys } from "./utils";

const textSetters = new Map<string, Set<(text: string) => void>>();

export function handleDecode(messageId: string, text: string) {
    rememberText(messageId, text);
    textSetters.get(messageId)?.forEach(fn => fn(text));
}

async function decryptFile(message: Message, bytes: Uint8Array, keys: { key: string; }[]) {
    const isSecure = isSecureChat(message.channel_id);
    if (!hasMagic(bytes)) {
        if (isSecure) return;
        throw new AttachmentError("This isn't encrypted with a password. It may be from the SecureChats plugin.");
    }
    if (!keys.length) throw new AttachmentError("There is no password for this attachment.");
    for (const { key } of keys) {
        try {
            return { ...await decryptAttachmentBytes(bytes, key), label: isSecure ? PASSWORD_ONLY : undefined };
        } catch { /* another key may fit */ }
    }
    throw new AttachmentError("Wrong key — couldn't decrypt this attachment.");
}

export function EncryptDMsAccessory({ message }: { message: Message; }) {
    const { autoDecodeReceived, linkPreviews, previewEverySite } = settings.use(["autoDecodeReceived", "aesSecret", "linkPreviews", "previewEverySite"]);
    userKeys.use();
    channelKeys.use();
    useEngine();
    const channel = ChannelStore.getChannel(message.channel_id);
    const isSecure = isSecureChat(message.channel_id);

    const keys = getReceiveKeys(message, channel);
    // A channel or per-user key forces auto-decrypt regardless of the autoDecodeReceived toggle.
    const autoKeys = keys.filter(({ source }) => autoDecodeReceived || source !== "shared");
    const keysId = JSON.stringify(autoKeys);

    const [decrypted, setDecrypted] = useState<{ content: string; text: string; } | undefined>();
    // An edit can make it a message of a secure chat
    const text = decrypted?.content === message.content ? decrypted.text : undefined;
    const [showOriginal, setShowOriginal] = useState(false);
    useDecryptedReply(message);

    useEffect(() => {
        // vencordEmbeddedBy is runtime-injected by another Vencord plugin (e.g. quotePreview).
        if ((message as Message & { vencordEmbeddedBy?: unknown; }).vencordEmbeddedBy) return;

        const setText = (found: string) => setDecrypted({ content: message.content, text: found });
        const set = textSetters.get(message.id) ?? new Set();
        set.add(setText);
        textSetters.set(message.id, set);

        if (autoKeys.length && message.content && !parse(message.content)) {
            decryptWithKeys(message.content, autoKeys).then(found => {
                if (found == null) return;
                setText(found);
                rememberText(message.id, found);
            });
        }

        return () => {
            set.delete(setText);
            if (!set.size) textSetters.delete(message.id);
        };
    }, [message.id, message.content, keysId]);

    const hasFiles = (message.attachments ?? []).some(a => isEncryptedAttachmentName(a.filename));
    const files = hasFiles && (
        <EncryptedAttachments
            message={message}
            decrypt={bytes => decryptFile(message, bytes, keys)}
            keysId={JSON.stringify([keys.map(({ key }) => key), isSecure])}
            // A manual text decrypt is also a clear signal the user wants this message's attachments decrypted.
            enabled={autoKeys.length > 0 || text !== undefined || isSecure}
            isQuiet={isSecure}
        />
    );
    if (text === undefined) return files || null;

    return (
        <div className={cl("accessory")}>
            <EncryptDMsIcon width={16} height={16} className={cl("accessory-icon")} />
            <div className={cl("content")}>
                <DecryptedText message={message} text={text} isOriginalShown={showOriginal} />
                <span className={cl("meta")}>
                    <span className={cl("encoding-label")}>{ENCRYPTED_LABEL}{isSecure && ` · ${PASSWORD_ONLY}`}</span>
                    {" — "}
                    <button type="button" className={cl("toggle-original")} onClick={() => setShowOriginal(v => !v)}>
                        {showOriginal ? "Hide original" : "Show original"}
                    </button>
                    {" — "}
                    <button type="button" className={cl("dismiss")} onClick={() => { setDecrypted(undefined); setShowOriginal(false); }}>
                        Dismiss
                    </button>
                </span>
                {files}
                {linkPreviews && <LinkPreviews text={text} isEverySiteAllowed={previewEverySite} />}
            </div>
        </div>
    );
}
