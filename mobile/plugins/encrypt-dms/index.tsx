/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DEFAULT_COVER, MAX_COVER } from "../../../src/plugins/encryptDMs/protocol/carrier";
import { PasswordKind, Transfer } from "../../../src/plugins/encryptDMs/protocol/devices";
import type { Engine } from "../../../src/plugins/encryptDMs/protocol/engine";
import { MAX_TEXT_BYTES, parse } from "../../../src/plugins/encryptDMs/protocol/messages";
import { getLabel, PASSWORD_ONLY, PLAIN, PROBLEMS } from "../../../src/plugins/encryptDMs/protocol/texts";
import { addCommand, ENCRYPTED, Message, onModule, showChanges, showToast } from "../../shared/discord";
import { openAlert } from "../../shared/sheets";
import { addTrayButton } from "../../shared/tray";
import { Devices } from "./Devices";
import { FileKey, hasSealedFiles, startMedia, withoutVoiceMessage } from "./media";
import { callNativeSync } from "./native";
import { openSecureChat } from "./SecureChat";
import { encryptForChat, getEngine, isBlocked, isSecureChat, isUnexpectedlyPlain, prepareSend, readMessage, startSecureChats, waitForKeys } from "./secureChats";

interface Settings {
    sharedKey: string;
    /** For chats that encryption was never turned on or off in */
    encryptEverything: boolean;
    previewEverySite: boolean;
    /** What others see in place of the messages of secure chats */
    coverText: string;
    /** Chats with their own state, by channel id. Those without a key use the shared one */
    chats: Record<string, { key: string; /** null if the user never used the switch */ paused: boolean | null; }>;
}

const defaultSettings: Settings = { sharedKey: "", encryptEverything: false, previewEverySite: false, coverText: DEFAULT_COVER, chats: {} };

const UNSUPPORTED = "Not sent: EncryptDMs doesn't work with this version of Discord. Turn off encryption to send";
const MISSING_KEY = "Not sent: there is no key for this chat. Set one in the tray or with /encrypt, or turn off encryption";
const BLOCKED = "Not sent: this chat waits for a new key, or for you to decide about one";
const NO_MEMBERS = "Not sent: nobody in this group has a secure chat with you. Start one with somebody here, or turn off encryption";
const TOO_LONG = "Not sent: this is too long to encrypt. Split it into shorter messages";
const NO_KEYS = "Not sent: the keys of this chat couldn't be loaded. Try again in a moment";
const FAILED_FILE = "Not sent: a file couldn't be encrypted. It may be too big";

const RETRY_DELAY = 500;
/** Keys have to match exactly, so the keyboard can't change them */
const KEY_INPUT = { autoCapitalize: "none", autoComplete: "off", autoCorrect: false };

/** A message of a secure chat */
const isSecureText = (content: string) => {
    const message = parse(content);
    return message !== undefined && message.type < 0x10;
};
const isEncrypted = ({ content }: { content: string; }) => ENCRYPTED.test(content) || isSecureText(content);

const getByteLength = (text: string) => encodeURIComponent(text).replace(/%../g, "x").length;

const encrypt = (text: string, key: string): string =>
    callNativeSync("encrypt", text, key);

/** Returns undefined if the key doesn't fit */
const decrypt = (text: string, key: string): string | undefined =>
    callNativeSync("decrypt", text, key) ?? undefined;

const getPasswords = ({ sharedKey, chats }: Settings): Transfer["passwords"] => [
    ...sharedKey ? [{ kind: PasswordKind.Shared, id: "0", password: sharedKey }] : [],
    ...Object.entries(chats).filter(([, { key }]) => key).map(([id, { key }]) => ({ kind: PasswordKind.Chat, id, password: key }))
];

