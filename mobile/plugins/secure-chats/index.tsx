/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DEFAULT_COVER, MAX_COVER } from "../../../src/plugins/secureChats/protocol/carrier";
import { isEncryptedText, MAX_TEXT_BYTES } from "../../../src/plugins/secureChats/protocol/messages";
import { getLabel, PLAIN, PROBLEMS } from "../../../src/plugins/secureChats/protocol/texts";
import { addCommand, ENCRYPTED } from "../../shared/discord";
import { startMedia } from "../../shared/encryptedMedia";
import { refuse, startMessages } from "../../shared/encryptedMessages";
import { setSecureChats } from "../../shared/secureChats";
import { addTrayButton } from "../../shared/tray";
import { Devices } from "./Devices";
import { callNative } from "./native";
import { openSecureChat } from "./SecureChat";
import { decryptChatFile, encryptChatFile, encryptForChat, FileKey, getEngine, isBlocked, isSecureChat, isUnexpectedlyPlain, prepareSend, readMessage, startSecureChats, waitForKeys } from "./secureChats";

interface Settings {
    /** What others see in place of messages */
    coverText: string;
    previewEverySite: boolean;
    /** Secure chats that the user turned encryption off in, by channel id */
    disabledChats: Record<string, boolean>;
}

const defaultSettings: Settings = { coverText: DEFAULT_COVER, previewEverySite: false, disabledChats: {} };

const UNSUPPORTED = "Not sent: SecureChats doesn't work with this version of Discord. Turn off encryption to send";
const BLOCKED = "Not sent: this chat waits for a new key, or for you to decide about one";
const NO_MEMBERS = "Not sent: nobody in this group has a secure chat with you. Start one with somebody here, or turn off encryption";
const NO_KEY = "Not sent: this chat doesn't have a key";
const TOO_LONG = "Not sent: this is too long to encrypt. Split it into shorter messages";
const NO_KEYS = "Not sent: the keys of this chat couldn't be loaded. Try again in a moment";
const FAILED_FILE = "Not sent: a file couldn't be encrypted. It may be too big";

