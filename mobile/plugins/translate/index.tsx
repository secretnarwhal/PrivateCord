/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isEncryptedText } from "../../../src/plugins/secureChats/protocol/messages";
import { GoogleLanguages } from "../../../src/plugins/translate/languages";
import { ENCRYPTED, Message, onModule, showChanges, showToast } from "../../shared/discord";
import { closeSheets, openSheet } from "../../shared/sheets";
import { addTrayButton } from "../../shared/tray";

interface Settings {
    /** Languages, as Google's codes */
    receivedOutput: string;
    sentOutput: string;
    translateSent: boolean;
    translateReceived: boolean;
}

interface Translation {
    /** What was translated, to notice edits */
    original: string;
    text: string;
    language: string;
}

type MessageRecord = Message & { author: { id: string; }; set(key: string, value: string): MessageRecord; };

const defaultSettings: Settings = { receivedOutput: "en", sentOutput: "en", translateSent: false, translateReceived: false };

const languages: Record<string, string> = GoogleLanguages;
// Single links, like GIFs, and encrypted messages would break
const canTranslate = (content: string) => !!content && !/^https?:\/\/\S+$/.test(content) && !ENCRYPTED.test(content) && !isEncryptedText(content);

function translate(text: string, target: string): Promise<{ translation: string; sourceLanguage: string; }> {
    const params = {
        "params.client": "gtx",
        dataTypes: "TRANSLATION",
        key: "AIzaSyDLEeFI5OtFBwYBIoK_jj5m32rZK5CkCXA", // The same public key as on desktop
        "query.sourceLanguage": "auto",
        "query.targetLanguage": target,
        "query.text": text
    };
    const query = Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
    return fetch(`https://translate-pa.googleapis.com/v1/translate?${query}`).then(response => {
        if (!response.ok) throw new Error(`Google Translate answered with ${response.status}`);
        return response.json();
    });
}

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        const translations = new Map<string, Translation>();
        /** What was already translated on its own, to not do it again for every redraw */
        const seen = new Map<string, string>();

        const getSettings = () => jsonStorage.cache ?? defaultSettings;
        const getContent = ({ channel_id, id }: Message): string | undefined =>
            valenced.discord.flux.Stores.MessageStore.getMessage(channel_id, id)?.content;

        const redraw = (message: Message) => {
            const content = getContent(message);
            if (content != null) showChanges(message.channel_id, message.id, { content });
        };

        const showTranslation = (message: Message, isAutomatic: boolean) => {
            const original = getContent(message);
            if (!original) return;

            const { receivedOutput } = getSettings();
            translate(original, receivedOutput).then(({ translation: text, sourceLanguage }) => {
                if (isAutomatic && (sourceLanguage === receivedOutput || text === original)) return;
                translations.set(message.id, { original, text, language: languages[sourceLanguage] ?? sourceLanguage });
                redraw(message);
            }).catch(() => {
                if (!isAutomatic) showToast("Couldn't translate this message");
            });
        };

        cleanup(
            onModule("actions/MessageActionCreators.tsx", ({ default: actions }) => {
                // EncryptDMs and SecureChats start before this plugin, so this gets the text before it is encrypted
                cleanup(valenced.patcher.instead(actions, "_sendMessage", ([channelId, message, ...rest], original) => {
                    const { translateSent, sentOutput } = getSettings();
                    if (!translateSent || !canTranslate(message.content)) return original(channelId, message, ...rest);

                    return translate(message.content, sentOutput)
                        .then(({ translation }) => translation, () => {
                            showToast("Couldn't translate your message. It was sent as you wrote it");
                            return message.content;
                        })
                        .then(content => original(channelId, { ...message, content }, ...rest));
                }));
            }),
            onModule("modules/messages/native/renderer/RowGenerator.tsx", ({ default: RowManager }) => {
                cleanup(valenced.patcher.instead(RowManager.prototype, "generate", function ([row, ...rest], original) {
                    const message: MessageRecord | undefined = row.message;
                    if (!message?.content) return original.call(this, row, ...rest);

                    const { content, id } = message;
                    const isOwn = message.author.id === valenced.discord.flux.Stores.UserStore.getCurrentUser()?.id;
                    if (getSettings().translateReceived && !isOwn && seen.get(id) !== content && canTranslate(content)) {
                        seen.set(id, content);
                        showTranslation(message, true);
                    }

                    const translation = translations.get(id);
                    if (translation?.original !== content) return original.call(this, row, ...rest);

                    const quote = translation.text.replace(/^/gm, "> ");
                    const translated = message.set("content", `${content}\n${quote}\n-# Translated from ${translation.language}`);
                    return original.call(this, { ...row, message: translated }, ...rest);
                }));
            }),
            onModule("modules/messages/native/long_press/LongPressMessageActionSheet.tsx", exports => {
                cleanup(valenced.patcher.instead(exports, "default", (args, original) => {
                    const sheet = original(...args);
                    const { message } = args[0];
                    if (!message || !canTranslate(message.content)) return sheet;

                    const { cloneElement } = valenced.react.React;
                    const { ActionSheetRow } = valenced.discord.design.Design;
                    const { TableRowAssetIcon } = valenced.components;
                    const rows = sheet.props.children;
                    const isTranslated = translations.has(message.id);

                    return cloneElement(sheet, {}, cloneElement(rows, {}, rows.props.children,
                        <ActionSheetRow.Group hasIcons>
                            <ActionSheetRow
                                label={isTranslated ? "Hide Translation" : "Translate"}
                                icon={<TableRowAssetIcon name="LanguageIcon" />}
                                onPress={() => {
                                    closeSheets();
                                    if (!isTranslated) return showTranslation(message, false);
                                    translations.delete(message.id);
                                    redraw(message);
                                }}
                            />
                        </ActionSheetRow.Group>
                    ));
                }));
            }),
            addTrayButton("translate", {
                label: "Auto-translate",
                icon: "LanguageIcon",
                useIsOn: () => jsonStorage.use()?.translateSent ?? false,
                onPress: () => jsonStorage.set({ translateSent: !getSettings().translateSent })
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { TableRadioGroup, TableRadioRow, TableRow, TableRowGroup, TableSwitchRow } = valenced.discord.design.Design;
        const { receivedOutput, sentOutput, translateSent, translateReceived } = jsonStorage.use() ?? defaultSettings;

        const LanguageRow = ({ label, setting, value }: { label: string; setting: "receivedOutput" | "sentOutput"; value: string; }) => (
            <TableRow
                label={label}
                subLabel={languages[value]}
                arrow
                onPress={() => openSheet(label, (
                    <TableRadioGroup
                        defaultValue={value}
                        onChange={(language: string) => {
                            closeSheets();
                            jsonStorage.set({ [setting]: language });
                        }}
                    >
                        {Object.entries(languages).filter(([code]) => code !== "auto").map(([code, name]) => (
                            <TableRadioRow key={code} value={code} label={name} />
                        ))}
                    </TableRadioGroup>
                ))}
            />
        );

        return (
            <Page>
                <TableRowGroup title="What you send">
                    <TableSwitchRow
                        label="Auto-translate"
                        subLabel="The text is sent to Google first, also if it is encrypted afterwards"
                        value={translateSent}
                        onValueChange={(value: boolean) => jsonStorage.set({ translateSent: value })}
                    />
                    <LanguageRow label="Send in" setting="sentOutput" value={sentOutput} />
                </TableRowGroup>
                <TableRowGroup title="What you get">
                    <TableSwitchRow
                        label="Auto-translate"
                        subLabel="Every message that you see is sent to Google, also decrypted ones"
                        value={translateReceived}
                        onValueChange={(value: boolean) => jsonStorage.set({ translateReceived: value })}
                    />
                    <LanguageRow label="Translate to" setting="receivedOutput" value={receivedOutput} />
                </TableRowGroup>
            </Page>
        );
    }
});
