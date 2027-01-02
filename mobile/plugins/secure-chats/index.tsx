/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getPhrase, reveal } from "../../../src/plugins/secureChats/protocol/carrier";
import { isEncryptedText, MAX_TEXT_BYTES } from "../../../src/plugins/secureChats/protocol/messages";
import { defaultPhrases, PhraseSettings } from "../../../src/plugins/secureChats/protocol/phrases";
import { getLabel, PLAIN, PROBLEMS } from "../../../src/plugins/secureChats/protocol/texts";
import { addCommand, ENCRYPTED } from "../../shared/discord";
import { startMedia } from "../../shared/encryptedMedia";
import { refuse, startMessages } from "../../shared/encryptedMessages";
import { Prepared, shared } from "../../shared/encryptionPlugins";
import { addTrayButton } from "../../shared/tray";
import { Devices } from "./Devices";
import { callNative } from "./native";
import { PhrasesEntry } from "./Phrases";
import { openSecureChat } from "./SecureChat";
import { canHaveSecureFiles, decryptChatFile, encryptChatFile, encryptForChat, FileKey, getDelivery, getDisplayName, getEngine, getProblem as getKeyProblem, isSecureChat, isUnexpectedlyPlain, prepareSend, readMessage, startSecureChats, useAttention, waitForKeys } from "./secureChats";

interface Settings {
    previewEverySite: boolean;
    /** Secure chats that the user turned encryption off in, by channel id */
    disabledChats: Record<string, boolean>;
    phrases?: PhraseSettings;
    /** Messages that may have to be repaired, as JSON and by user id */
    sent?: Record<string, string>;
}

const defaultSettings: Settings = { previewEverySite: false, disabledChats: {} };

const UNSUPPORTED = "Not sent: SecureChats doesn't work with this version of Discord. Turn off encryption to send";
const KEY_PROBLEMS = {
    blocked: "Not sent: this chat waits for a new key, or for you to decide about one",
    "not-let-in": "Not sent: somebody in this group has to let you in first",
    "no-copy": "Not sent: your phone doesn't have the newest key yet. It is asking the others, so try again in a minute"
};
const NO_KEY = "Not sent: this chat doesn't have a key";
const TOO_LONG = "Not sent: this is too long to encrypt. Split it into shorter messages";
const NO_SETTINGS = "Not sent: the settings of SecureChats can't be read. Install it again to fix that";
const NO_KEYS = "Not sent: the keys of this chat couldn't be loaded. Try again in a moment";
const FAILED_FILE = "Not sent: a file couldn't be encrypted. It may be too big";