const getByteLength = (text: string) => encodeURIComponent(text).replace(/%../g, "x").length;

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        /** What is shown next to messages */
        const labels = new Map<string, string>();
        const passwordMessages = new Set<string>();

        const getSettings = () => jsonStorage.cache ?? defaultSettings;
        const loadSettings = () => Promise.resolve(jsonStorage.cache ?? jsonStorage.get());
        const isOff = (channelId: string) => getSettings().disabledChats[channelId] ?? false;
        const setOff = (channelId: string, value: boolean) => { jsonStorage.set({ disabledChats: { [channelId]: value } }); };

        const openChat = (channelId: string) => openSecureChat({
            channelId,
            useIsOff() {
                jsonStorage.use();
                return isOff(channelId);
            },
            setOff: value => setOff(channelId, value)
        });

        const getProblem = (channelId: string) => {
            if (!isSecureChat(channelId) || isOff(channelId)) return;
            if (!messages.canEncrypt()) return UNSUPPORTED;
            if (!isBlocked(channelId)) return;
            openChat(channelId);
            return BLOCKED;
        };

        const media = startMedia<FileKey>({
            cleanup,
            callNative,
            isEverySiteAllowed: () => getSettings().previewEverySite,
            open: (message, file, once) => decryptChatFile(message, file, once).then(opened => {
                if (opened) labels.set(message.id, opened.label);
                return opened && opened.file;
            }),
            encrypt: encryptChatFile
        });

        // This doesn't use async functions, because Hermes can lose what they return or throw
        const prepare = (channelId: string, content: string, uploads: object[], editedId?: string) => {
            // Discord sends failed messages again as they are
            const isSealed = isEncryptedText(content);
            let wasEncrypted = isSealed;

            return loadSettings().then(() => isSealed ? waitForKeys() : undefined).then(() => {
                // An edit of an encrypted message stays encrypted, also if encryption is off now
                wasEncrypted = isSealed || messages.wasEncrypted(editedId);
                return isOff(channelId) && !wasEncrypted ? undefined : prepareSend(channelId);
            }).catch(error => {
                console.error("SecureChats", error);
                return refuse(NO_KEYS);
            }).then(key => {
                // The key decides, because the engine could have stopped in the meantime
                if (!key) return wasEncrypted || isSecureChat(channelId) && !isOff(channelId) ? refuse(NO_KEY) : { content, uploads };
                if (!messages.canEncrypt()) refuse(UNSUPPORTED);
                if (key === "no-members") return refuse(NO_MEMBERS);
                if (key === "blocked") {
                    openChat(channelId);
                    return refuse(BLOCKED);
                }

                const engine = getEngine()!;
                const sealed = isSealed ? engine.reopen(channelId, content, editedId) : undefined;
                const text = sealed?.text ?? content;
                if (getByteLength(text) > MAX_TEXT_BYTES) refuse(TOO_LONG);
                const encrypted = !text || sealed?.keyId === key.keyId ? content : encryptForChat(channelId, text, key, editedId);
                return media.encryptUploads(uploads, engine.startFile(channelId, key))
                    .then(encryptedUploads => ({ content: encrypted, uploads: encryptedUploads }), () => refuse(FAILED_FILE));
            });
        };

        const messages = startMessages({
            cleanup,
            media,
            isEncrypted: isEncryptedText,
            decrypt(message) {
                const result = readMessage(message);
                if (result?.kind !== "text") return;
                labels.set(message.id, getLabel(result));
                return result.text;
            },
            getLabel(message, { isReadable, wasEncrypted }) {
                const { id, channel_id, content } = message;
                if (isReadable && wasEncrypted) return labels.get(id) ?? "encrypted";
                if (isEncryptedText(content)) {
                    const result = readMessage(message);
                    return result && result.kind !== "text" ? PROBLEMS[result.kind] : "not decrypted";
                }
                // EncryptDMs has its own label for messages with a password
                if (ENCRYPTED.test(content) || passwordMessages.has(id)) return;
                if (!isReadable) return isSecureChat(channel_id) ? "not decrypted" : undefined;
                return isUnexpectedlyPlain(message) ? PLAIN : undefined;
            },
            getProblem,
            prepare
        });

        const handlesChat = (channelId: string, editedId?: string) => loadSettings().then(() => {
            if (!messages.canEncrypt()) throw new Error(UNSUPPORTED);
            if (messages.wasEncrypted(editedId)) return true;
            return !isOff(channelId) && prepareSend(channelId).then(key => key !== undefined || isSecureChat(channelId));
        });

        cleanup(
            addTrayButton("secure-chats", { label: "Secure chat", icon: "ShieldIcon", onPress: openChat }),
            addCommand("-5003", {
                name: "secure",
                description: "Start a secure chat here without a password, compare codes, or answer a warning",
                execute(_, channelId) { openChat(channelId); }
            }),
            // After the functions for sending, so nothing is sent unencrypted if this fails
            startSecureChats({
                getCover: () => getSettings().coverText,
                // The settings may still be loading
                onSecured: channelId => { loadSettings().then(() => { if (isOff(channelId)) setOff(channelId, false); }); },
                onChange: messages.retry
            }),
            setSecureChats({ isSecure: channelId => isSecureChat(channelId) && !isOff(channelId), handlesChat, passwordMessages })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { TableRowGroup, TableSwitchRow, TextInput } = valenced.discord.design.Design;
        const { coverText, previewEverySite } = jsonStorage.use() ?? defaultSettings;

        return (
            <Page>
                <Devices />
                <TextInput
                    label="What others see"
                    description="Your messages look like this for everybody who can't read them. It can be a phrase or an emoji"
                    defaultValue={coverText}
                    placeholder={DEFAULT_COVER}
                    maxLength={MAX_COVER}
                    onChange={(value: string) => jsonStorage.set({ coverText: value })}
                />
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
