/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface Attachment {
    id: string;
    filename: string;
    url: string;
    size: number;
    flags?: number;
}

export interface Message {
    id: string;
    channel_id: string;
    content: string;
    /** 0 for normal messages, 19 for replies, others for calls and the like */
    type: number;
    /** Missing in messages that are shown for the first time. "SENDING" and "SEND_FAILED" only exist on this device */
    state?: string;
    flags: number;
    author: { id: string; };
    timestamp: Date;
    editedTimestamp?: Date | null;
    attachments: Attachment[];
    embeds: object[];
    messageReference?: { channel_id: string; message_id: string; };
}

interface Command {
    name: string;
    description: string;
    option?: { name: string; description: string; required?: boolean; };
    /** Gets the option's value. The returned text is sent as a message */
    execute(value: string | undefined, channelId: string): string | void;
}

// The shortest encrypted message has 28 bytes
export const ENCRYPTED = /^(?:[\w+/-]{4}){9,}(?:[\w+/-]{4}|[\w+/-]{3}=|[\w+/-]{2}==)$/;

const CHAT_COMMAND = 1;
const STRING_OPTION = 3;
/** Sends the text that the command returns */
const BUILT_IN_TEXT = 1;
const BUILT_IN_SECTION = "-1";

export const onModule = (path: string, callback: (exports: any, id: number) => void) =>
    valenced.discord.utils.modules.finders.getModuleWithImportedPath(path, callback);

export const showToast = (text: string) => valenced.discord.actions.ToastActionCreators.open("PRIVATECORD", { text });

type Changes = Partial<Pick<Message, "content" | "flags" | "attachments" | "embeds">>;

/** Returns a changed copy, also of an object with a class */
export const withChanges = <T extends object>(object: T, changes: Partial<T>): T => Object.assign(Object.create(Object.getPrototypeOf(object)), object, changes);

/** Changes how a message is shown. This isn't dispatched, because Discord would save it to its database */
export function showChanges(channelId: string, id: string, changes: Changes, store: "MessageStore" | "ReferencedMessageStore" = "MessageStore") {
    const type = "MESSAGE_UPDATE";
    valenced.discord.common.flux.Dispatcher._actionHandlers.getOrderedActionHandlers({ type })
        .find((handler: any) => handler.name === store)
        .actionHandler({ type, message: { id, channel_id: channelId, ...changes } });
    valenced.discord.flux.Stores[store].emitChange();
}

/** For what is only known while it is drawn */
export function redraw({ id, channel_id }: Message) {
    const current: Message | undefined = valenced.discord.flux.Stores.MessageStore.getMessage(channel_id, id);
    if (current) showChanges(channel_id, id, { attachments: [...current.attachments] });
}

/** The id has to be unique, Discord's own commands have small negative ones */
export function addCommand(id: string, { name, description, option, execute }: Command) {
    const command = {
        id,
        applicationId: BUILT_IN_SECTION,
        type: CHAT_COMMAND,
        inputType: BUILT_IN_TEXT,
        untranslatedName: name,
        displayName: name,
        untranslatedDescription: description,
        displayDescription: description,
        options: option ? [{ ...option, type: STRING_OPTION, displayName: option.name, displayDescription: option.description }] : [],
        execute(values: { value: string; }[], { channel }: { channel: { id: string; }; }) {
            const content = execute(values[0]?.value, channel.id);
            if (content) return { content };
        }
    };

    let unpatch: (() => void) | undefined;
    const stopWaiting = onModule("modules/application_commands/ApplicationCommandBuiltIns.tsx", exports => {
        unpatch = valenced.patcher.instead(exports, "getBuiltInCommands", (args, original) => {
            const commands = original(...args);
            return [args[0]].flat().includes(CHAT_COMMAND) ? [...commands, command] : commands;
        });
    });
    return () => {
        stopWaiting();
        unpatch?.();
    };
}
