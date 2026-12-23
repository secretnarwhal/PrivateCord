/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addCommand, ENCRYPTED, Message, onModule, showContent, showToast } from "../../shared/discord";
import { openAlert } from "../../shared/sheets";
import { addTrayButton } from "../../shared/tray";

interface Settings {
    sharedKey: string;
    encryptEverything: boolean;
    /** Chats with their own key, by channel id */
    chats: Record<string, { key: string; paused: boolean; }>;
}

const defaultSettings: Settings = { sharedKey: "", encryptEverything: false, chats: {} };

const UNSUPPORTED = "Not sent: EncryptDMs doesn't work with this version of Discord. Turn off encryption to send";
const MISSING_KEY = "Not sent: there is no key for this chat. Set one with /encrypt, or turn off encryption";
const ATTACHMENTS = "Not sent: attachments can't be encrypted on Android yet. Remove them, or turn off encryption";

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
        /** Messages that no key fits, to not try again for every redraw */
        const failed = new Map<string, string>();
        let canEncrypt = false;

        const getSettings = () => jsonStorage.cache ?? defaultSettings;
        const getKey = (channelId: string) => getSettings().chats[channelId]?.key || getSettings().sharedKey;

        // The same rules as on desktop: a chat with its own key is always encrypted unless paused, others follow the setting
        const isEncrypting = (channelId: string) => {
            const chat = getSettings().chats[channelId];
            return chat ? !chat.paused : getSettings().encryptEverything;
        };

        const getProblem = (channelId: string, hasAttachments: boolean) => {
            if (!isEncrypting(channelId)) return;
            if (!canEncrypt) return UNSUPPORTED;
            if (!getKey(channelId)) return MISSING_KEY;
            if (hasAttachments) return ATTACHMENTS;
        };

        const tryDecrypt = (channelId: string, content: string) => {
            const { chats, sharedKey } = getSettings();
            const text = content.replace(/-/g, "+").replace(/_/g, "/");
            const keys = [chats[channelId]?.key, sharedKey].filter(Boolean);
            return keys.reduce<string | undefined>((result, key) => result ?? decrypt(text, key), undefined);
        };

        const showDecrypted = ({ id, channel_id, content }: Message) => {
            const attempt = JSON.stringify([getSettings().chats[channel_id]?.key, getSettings().sharedKey, content]);
            if (failed.get(id) === attempt) return;

            const text = tryDecrypt(channel_id, content);
            if (text == null) {
                failed.set(id, attempt);
                return;
            }
            decrypted.set(id, text);
            showContent(channel_id, id, text);
        };

        // Rejects if anything goes wrong, so a message is never sent unencrypted by accident.
        // This doesn't use async functions, because Hermes can lose what they return or throw
        const prepare = (channelId: string, content: string, hasAttachments: boolean, force = false) =>
            Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).then(() => {
                if (!force && !isEncrypting(channelId)) return content;

                const problem = getProblem(channelId, hasAttachments) ?? (getKey(channelId) ? undefined : MISSING_KEY);
                if (problem) {
                    showToast(problem);
                    throw new Error(problem);
                }
                // Discord sends failed messages again as they are
                const isRetry = isEncrypted({ content }) && tryDecrypt(channelId, content) != null;
                return !content || isRetry ? content : encrypt(content, getKey(channelId));
            });

        const toggle = (channelId: string, key: string | undefined) => {
            const { chats, encryptEverything } = getSettings();
            const chat = chats[channelId];
            if (key) {
                jsonStorage.set({ chats: { [channelId]: { key, paused: false } } });
                valenced.discord.flux.Stores.MessageStore.getMessages(channelId).toArray().filter(isEncrypted).forEach(showDecrypted);
                return showToast("Messages in this chat are encrypted now");
            }

            const state = isEncrypting(channelId) ? "off" : "on";
            if (chat) {
                jsonStorage.set({ chats: { [channelId]: { ...chat, paused: !chat.paused } } });
                showToast(`Encryption is ${state} in this chat`);
            } else {
                jsonStorage.set({ encryptEverything: !encryptEverything });
                showToast(`Encryption with the shared key is ${state}`);
            }
        };

        const openKeyEditor = (channelId: string) => {
            const { TextInput } = valenced.discord.design.Design;
            let key = "";
            openAlert("Encrypt this chat", (
                <TextInput
                    label="Key"
                    description="The other person has to use the same key"
                    autoFocus
                    onChange={(value: string) => { key = value.trim(); }}
                />
            ), "Encrypt", false, () => key && toggle(channelId, key));
        };

        cleanup(
            onModule("actions/MessageActionCreators.tsx", ({ default: actions }) => {
                // Everything that sends a message ends up in this function
                cleanup(valenced.patcher.instead(actions, "_sendMessage", ([channelId, message, options, ...rest], original) => {
                    const hasAttachments = !!options?.attachmentsToUpload?.length;
                    return prepare(channelId, message.content, hasAttachments)
                        .then(content => original(channelId, { ...message, content }, options, ...rest));
                }));
                cleanup(valenced.patcher.instead(actions, "editMessage", ([channelId, id, message, ...rest], original) =>
                    prepare(channelId, message.content, false, decrypted.has(id))
                        .then(content => original(channelId, id, { ...message, content }, ...rest))
                ));
                canEncrypt = true;
            }),
            // Keeps the message in the text box if it can't be sent
            onModule("modules/chat_input/native/accessories/ChatInputSendUtils.tsx", exports => {
                cleanup(valenced.patcher.instead(exports, "chatInputHandleSendText", ([options, ...rest], original) => {
                    const { channel, hasAttachmentsToUpload } = options.params;
                    const problem = getProblem(channel.id, hasAttachmentsToUpload);
                    return problem ? showToast(problem) : original(options, ...rest);
                }));
            }),
            onModule("modules/messages/native/renderer/RowGenerator.tsx", ({ default: RowManager }) => {
                cleanup(valenced.patcher.instead(RowManager.prototype, "generate", function (args, original) {
                    const row = original.apply(this, args);
                    const message: Message | undefined = args[0].message;
                    if (!message || !row?.message) return row;

                    if (decrypted.get(message.id) === message.content) {
                        row.message.edited = `${row.message.edited ?? ""} (encrypted)`.trim();
                    } else if (isEncrypted(message)) {
                        // The chat can't change while it is being drawn
                        setTimeout(() => showDecrypted(message), 0);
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
                onPress: channelId => getKey(channelId) || isEncrypting(channelId) ? toggle(channelId, undefined) : openKeyEditor(channelId)
            }),
            addCommand("-5001", {
                name: "encrypt",
                description: "Set the key of this chat, or turn its encryption on and off",
                option: { name: "key", description: "The other person has to use the same key" },
                execute(key, channelId) {
                    toggle(channelId, key?.trim());
                }
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { TableRowGroup, TableSwitchRow, TextInput } = valenced.discord.design.Design;
        const { sharedKey, encryptEverything } = jsonStorage.use() ?? defaultSettings;

        return (
            <Page>
                <TextInput
                    label="Shared key"
                    description="For chats that don't have their own key. Use /encrypt in a chat to give it one"
                    defaultValue={sharedKey}
                    secureTextEntry
                    onChange={(value: string) => jsonStorage.set({ sharedKey: value })}
                />
                <TableRowGroup>
                    <TableSwitchRow
                        label="Encrypt with the shared key"
                        subLabel="Encrypt what you send in every chat that doesn't have its own key"
                        value={encryptEverything}
                        onValueChange={(value: boolean) => jsonStorage.set({ encryptEverything: value })}
                    />
                </TableRowGroup>
            </Page>
        );
    }
});
