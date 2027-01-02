/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { Message } from "@vencord/discord-types";
import { MessageStore, useEffect, useMemo } from "@webpack/common";

import { DecryptedText, rememberText, useDecryptedReply, useHiddenContent } from "./DecryptedMessage";
import { openedFiles, PASSWORD_MESSAGE } from "./Details";
import { decryptChatFile, hasMagic, isEncryptedAttachmentName } from "./encryptedAttachment";
import { AttachmentError, EncryptedAttachments } from "./EncryptedAttachments";
import { LinkPreviews } from "./LinkPreview";
import { waitingMessages } from "./outgoing";
import { isEncryptedText } from "./protocol/messages";
import { DECRYPTING, describeProblem, getLabel, PLAIN } from "./protocol/texts";
import { hasLoadFailed, isRunning, isSecureChat, isUnexpectedlyPlain, isWrongTime, openChatFile, readMessage, useEngine } from "./secureChats";
import { settings } from "./settings";
import { ShieldIcon } from "./ShieldIcon";
import { cl } from "./utils";

const readReference = ({ messageReference }: Message) => {
    const message = messageReference && MessageStore.getMessage(messageReference.channel_id, messageReference.message_id!);
    const result = message && readMessage(message);
    return result?.kind === "text" ? result.text : undefined;
};

async function decryptFile(message: Message, bytes: Uint8Array, id: string) {
    if (hasMagic(bytes)) {
        if (isPluginEnabled("EncryptDMs")) return;
        throw new AttachmentError("Encrypted with a password. Turn on the EncryptDMs plugin to see it.");
    }
    const fileKey = openChatFile(message, bytes);
    if (!fileKey) throw new AttachmentError("Made by a newer version of SecureChats.");
    if (fileKey === "missing") throw new AttachmentError("This device doesn't have the key of this attachment.");
    const file = await decryptChatFile(bytes, fileKey);
    const { epoch, keyId, isOutdated, sharedBy } = fileKey;
    const opened = { epoch, keyId, isOutdated, sharedBy, time: file.time, isWrongTime: isWrongTime(message, file.time) };
    openedFiles.set(id, opened);
    return { ...file, label: getLabel(opened) };
}

/** In place of a message whose key isn't here (yet) */
function MissingText({ messageId, text }: { messageId: string; text: string; }) {
    useHiddenContent(messageId);
    return <div className={cl("missing")} role="status">{text === DECRYPTING && <span className={cl("spinner")} />}{text}</div>;
}

export function Accessory({ message }: { message: Message; }) {
    const { linkPreviews, previewEverySite } = settings.use(["linkPreviews", "previewEverySite"]);
    const engine = useEngine();
    const record = engine?.getRecord(message.channel_id);
    const read = useMemo(() => readMessage(message), [engine, record?.dm?.session, record?.dm?.history, record?.dm?.replies, record?.group?.keys, message.id, message.content, message.editedTimestamp]);
    // Whether the key can still come changes all the time
    const result = read?.kind === "missing" ? readMessage(message) : read;
    const waiting = waitingMessages.get(message.id);
    const text = waiting?.text ?? (result?.kind === "text" ? result.text : undefined);

    useDecryptedReply(message, () => readReference(message));
    useEffect(() => {
        if (text !== undefined) rememberText(message.id, text);
    }, [text, message.id]);

    const hasFiles = isSecureChat(message.channel_id) && (message.attachments ?? []).some(a => isEncryptedAttachmentName(a.filename));

    const isPlain = !result && !waiting && (message.content || message.attachments?.length && !hasFiles) && !PASSWORD_MESSAGE.test(message.content) && isUnexpectedlyPlain(message);
    const plainLabel = isPlain ? <span className={cl("meta")}>{PLAIN}</span> : null;

    const files = hasFiles && (
        <EncryptedAttachments
            message={message}
            decrypt={(bytes, id) => decryptFile(message, bytes, id)}
            keysId={JSON.stringify([record?.dm?.session?.keyId, record?.group?.keys.length])}
            enabled
        />
    );
    // The label of a file says nothing about the text next to it
    if (!engine && isRunning() && !hasLoadFailed() && !waiting && isEncryptedText(message.content)) return <MissingText messageId={message.id} text={DECRYPTING} />;
    if (!result && !waiting) return <>{plainLabel}{files}</>;

    const label = result?.kind === "text" ? getLabel(result) : waiting?.label && <><span className={cl("spinner")} />{waiting.label}</>;

    return (
        <div className={cl("accessory")}>
            <ShieldIcon width={16} height={16} className={cl("accessory-icon")} />
            <div className={cl("content")}>
                {text !== undefined && (
                    <>
                        <DecryptedText message={message} text={text} />
                        {/* The place of the label is kept, so that nothing moves when it is there */}
                        <span className={cl("meta")} role={waiting && "status"}><span className={cl("encoding-label")}>{label ?? "\u00a0"}</span></span>
                    </>
                )}
                {result?.kind === "missing" && <MissingText messageId={message.id} text={describeProblem(result)} />}
                {result && result.kind !== "text" && result.kind !== "missing" && <div className={cl("attachment-error")}>{describeProblem(result)}</div>}
                {files}
                {!waiting && text !== undefined && linkPreviews && <LinkPreviews text={text} isEverySiteAllowed={previewEverySite} />}
            </div>
        </div>
    );
}