/** Passwords that are here already stay as they are. Desktop also has some for people, which are for their DM here */
function addPasswords(jsonStorage: JsonStorage<Settings>, passwords: Transfer["passwords"]) {
    const { sharedKey, chats } = jsonStorage.cache ?? defaultSettings;
    const added: Partial<Settings> = { chats: {} };
    passwords.forEach(({ kind, id, password }) => {
        if (kind === PasswordKind.Shared) {
            if (!sharedKey) added.sharedKey = password;
            return;
        }
        const channelId = kind === PasswordKind.User ? valenced.discord.flux.Stores.ChannelStore.getDMFromUserId(id) : id;
        if (channelId && !chats[channelId]?.key) added.chats![channelId] = { key: password, paused: chats[channelId]?.paused ?? false };
    });
    jsonStorage.set(added);
}

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        /** Messages that are shown decrypted, with what they were decrypted to */
        const decrypted = new Map<string, string>();
        /** What is shown next to messages of secure chats */
        const labels = new Map<string, string>();
        /** Messages that none of the keys fit, to only try again if something changed */
        const failed = new Map<string, { message: Message; attempt: string; }>();
        let canEncrypt = false;
        let retryTimer: ReturnType<typeof setTimeout> | undefined;

        const getSettings = () => jsonStorage.cache ?? defaultSettings;
        const getKey = (channelId: string) => getSettings().chats[channelId]?.key || getSettings().sharedKey;

        const isEncrypting = (channelId: string) => {
            const chat = getSettings().chats[channelId];
            return typeof chat?.paused === "boolean" ? !chat.paused : Boolean(chat?.key) || isSecureChat(channelId) || getSettings().encryptEverything;
        };

        const getProblem = (channelId: string) => {
            if (!isEncrypting(channelId)) return;
            if (!canEncrypt) return UNSUPPORTED;
            if (isSecureChat(channelId)) return isBlocked(channelId) ? BLOCKED : undefined;
            if (!getKey(channelId)) return MISSING_KEY;
        };

        // Others can have used the key of another chat, like on desktop, where a person can have a key for every chat
        const getReceiveKeys = (channelId: string) => {
            const { chats, sharedKey } = getSettings();
            const keys = [chats[channelId]?.key, sharedKey, ...Object.values(chats).map(({ key }) => key)];
            return Array.from(new Set(keys)).filter(Boolean);
        };

        const media = startMedia({ cleanup, getReceiveKeys, isEverySiteAllowed: () => getSettings().previewEverySite });

        const tryDecrypt = (channelId: string, content: string) => {
            const text = content.replace(/-/g, "+").replace(/_/g, "/");
            return getReceiveKeys(channelId).reduce<string | undefined>((result, key) => result ?? decrypt(text, key), undefined);
        };

        const openChat = (channelId: string) => openSecureChat({
            channelId,
            useIsOff() {
                jsonStorage.use();
                return !isEncrypting(channelId);
            },
            onTurnOn: () => turnOn(channelId),
            onTurnOff: () => toggle(channelId)
        });

        const turnOn = (channelId: string) => {
            // The settings may still be loading
            Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).then(() => {
                const chat = getSettings().chats[channelId];
                if (chat?.paused) jsonStorage.set({ chats: { [channelId]: { key: chat.key, paused: false } } });
            });
        };

        const showDecrypted = (message: Message) => {
            const { id, channel_id, content } = message;
            if (isSecureText(content)) {
                const result = readMessage(message);
                if (result?.kind === "text") {
                    labels.set(id, getLabel(result));
                    showText(message, result.text);
                } else {
                    failed.set(id, { message, attempt: "" });
                }
                return;
            }
            const attempt = JSON.stringify([getReceiveKeys(channel_id), content]);
            if (failed.get(id)?.attempt === attempt) return;

            const text = tryDecrypt(channel_id, content);
            if (text == null) {
                failed.set(id, { message, attempt });
                return;
            }
            showText(message, text);
        };

        const showText = ({ id, channel_id, content }: Message, text: string) => {
            failed.delete(id);
            decrypted.set(id, text);

            const { MessageStore, ReferencedMessageStore } = valenced.discord.flux.Stores;
            if (MessageStore.getMessage(channel_id, id)?.content === content) showChanges(channel_id, id, { content: text });
            // Previews of replies have their own copy of the message
            if (ReferencedMessageStore.getMessage(channel_id, id)?.message?.content === content) {
                showChanges(channel_id, id, { content: text }, "ReferencedMessageStore");
            }
        };

        const getStatus = (message: Message, isDecrypted: boolean) => {
            if (isDecrypted) return Array.from(new Set([labels.get(message.id), media.getLabel(message)])).filter(Boolean).join(", ") || (isSecureChat(message.channel_id) ? PASSWORD_ONLY : "encrypted");
            const result = isSecureText(message.content) ? readMessage(message) : undefined;
            return result && result.kind !== "text" ? PROBLEMS[result.kind] : "not decrypted";
        };

        // Messages that are already on the screen aren't drawn again when the settings are loaded or a key changes
        const retryFailed = () => {
            clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
                Array.from(failed.values()).forEach(({ message }) => showDecrypted(message));
                media.retry();
            }, RETRY_DELAY);
        };

        // Rejects if anything goes wrong, so a message is never sent unencrypted by accident.
        // This doesn't use async functions, because Hermes can lose what they return or throw
        const prepare = (channelId: string, content: string, uploads: object[] = [], editedId?: string): Promise<{ content: string; uploads: object[]; }> => {
            const refuse = (problem: string): never => {
                showToast(problem);
                throw new Error(problem);
            };
            // Discord sends failed messages again as they are
            let sealed: ReturnType<Engine["reopen"]>;
            let text = content;
            let wasEncrypted = false;

            return Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).then(() => isSecureText(content) ? waitForKeys() : undefined).then(() => {
                sealed = isSecureText(content) ? getEngine()?.reopen(channelId, content, editedId) : undefined;
                text = sealed?.text ?? content;
                // An edit of an encrypted message stays encrypted, also if encryption is off now
                wasEncrypted = sealed !== undefined || editedId !== undefined && decrypted.has(editedId);
                // Turned off here, so it doesn't matter whether there is a key
                const isOff = getSettings().chats[channelId]?.paused;
                return isOff && !wasEncrypted ? undefined : prepareSend(channelId);
            }).catch(error => {
                console.error("EncryptDMs", error);
                return refuse(NO_KEYS);
            }).then(chatKey => {
                // The key decides, because the engine could have stopped in the meantime
                if (!chatKey && !isEncrypting(channelId) && !wasEncrypted) return { content, uploads };
                if (!canEncrypt) refuse(UNSUPPORTED);
                if (chatKey === "no-members") refuse(NO_MEMBERS);
                if (chatKey === "blocked") {
                    openChat(channelId);
                    refuse(BLOCKED);
                }

                let encrypted: string;
                let fileKey: FileKey;
                if (typeof chatKey === "object") {
                    if (getByteLength(text) > MAX_TEXT_BYTES) refuse(TOO_LONG);
                    encrypted = sealed?.keyId === chatKey.keyId ? content : text && encryptForChat(channelId, text, chatKey, editedId);
                    fileKey = getEngine()!.startFile(channelId, chatKey);
                } else {
                    const key = getKey(channelId) || refuse(MISSING_KEY);
                    const isRetry = ENCRYPTED.test(text) && tryDecrypt(channelId, text) != null;
                    encrypted = !text || isRetry ? text : encrypt(text, key);
                    fileKey = key;
                }
                return media.encryptUploads(uploads, fileKey).then(encryptedUploads => ({ content: encrypted, uploads: encryptedUploads }), error => {
                    showToast(FAILED_FILE);
                    throw error;
                });
            });
        };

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
            if (!isOn && !isSecureChat(channelId) && !getKey(channelId)) return openKeyEditor(channelId);

            jsonStorage.set({ chats: { [channelId]: { key: getSettings().chats[channelId]?.key ?? "", paused: isOn } } });
            showToast(`Encryption is ${isOn ? "off" : "on"} in this chat`);
        };

        cleanup(
            () => clearTimeout(retryTimer),
            jsonStorage.subscribe(retryFailed),
            onModule("actions/MessageActionCreators.tsx", ({ default: actions }) => {
                // Everything that sends a message ends up in this function
                cleanup(valenced.patcher.instead(actions, "_sendMessage", ([channelId, message, options, ...rest], original) => {
                    return prepare(channelId, message.content, options?.attachmentsToUpload).then(({ content, uploads }) => {
                        const flags = uploads.some(media.isEncryptedUpload) ? withoutVoiceMessage(options.flags) : options?.flags;
                        const newOptions = uploads.length ? { ...options, flags, attachmentsToUpload: uploads } : options;
                        return original(channelId, { ...message, content }, newOptions, ...rest);
                    });
                }));
                cleanup(valenced.patcher.instead(actions, "editMessage", ([channelId, id, message, ...rest], original) =>
                    prepare(channelId, message.content, [], id)
                        .then(({ content }) => original(channelId, id, { ...message, content }, ...rest))
                ));
                canEncrypt = true;
            }),
            // Keeps the message in the text box if it can't be sent
            onModule("modules/chat_input/native/accessories/ChatInputSendUtils.tsx", exports => {
                cleanup(valenced.patcher.instead(exports, "chatInputHandleSendText", ([options, ...rest], original) => {
                    const problem = getProblem(options.params.channel.id);
                    if (problem === BLOCKED) openChat(options.params.channel.id);
                    return problem ? showToast(problem) : original(options, ...rest);
                }));
            }),
            onModule("modules/messages/native/renderer/RowGenerator.tsx", ({ default: RowManager }) => {
                cleanup(valenced.patcher.instead(RowManager.prototype, "generate", function (args, original) {
                    const row = original.apply(this, args);
                    const message: Message | undefined = args[0].message;
                    if (!message || !row?.message) return row;

                    const { ReferencedMessageStore } = valenced.discord.flux.Stores;
                    const repliedTo: Message | undefined = ReferencedMessageStore.getMessageByReference(message.messageReference)?.message;
                    // The chat can't change while it is being drawn
                    [message, repliedTo].filter(it => it && isEncrypted(it)).forEach(it => setTimeout(() => showDecrypted(it!), 0));

                    const isTextDecrypted = decrypted.get(message.id) === message.content;
                    const hasSealed = hasSealedFiles(message);
                    if (hasSealed) setTimeout(() => media.showFiles(message), 0);
                    if (isTextDecrypted) setTimeout(() => media.showPreviews(message), 0);

                    const isDecrypted = !isEncrypted(message) && !hasSealed;
                    const wasEncrypted = isTextDecrypted || media.hasDecryptedFiles(message);
                    if (isDecrypted ? wasEncrypted : isEncrypting(message.channel_id) || isSecureText(message.content)) {
                        const label = getStatus(message, isDecrypted);
                        row.message.edited = [row.message.edited, label].filter(Boolean).join(", ");
                    } else if (isDecrypted && isUnexpectedlyPlain(message)) {
                        row.message.edited = [row.message.edited, PLAIN].filter(Boolean).join(", ");
                    }
                    return row;
                }));
            }),
            addTrayButton("encrypt-dms", {
                label: "Encryption",
                icon: "LockIcon",
                useIsOn(channelId) {
                    jsonStorage.use();
                    return isEncrypting(channelId);
                },
                onPress: toggle
            }),
            addTrayButton("encrypt-dms-secure", { label: "Secure chat", icon: "ShieldIcon", onPress: openChat }),
            addTrayButton("encrypt-dms-key", { label: "Encryption key", icon: "KeyIcon", onPress: openKeyEditor }),
            addCommand("-5003", {
                name: "secure",
                description: "Start a secure chat here without a password, compare codes, or answer a warning",
                execute(_, channelId) { openChat(channelId); }
            }),
            addCommand("-5001", {
                name: "encrypt",
                description: "Set the key of this chat, or turn its encryption on and off",
                option: { name: "key", description: "Everyone in the chat needs exactly the same key" },
                execute(value, channelId) {
                    const key = value?.trim();
                    return key ? saveKey(channelId, key) : toggle(channelId);
                }
            }),
            // After the functions for sending, so nothing is sent unencrypted if this fails
            startSecureChats({
                getPassword: channelId => getSettings().chats[channelId]?.key,
                getCover: () => getSettings().coverText,
                onSecured: turnOn,
                onChange: retryFailed
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { TableRowGroup, TableSwitchRow, TextInput } = valenced.discord.design.Design;
        const { sharedKey, encryptEverything, previewEverySite, coverText } = jsonStorage.use() ?? defaultSettings;

        return (
            <Page>
                <Devices
                    getPasswords={() => getPasswords(jsonStorage.cache ?? defaultSettings)}
                    addPasswords={passwords => addPasswords(jsonStorage, passwords)}
                />
                <TextInput
                    label="What others see"
                    description="Messages of secure chats look like this for everybody who can't read them. It can be a phrase or an emoji"
                    defaultValue={coverText}
                    placeholder={DEFAULT_COVER}
                    maxLength={MAX_COVER}
                    onChange={(value: string) => jsonStorage.set({ coverText: value })}
                />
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