const getByteLength = (text: string) => encodeURIComponent(text).replace(/%../g, "x").length;

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        /** What is shown next to messages. The label of a file says nothing about the text next to it */
        const textLabels = new Map<string, string>();
        const fileLabels = new Map<string, string>();
        /** What messages are hidden in, because Discord only has the decrypted text then */
        const phrases = new Map<string, string>();

        const getSettings = () => jsonStorage.cache ?? defaultSettings;
        // Valenced ignores a broken file
        const loadSettings = () => Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).then(() => jsonStorage.cache ? undefined : refuse(NO_SETTINGS));
        const isOff = (channelId: string) => getSettings().disabledChats[channelId] ?? false;
        const setOff = (channelId: string, value: boolean) => { jsonStorage.set({ disabledChats: { [channelId]: value } }); };

        const openChat = (channelId: string) => openSecureChat({
            channelId,
            storage: jsonStorage,
            useIsOff() {
                jsonStorage.use();
                return isOff(channelId);
            },
            setOff: value => setOff(channelId, value)
        });

        const getProblem = (channelId: string) => {
            if (!isSecureChat(channelId) || isOff(channelId)) return;
            if (!messages.canEncrypt()) return UNSUPPORTED;
            const problem = getKeyProblem(channelId);
            if (!problem) return;
            // This asks the others for the key
            if (problem === "no-copy") prepareSend(channelId).catch(error => console.error("SecureChats", error));
            else openChat(channelId);
            return KEY_PROBLEMS[problem];
        };

        const media = startMedia<FileKey>({
            cleanup,
            callNative,
            isEverySiteAllowed: () => getSettings().previewEverySite,
            canOpen: ({ channel_id }) => canHaveSecureFiles(channel_id),
            open: (message, file, once) => decryptChatFile(message, file, once).then(opened => {
                if (opened) fileLabels.set(message.id, opened.label);
                return opened && opened.file;
            }),
            encrypt: encryptChatFile
        });

        /** The last step before it is sent. Edited messages and failed ones that are sent again keep their phrase */
        const hideText = (channelId: string, content: string, encrypted: string, editedId?: string) => {
            const text = reveal(encrypted);
            const phrase = editedId ? phrases.get(editedId) : getPhrase(content);
            return getDelivery()?.hide({ channelId, text, editedId, phrase }) ?? Promise.resolve(text);
        };

        /** Resolves with nothing if this isn't a secure chat. This doesn't use async functions, because Hermes can lose what they return or throw */
        const prepare = (channelId: string, content: string, uploads: object[], editedId?: string): Promise<Prepared | undefined> => {
            // Discord sends failed messages again as they are
            const isSealed = isEncryptedText(content);
            // An edit of an encrypted message stays encrypted, also if encryption is off now
            const wasEncrypted = isSealed || messages.wasEncrypted(editedId);

            return loadSettings().then(() => {
                if (isOff(channelId) && !wasEncrypted) return;
                return (isSealed ? waitForKeys() : Promise.resolve()).then(() => prepareSend(channelId)).catch(error => {
                    console.error("SecureChats", error);
                    return refuse(NO_KEYS);
                }).then(key => {
                    // The engine could have stopped in the meantime
                    if (!key) return wasEncrypted || isSecureChat(channelId) ? refuse(NO_KEY) : undefined;
                    if (!messages.canEncrypt()) refuse(UNSUPPORTED);
                    if (typeof key === "string") {
                        if (key !== "no-copy") openChat(channelId);
                        return refuse(KEY_PROBLEMS[key]);
                    }

                    const engine = getEngine()!;
                    const sealed = isSealed ? engine.reopen(channelId, content, editedId) : undefined;
                    const text = sealed?.text ?? shared.openPasswordText?.(channelId, content) ?? content;
                    if (getByteLength(text) > MAX_TEXT_BYTES) refuse(TOO_LONG);
                    const encrypted = !text || sealed?.keyId === key.keyId ? content : encryptForChat(channelId, text, key, editedId);
                    return (uploads.length
                        ? media.encryptUploads(uploads.map(upload => shared.passwordUploads.get(upload) ?? upload), engine.startFile(channelId, key)).catch(() => refuse(FAILED_FILE))
                        : Promise.resolve(uploads)
                    ).then(encryptedUploads => hideText(channelId, content, encrypted, editedId).then(hidden => ({ content: hidden, uploads: encryptedUploads })));
                });
            });
        };

        const messages = startMessages({
            id: "secure-chats",
            cleanup,
            media,
            isEncrypted: isEncryptedText,
            decrypt(message) {
                const result = readMessage(message);
                if (result?.kind !== "text") return;
                textLabels.set(message.id, getLabel(result, getDisplayName));
                const phrase = getPhrase(message.content);
                if (phrase) phrases.set(message.id, phrase);
                else phrases.delete(message.id);
                return result.text;
            },
            getLabel(message, { isReadable, isTextDecrypted, hasDecryptedFiles }) {
                const { id, channel_id, content, attachments } = message;
                if (!isTextDecrypted && isEncryptedText(content)) {
                    const result = readMessage(message);
                    return result && result.kind !== "text" ? PROBLEMS[result.kind] : "not decrypted";
                }
                const labels = [isTextDecrypted && textLabels.get(id), hasDecryptedFiles && fileLabels.get(id)].filter(Boolean);
                if (!labels.length && (isTextDecrypted || hasDecryptedFiles)) labels.push("encrypted");
                // EncryptDMs has its own label for messages with a password
                if (!ENCRYPTED.test(content) && !shared.passwordMessages.has(id)) {
                    const hasPlainPart = content ? !isTextDecrypted : attachments.some(({ url }) => url.startsWith("https:"));
                    if (!isReadable && isSecureChat(channel_id)) labels.push("not decrypted");
                    if (hasPlainPart && (content || isReadable) && isUnexpectedlyPlain(message)) labels.push(PLAIN);
                }
                return Array.from(new Set(labels)).join(", ");
            },
            getProblem,
            prepare: (channelId, content, uploads, editedId) => prepare(channelId, content, uploads, editedId).then(prepared => prepared ?? { content, uploads })
        });

        shared.secureChats = { isSecure: channelId => isSecureChat(channelId) && !isOff(channelId), prepare };

        cleanup(
            () => { shared.secureChats = undefined; },
            addTrayButton("secure-chats", {
                label: "Secure chat",
                icon: "ShieldIcon",
                useBadge(channelId) {
                    jsonStorage.use();
                    return useAttention(channelId);
                },
                onPress: openChat
            }),
            addCommand("-5003", {
                name: "secure",
                description: "Start a secure chat here without a password, let people in, compare codes, or answer a warning",
                execute(_, channelId) { openChat(channelId); }
            }),
            // After the functions for sending, so nothing is sent unencrypted if this fails
            startSecureChats({
                // Messages can be read without the settings, but then nothing is sent
                ready: () => Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).catch(() => { }),
                isOff: channelId => !jsonStorage.cache || isOff(channelId),
                // The settings may still be loading
                onSecured: channelId => { loadSettings().then(() => { if (isOff(channelId)) setOff(channelId, false); }); },
                onChange: messages.retry,
                getPhrases: () => getSettings().phrases ?? defaultPhrases,
                loadSent: userId => getSettings().sent?.[userId],
                saveSent: (userId, text) => jsonStorage.set({ sent: { [userId]: text } })
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { TableRowGroup, TableSwitchRow } = valenced.discord.design.Design;
        const { previewEverySite } = jsonStorage.use() ?? defaultSettings;

        return (
            <Page>
                <PhrasesEntry storage={jsonStorage} />
                <Devices />
                <TableRowGroup>
                    <TableSwitchRow
                        label="Link previews from every site"
                        subLabel="Your phone loads previews in encrypted chats itself, so the site sees your IP address. When this is off, only well-known sites have them"
                        value={previewEverySite}
                        onValueChange={(value: boolean) => jsonStorage.set({ previewEverySite: value })}
                    />
                </TableRowGroup>
            </Page>
        );
    }
});
