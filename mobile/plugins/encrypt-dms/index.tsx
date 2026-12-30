/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addCommand, ENCRYPTED, Message, onModule, showChanges, showToast } from "../../shared/discord";
import { openAlert } from "../../shared/sheets";
import { addTrayButton } from "../../shared/tray";
import { hasSealedFiles, startMedia, withoutVoiceMessage } from "./media";

interface Settings {
    sharedKey: string;
    /** For chats that encryption was never turned on or off in */
    encryptEverything: boolean;
    previewEverySite: boolean;
    /** Chats with their own state, by channel id. Those without a key use the shared one */
    chats: Record<string, { key: string; paused: boolean; }>;
}

const defaultSettings: Settings = { sharedKey: "", encryptEverything: false, previewEverySite: false, chats: {} };

const UNSUPPORTED = "Not sent: EncryptDMs doesn't work with this version of Discord. Turn off encryption to send";
const MISSING_KEY = "Not sent: there is no key for this chat. Set one in the tray or with /encrypt, or turn off encryption";
const FAILED_FILE = "Not sent: a file couldn't be encrypted. It may be too big";

const RETRY_DELAY = 500;
/** Keys have to match exactly, so the keyboard can't change them */
const KEY_INPUT = { autoCapitalize: "none", autoComplete: "off", autoCorrect: false };

const isEncrypted = ({ content }: { content: string; }) => ENCRYPTED.test(content);

const encrypt = (text: string, key: string): string =>
    valenced.modules.native.callNativeMethodSync("privatecord.encrypt-dms.encrypt", [text, key]);

/** Returns undefined if the key doesn't fit */
const decrypt = (text: string, key: string): string | undefined =>
    valenced.modules.native.callNativeMethodSync("privatecord.encrypt-dms.decrypt", [text, key]) ?? undefined;

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        /** Messages that are shown decrypted, with what they were decrypted to */
        const decrypted = new Map<string, string>();
        /** Messages that none of the keys fit, to only try again if something changed */
        const failed = new Map<string, { message: Message; attempt: string; }>();
        let canEncrypt = false;
        let retryTimer: ReturnType<typeof setTimeout> | undefined;

        const getSettings = () => jsonStorage.cache ?? defaultSettings;
        const getKey = (channelId: string) => getSettings().chats[channelId]?.key || getSettings().sharedKey;

        const isEncrypting = (channelId: string) => {
            const chat = getSettings().chats[channelId];
            return chat ? !chat.paused : getSettings().encryptEverything;
        };

        const getProblem = (channelId: string) => {
            if (!isEncrypting(channelId)) return;
            if (!canEncrypt) return UNSUPPORTED;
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

        const showDecrypted = (message: Message) => {
            const { id, channel_id, content } = message;
            const attempt = JSON.stringify([getReceiveKeys(channel_id), content]);
            if (failed.get(id)?.attempt === attempt) return;

            const text = tryDecrypt(channel_id, content);
            if (text == null) {
                failed.set(id, { message, attempt });
                return;
            }
            failed.delete(id);
            decrypted.set(id, text);

            const { MessageStore, ReferencedMessageStore } = valenced.discord.flux.Stores;
            if (MessageStore.getMessage(channel_id, id)?.content === content) showChanges(channel_id, id, { content: text });
            // Previews of replies have their own copy of the message
            if (ReferencedMessageStore.getMessage(channel_id, id)?.message?.content === content) {
                showChanges(channel_id, id, { content: text }, "ReferencedMessageStore");
            }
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
        const prepare = (channelId: string, content: string, uploads: object[] = [], force = false): Promise<{ content: string; uploads: object[]; }> =>
            Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).then(() => {
                if (!force && !isEncrypting(channelId)) return { content, uploads };

                const problem = getProblem(channelId) ?? (getKey(channelId) ? undefined : MISSING_KEY);
                if (problem) {
                    showToast(problem);
                    throw new Error(problem);
                }
                // Discord sends failed messages again as they are
                const isRetry = isEncrypted({ content }) && tryDecrypt(channelId, content) != null;
                const key = getKey(channelId);
                const encrypted = !content || isRetry ? content : encrypt(content, key);
                return media.encryptUploads(uploads, key).then(encryptedUploads => ({ content: encrypted, uploads: encryptedUploads }), error => {
                    showToast(FAILED_FILE);
                    throw error;
                });
            });

        const saveKey = (channelId: string, key: string) => {
            const paused = !key && !getSettings().sharedKey;
            jsonStorage.set({ chats: { [channelId]: { key, paused } } });
            showToast(paused ? "Encryption is off in this chat" : "Messages in this chat are encrypted now");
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
                    prepare(channelId, message.content, [], decrypted.has(id))
                        .then(({ content }) => original(channelId, id, { ...message, content }, ...rest))
                ));
                canEncrypt = true;
            }),
            // Keeps the message in the text box if it can't be sent
            onModule("modules/chat_input/native/accessories/ChatInputSendUtils.tsx", exports => {
                cleanup(valenced.patcher.instead(exports, "chatInputHandleSendText", ([options, ...rest], original) => {
                    const problem = getProblem(options.params.channel.id);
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
                    if (isDecrypted ? wasEncrypted : isEncrypting(message.channel_id)) {
                        const label = isDecrypted ? "encrypted" : "not decrypted";
                        row.message.edited = [row.message.edited, label].filter(Boolean).join(", ");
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
