/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { CloudUpload } from "@vencord/discord-types";
import { MessageStore, showToast } from "@webpack/common";

import { encryptChatFile } from "./encryptedAttachment";
import { Encoded, holdText, isHeld, Outgoing, refuse } from "./outgoing";
import { getPhrase, reveal } from "./protocol/carrier";
import { SendKey } from "./protocol/engine";
import { isEncryptedText, MAX_TEXT_BYTES } from "./protocol/messages";
import { shorten } from "./protocol/short";
import { splitFirst } from "./protocol/split";
import { UNREAD } from "./protocol/texts";
import { openSecureChatModal } from "./SecureChat";
import { encryptForChat, getDelivery, getEngine, getPrivateChannel, isRunning, isSecureChat, prepareSend, waitForKeys } from "./secureChats";
import { disabledChats } from "./store";
import { getFileForChat, replaceFile } from "./uploads";

/*
 * EncryptDMs also calls these before it uses a password. A chat can get its first key at any moment, so if both plugins
 * only asked whether there is one, they could get different answers for the same message.
 */

const PROBLEMS: Record<Extract<SendKey, string>, string> = {
    blocked: "this chat is waiting for a new key, or for you to decide about one.",
    "not-let-in": "somebody in this group has to let you in first.",
    "no-copy": "this device doesn't have the newest key yet. It is asking the others, so try again in a minute."
};

const stickerWarnSeen = new Set<string>();
/** Groups where the user knows that somebody has another secure chat */
const splitNotices = new Set<string>();

/** Returns the text if it was encrypted with a password */
type PasswordOpener = (channelId: string, content: string) => Promise<string | undefined>;

let openPasswordText: PasswordOpener | undefined;

export const setPasswordOpener = (opener: PasswordOpener | undefined) => { openPasswordText = opener; };

function refuseFor(channelId: string, problem: keyof typeof PROBLEMS): never {
    const view = problem === "no-copy" ? getEngine()!.getGroupView(channelId) : undefined;
    if (problem !== "no-copy" || view?.canAsk || view?.hasAsked) openSecureChatModal(channelId);
    if (view?.hasAsked) return refuse(PROBLEMS["not-let-in"]);
    return refuse(view?.canAsk ? "this device can't read this chat. Ask to be let in." : PROBLEMS[problem]);
}

async function getKey(channelId: string, isRequired = false) {
    const key = await prepareSend(channelId);
    if (typeof key === "string") return refuseFor(channelId, key);
    // The engine could have stopped in the meantime
    return key ?? (isRequired || isSecureChat(channelId) ? refuse("this chat doesn't have a key.") : undefined);
}

/** Whether messages are encrypted here, or that isn't known yet */
export const mayEncrypt = (channelId: string) => isRunning() && !disabledChats.get(channelId)
    && (isSecureChat(channelId) || getPrivateChannel(channelId) !== undefined && !getEngine()?.isUpToDate(channelId));

/** For the text box. The message is in the chat while it is encrypted, but stays in the text box if it is known already that it can't be sent */
export async function holdMessage(channelId: string, message: { content: string; }) {
    await disabledChats.ready;
    if (!mayEncrypt(channelId) || isHeld(message.content)) return;
    const problem = getEngine()?.getProblem(channelId);
    if (problem) {
        // It asks for the key
        if (problem === "no-copy") prepareSend(channelId).catch(() => { });
        refuseFor(channelId, problem);
    }
    if (message.content) message.content = holdText(message.content);
}

/** Resolves with what to send, or with undefined if this isn't a secure chat. Rejects if nothing may be sent */
export async function encryptText({ channelId, content, editedId, hasStickerOrPoll, part }: Outgoing): Promise<Encoded | undefined> {
    if (!isRunning()) return;
    if (isHeld(content)) return { content };
    // Everything that Discord sends ends up here, so it may be encrypted already. Failed messages can be sent again much later
    if (isEncryptedText(content) && !getEngine()) await waitForKeys();
    const sealed = isEncryptedText(content) ? getEngine()?.reopen(channelId, content, editedId) : undefined;
    // An edit of an encrypted message stays encrypted, also if encryption is off now
    const edited = editedId ? MessageStore.getMessage(channelId, editedId)?.content : undefined;
    const wasEncrypted = part === "encrypted" || sealed !== undefined || edited !== undefined && isEncryptedText(edited);

    await disabledChats.ready;
    if (disabledChats.get(channelId) && !wasEncrypted) return;
    const key = await getKey(channelId, wasEncrypted);
    if (!key) return;

    if (hasStickerOrPoll && !stickerWarnSeen.has(channelId)) {
        stickerWarnSeen.add(channelId);
        showToast({ text: "Stickers and polls can't be encrypted. Discord can see them." });
    }
    if (!editedId && !splitNotices.has(channelId) && getEngine()!.getAttention(channelId).isSplit) {
        splitNotices.add(channelId);
        showToast({ text: `${UNREAD}.` });
    }
    if (!content || sealed?.keyId === key.keyId) return { content };
    const text = sealed?.text ?? await openPasswordText?.(channelId, content) ?? content;
    if (!part && new TextEncoder().encode(text).length > MAX_TEXT_BYTES) refuse("it's too long to encrypt. Split it into shorter ones.");
    const split = part ? splitFirst(text, MAX_TEXT_BYTES) : { part: text };
    return { content: encryptForChat(channelId, split.part, key, editedId), rest: split.rest };
}

/** Resolves with the encrypted text inside of a phrase, or without one if that doesn't work. This has to be the last step before it is sent */
export async function hideText({ channelId, content, editedId, isScheduled }: Outgoing, encrypted: string) {
    const text = reveal(encrypted);
    // Edited messages and failed ones that are sent again keep their phrase
    const before = editedId ? MessageStore.getMessage(channelId, editedId)?.content : content;
    return isScheduled ? shorten(text) : await getDelivery()?.hide({ channelId, text, editedId, phrase: before && getPhrase(before) }) ?? shorten(text);
}

/** Resolves with false if this isn't a secure chat. Rejects if the file may not be uploaded */
export async function encryptUpload(upload: CloudUpload) {
    if (!isRunning()) return false;
    await disabledChats.ready;
    if (disabledChats.get(upload.channelId)) return false;
    const key = await getKey(upload.channelId);
    if (!key) return false;

    const file = getFileForChat(upload);
    if (!file) return true;
    if (upload.waveform != null) refuse("voice messages can't be encrypted on desktop.");
    replaceFile(upload, await encryptChatFile(file, getEngine()!.startFile(upload.channelId, key)), true);
    return true;
}
