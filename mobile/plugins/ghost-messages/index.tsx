/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addCommand, onModule } from "../../shared/discord";
import { addTrayButton } from "../../shared/tray";

interface Settings {
    everything: boolean;
    prefix: string;
}

const DELETE_DELAY = 500;
const defaultSettings: Settings = { everything: false, prefix: "" };

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        /** Messages of the /ghost command, which don't have the prefix */
        const commandMessages = new Set<string>();

        const withoutPrefix = (content: string) => {
            const prefix = jsonStorage.cache?.prefix.trim();
            if (prefix && content.startsWith(prefix)) return content.slice(prefix.length).trimStart() || undefined;
        };

        cleanup(
            onModule("actions/MessageActionCreators.tsx", ({ default: actions }) => {
                cleanup(valenced.patcher.instead(actions, "sendMessage", ([channelId, message, ...rest], original) => {
                    const ghostContent = withoutPrefix(message.content);
                    const isGhost = commandMessages.delete(message.content) || ghostContent != null || jsonStorage.cache?.everything;
                    const sending = original(channelId, { ...message, content: ghostContent ?? message.content }, ...rest);
                    if (!isGhost) return sending;

                    return sending.then((response: any) => {
                        const id = response?.body?.id;
                        if (id) setTimeout(() => actions.deleteMessage(channelId, id), DELETE_DELAY);
                        return response;
                    });
                }));
            }),
            addTrayButton("ghost-messages", {
                label: "Ghost mode",
                icon: "EyeSlashIcon",
                useIsOn: () => jsonStorage.use()?.everything ?? false,
                onPress: () => jsonStorage.set({ everything: !jsonStorage.cache?.everything })
            }),
            addCommand("-5002", {
                name: "ghost",
                description: "Send a message that deletes itself right after it arrives",
                option: { name: "message", description: "What to send", required: true },
                execute(message) {
                    commandMessages.add(message!);
                    return message;
                }
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { TableRowGroup, TableSwitchRow, TextInput } = valenced.discord.design.Design;
        const { everything, prefix } = jsonStorage.use() ?? defaultSettings;

        return (
            <Page>
                <TableRowGroup>
                    <TableSwitchRow
                        label="Ghost mode"
                        subLabel="Delete everything you send"
                        value={everything}
                        onValueChange={(value: boolean) => jsonStorage.set({ everything: value })}
                    />
                </TableRowGroup>
                <TextInput
                    label="Prefix"
                    description="Messages that start with this delete themselves"
                    defaultValue={prefix}
                    onChange={(value: string) => jsonStorage.set({ prefix: value })}
                />
            </Page>
        );
    }
});
