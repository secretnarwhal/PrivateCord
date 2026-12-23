/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { openAlert } from "../../shared/alert";
import { Message, onModule, showContent } from "../../shared/discord";

interface Edit {
    channelId: string;
    content: string;
    original: string;
}

interface Settings {
    /** By message ID */
    edits: Record<string, Edit>;
    keepEdits: boolean;
}

interface EditableMessage extends Message {
    type: number;
    state: string;
    flags: number;
}

const defaultSettings: Settings = { edits: {}, keepEdits: true };

// Normal messages, replies and answers of bots to commands
const EDITABLE_TYPES = [0, 19, 20, 23];
/** These messages don't show their content */
const IS_COMPONENTS_V2 = 1 << 15;

const canEdit = ({ type, state, flags }: EditableMessage) =>
    EDITABLE_TYPES.includes(type) && state === "SENT" && !(flags & IS_COMPONENTS_V2);

const getShownContent = (channelId: string, id: string): string | undefined =>
    valenced.discord.flux.Stores.MessageStore.getMessage(channelId, id)?.content;

function restore(edits: Settings["edits"]) {
    Object.entries(edits).forEach(([id, { channelId, original }]) => showContent(channelId, id, original));
}

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        const getEdits = () => jsonStorage.cache?.edits ?? {};
        const saveEdits = (edits: Settings["edits"]) => jsonStorage.set({ ...jsonStorage.cache!, edits }, true);

        jsonStorage.get().then(({ keepEdits }) => {
            if (!keepEdits) saveEdits({});
        });

        const restoreMessage = (id: string) => {
            const { [id]: edit, ...others } = getEdits();
            saveEdits(others);
            restore({ [id]: edit });
        };

        const openEditor = ({ id, channel_id: channelId }: Message) => {
            const { TextArea } = valenced.discord.design.Design;
            const shown = getShownContent(channelId, id) ?? "";
            let content = shown;

            openAlert("Edit Locally", (
                <TextArea
                    label="Only you see this"
                    defaultValue={shown}
                    autoFocus
                    onChange={(changed: string) => { content = changed; }}
                />
            ), "Save", false, () => {
                const original = getEdits()[id]?.original ?? shown;
                if (content === original) return getEdits()[id] && restoreMessage(id);

                saveEdits({ ...getEdits(), [id]: { channelId, content, original } });
                showContent(channelId, id, content);
            });
        };

        cleanup(
            onModule("modules/messages/native/long_press/LongPressMessageActionSheet.tsx", exports => {
                cleanup(valenced.patcher.instead(exports, "default", (args, original) => {
                    const sheet = original(...args);
                    const { message } = args[0];
                    if (!message || !canEdit(message) || !jsonStorage.cache) return sheet;

                    const { cloneElement } = valenced.react.React;
                    const { ActionSheetRow } = valenced.discord.design.Design;
                    const { TableRowAssetIcon } = valenced.components;
                    const rows = sheet.props.children;

                    return cloneElement(sheet, {}, cloneElement(rows, {}, rows.props.children,
                        <ActionSheetRow.Group hasIcons>
                            <ActionSheetRow
                                label="Edit Locally"
                                icon={<TableRowAssetIcon name="PencilIcon" />}
                                onPress={() => openEditor(message)}
                            />
                            {getEdits()[message.id] && (
                                <ActionSheetRow
                                    label="Restore Original"
                                    variant="danger"
                                    icon={<TableRowAssetIcon name="RefreshIcon" variant="danger" />}
                                    onPress={() => {
                                        valenced.discord.actions.ActionSheetActionCreators.hideAllActionSheets();
                                        restoreMessage(message.id);
                                    }}
                                />
                            )}
                        </ActionSheetRow.Group>
                    ));
                }));
            }),
            onModule("modules/messages/native/renderer/RowGenerator.tsx", ({ default: RowManager }) => {
                cleanup(valenced.patcher.instead(RowManager.prototype, "generate", function (args, original) {
                    const message: Message | undefined = args[0].message;
                    if (message && getEdits()[message.id] && getEdits()[message.id].content !== message.content) {
                        // The chat can't change while it is being drawn
                        setTimeout(() => {
                            const edit = getEdits()[message.id];
                            const shown = getShownContent(message.channel_id, message.id);
                            if (!edit || shown == null || shown === edit.content) return;
                            // It was just loaded, or its author changed it
                            if (shown !== edit.original) saveEdits({ ...getEdits(), [message.id]: { ...edit, original: shown } });
                            showContent(message.channel_id, message.id, edit.content);
                        }, 0);
                    }
                    return original.apply(this, args);
                }));
            }),
            () => restore(getEdits())
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { Button, TableRowGroup, TableSwitchRow } = valenced.discord.design.Design;
        const { edits, keepEdits } = jsonStorage.use() ?? defaultSettings;
        const count = Object.keys(edits).length;

        return (
            <Page>
                <TableRowGroup>
                    <TableSwitchRow
                        label="Keep edits"
                        subLabel="Turn this off to have them last until you restart Discord"
                        value={keepEdits}
                        onValueChange={(value: boolean) => jsonStorage.set({ keepEdits: value })}
                    />
                </TableRowGroup>
                <Button
                    text={`Restore all edited messages (${count})`}
                    variant="destructive"
                    disabled={!count}
                    onPress={() => {
                        jsonStorage.set({ edits: {}, keepEdits }, true);
                        restore(edits);
                    }}
                />
            </Page>
        );
    }
});
