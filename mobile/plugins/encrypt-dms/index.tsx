/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isEncryptedText, parse } from "../../../src/plugins/secureChats/protocol/messages";
import { ENCRYPTED_LABEL, PASSWORD_ONLY } from "../../../src/plugins/secureChats/protocol/texts";
import { addCommand, ENCRYPTED, showToast } from "../../shared/discord";
import { startMedia } from "../../shared/encryptedMedia";
import { refuse, startMessages } from "../../shared/encryptedMessages";
import { Part, shared } from "../../shared/encryptionPlugins";
import { openAlert } from "../../shared/sheets";
import { addTrayButton } from "../../shared/tray";

const PREFIX = "privatecord.encrypt-dms.";

const callNative = (name: string, ...args: unknown[]): Promise<any> => valenced.modules.native.callNativeMethod(PREFIX + name, args);
const callNativeSync = (name: string, ...args: unknown[]): any => valenced.modules.native.callNativeMethodSync(PREFIX + name, args);

interface Settings {
    sharedKey: string;
    /** For chats that encryption was never turned on or off in */
    encryptEverything: boolean;
    previewEverySite: boolean;
    /** Chats with their own state, by channel id. Those without a key use the shared one */
    chats: Record<string, { key: string; /** null if the user never used the switch */ paused: boolean | null; }>;
}

const defaultSettings: Settings = { sharedKey: "", encryptEverything: false, previewEverySite: false, chats: {} };

const UNSUPPORTED = "Not sent: EncryptDMs doesn't work with this version of Discord. Turn off encryption to send";
const MISSING_KEY = "Not sent: there is no key for this chat. Set one in the tray or with /encrypt, or turn off encryption";
const NO_SETTINGS = "Not sent: the settings of EncryptDMs can't be read. Install it again to fix that";
const FAILED_FILE = "Not sent: a file couldn't be encrypted. It may be too big";

/** Keys have to match exactly, so the keyboard can't change them */
const KEY_INPUT = { autoCapitalize: "none", autoComplete: "off", autoCorrect: false };

/** Messages of the SecureChats plugin can look the same */
const isEncrypted = (content: string) => ENCRYPTED.test(content) && !parse(content);
const isSecureChat = (channelId: string) => shared.secureChats?.isSecure(channelId) ?? false;

const encrypt = (text: string, key: string): string =>
    callNativeSync("encrypt", text, key);

/** Returns undefined if the key doesn't fit */
const decrypt = (text: string, key: string): string | undefined =>
    callNativeSync("decrypt", text, key) ?? undefined;

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        /** Messages that none of the keys fit, to only try again if something changed */
        const attempts = new Map<string, string>();

        const getSettings = () => jsonStorage.cache ?? defaultSettings;
        const getKey = (channelId: string) => getSettings().chats[channelId]?.key || getSettings().sharedKey;

        const isEncrypting = (channelId: string) => {
            const chat = getSettings().chats[channelId];
            return typeof chat?.paused === "boolean" ? !chat.paused : Boolean(chat?.key) || getSettings().encryptEverything;
        };

        // Valenced ignores a broken file
        const loadSettings = () => Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).catch(error => { console.error("EncryptDMs", error); })
            .then(() => jsonStorage.cache ? undefined : refuse(NO_SETTINGS));

        const check = (channelId: string) => {
            if (jsonStorage.cache && (!isEncrypting(channelId) || isSecureChat(channelId))) return;
            return loadSettings().then(() => {
                if (!isEncrypting(channelId) || isSecureChat(channelId)) return;
                if (!messages.canEncrypt()) refuse(UNSUPPORTED);
                if (!getKey(channelId)) refuse(MISSING_KEY);
            });
        };

        // Others can have used the key of another chat, like on desktop, where a person can have a key for every chat
        const getReceiveKeys = (channelId: string) => {
            const { chats, sharedKey } = getSettings();
            const keys = [chats[channelId]?.key, sharedKey, ...Object.values(chats).map(({ key }) => key)];
            return Array.from(new Set(keys)).filter(Boolean);
        };

        const media = startMedia<string>({
            cleanup,
            callNative,
            isEverySiteAllowed: () => getSettings().previewEverySite,
            canOpen: ({ channel_id }) => getReceiveKeys(channel_id).length > 0,
            open({ channel_id }, file, once) {
                const keys = getReceiveKeys(channel_id);
                if (!keys.length) return Promise.resolve(null);
                return once(JSON.stringify([file.id, keys]), () => file.getUrl().then(url => callNative("decrypt-file", url, keys)))
                    .then(result => result && result.file);
            },
            onDecrypted: ({ id }) => { shared.passwordMessages.add(id); },
            encrypt: (uri, meta, key) => callNative("encrypt-file", uri, meta, key)
        });

        const tryDecrypt = (channelId: string, content: string) => {
            const text = content.replace(/-/g, "+").replace(/_/g, "/");
            return getReceiveKeys(channelId).reduce<string | undefined>((result, key) => result ?? decrypt(text, key), undefined);
        };

        const openText = (channelId: string, content: string) => isEncrypted(content) ? tryDecrypt(channelId, content) : undefined;

        // This doesn't use async functions, because Hermes can lose what they return or throw
        const prepare = (channelId: string, content: string, uploads: object[], editedId?: string, part?: Part) =>
            loadSettings().then(() => {
                // An edit of an encrypted message stays encrypted, also if encryption is off now. So does the rest of a long one
                if (!isEncrypting(channelId) && !messages.wasEncrypted(channelId, editedId) && part !== "encrypted") return { content, uploads };

                // Not every chat has to be a secure one, because there is still the password
                return Promise.resolve(shared.secureChats?.prepare(channelId, content, uploads, editedId, part && "any")).then(prepared => {
                    if (prepared) return prepared;
                    if (!messages.canEncrypt()) refuse(UNSUPPORTED);
                    const key = getKey(channelId) || refuse(MISSING_KEY);
                    // Discord sends failed messages again as they are
                    const isSealed = isEncryptedText(content) || openText(channelId, content) !== undefined;
                    const sealed = !content || isSealed ? content : encrypt(content, key);
                    return media.encryptUploads(uploads, key).then(encryptedUploads => {
                        encryptedUploads.forEach((upload, i) => { if (upload !== uploads[i]) shared.passwordUploads.set(upload, uploads[i]); });
                        return { content: sealed, uploads: encryptedUploads };
                    }, () => refuse(FAILED_FILE));
                });
            });

        const messages = startMessages({
            id: "encrypt-dms",
            cleanup,
            media,
            isEncrypted,
            decrypt({ id, channel_id, content }) {
                const attempt = JSON.stringify([getReceiveKeys(channel_id), content]);
                if (attempts.get(id) === attempt) return;
                const text = tryDecrypt(channel_id, content);
                if (text === undefined) attempts.set(id, attempt);
                else shared.passwordMessages.add(id);
                return text;
            },
            getLabel({ channel_id, content }, { isReadable, isTextDecrypted, hasDecryptedFiles }) {
                const isSecure = isSecureChat(channel_id);
                if (isReadable) return isTextDecrypted || hasDecryptedFiles ? isSecure ? `${ENCRYPTED_LABEL} · ${PASSWORD_ONLY}` : ENCRYPTED_LABEL : undefined;
                // SecureChats has its own label for the rest
                if (isEncrypting(channel_id) && !isEncryptedText(content) && (!isSecure || isEncrypted(content))) return "not decrypted";
            },
            isEncrypting: channelId => jsonStorage.cache !== undefined && isEncrypting(channelId),
            mayEncrypt: channelId => jsonStorage.cache !== undefined && isEncrypting(channelId),
            isOff: channelId => !isEncrypting(channelId),
            check,
            open: openText,
            prepare
        });

        const saveKey = (channelId: string, key: string) => {
            // Without a key the chat is like any other one. Only the switch turns encryption off for good
            jsonStorage.set({ chats: { [channelId]: { key, paused: key || getSettings().sharedKey ? false : null } } });
            showToast(isEncrypting(channelId) ? "Messages in this chat are encrypted now" : "This chat isn't encrypted now");
        };

        const openKeyEditor = (channelId: string) => {
            const { TextInput } = valenced.discord.design.Design;
            const { chats, sharedKey } = getSettings();
            let key = chats[channelId]?.key ?? "";
            openAlert("Encryption key", (
                <TextInput
                    {...KEY_INPUT}
                    label="Key of this chat"
                    description="Everyone here needs exactly the same key, including capital letters"
                    placeholder={sharedKey ? "Shared key" : undefined}
                    defaultValue={key}
                    autoFocus
                    onChange={(value: string) => { key = value.trim(); }}
                />
            ), "Save", false, () => saveKey(channelId, key));
        };

        const toggle = (channelId: string) => {
            const isOn = isEncrypting(channelId);
            if (!isOn && !getKey(channelId)) return openKeyEditor(channelId);

            jsonStorage.set({ chats: { [channelId]: { key: getSettings().chats[channelId]?.key ?? "", paused: isOn } } });
            showToast(`Encryption is ${isOn ? "off" : "on"} in this chat`);
        };

        shared.openPasswordText = openText;
        cleanup(
            () => { shared.openPasswordText = undefined; },
            jsonStorage.subscribe(messages.retry),
            addTrayButton("encrypt-dms", {
                label: "Encryption",
                icon: "LockIcon",
                useIsOn(channelId) {
                    jsonStorage.use();
                    return isEncrypting(channelId);
                },
                onPress: toggle
            }),
            addTrayButton("encrypt-dms-key", { label: "Encryption key", icon: "KeyIcon", onPress: openKeyEditor }),
            addCommand("-5001", {
                name: "encrypt",
                description: "Set the key of this chat, or turn its encryption on and off",
                option: { name: "key", description: "Everyone in the chat needs exactly the same key" },
                execute(value, channelId) {
                    const key = value?.trim();
                    return key ? saveKey(channelId, key) : toggle(channelId);
                }
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { TableRowGroup, TableSwitchRow, TextInput } = valenced.discord.design.Design;
        const { sharedKey, encryptEverything, previewEverySite } = jsonStorage.use() ?? defaultSettings;

        return (
            <Page>
                <TextInput
                    {...KEY_INPUT}
                    label="Shared key"
                    description="For chats that don't have their own key. Set those in the chat, with the tray or /encrypt"
                    defaultValue={sharedKey}
                    secureTextEntry
                    onChange={(value: string) => jsonStorage.set({ sharedKey: value.trim() })}
                />
                <TableRowGroup>
                    <TableSwitchRow
                        label="Encrypt every chat"
                        subLabel="Except chats that you turn encryption off in"
                        value={encryptEverything}
                        onValueChange={(value: boolean) => jsonStorage.set({ encryptEverything: value })}
                    />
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
