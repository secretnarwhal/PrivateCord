/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Message, onModule, showChanges, showToast } from "./discord";
import { hasSealedFiles, startMedia, withoutVoiceMessage } from "./encryptedMedia";
import { Prepared, shared } from "./encryptionPlugins";

interface Shown {
    /** Nothing in it is encrypted for Discord's interface anymore, or never was */
    isReadable: boolean;
    /** By this plugin */
    isTextDecrypted: boolean;
    hasDecryptedFiles: boolean;
}

interface Options {
    /** Something that is only used by this plugin */
    id: string;
    cleanup(...callbacks: (() => void)[]): void;
    media: Omit<ReturnType<typeof startMedia>, "encryptUploads">;
    isEncrypted(content: string): boolean;
    decrypt(message: Message): string | undefined;
    /** Shown next to a message, like "edited" */
    getLabel(message: Message, shown: Shown): string | undefined;
    /** Why nothing can be sent in this chat now */
    getProblem(channelId: string): string | undefined;
    /** Encrypts what is sent. Nothing is sent if this rejects */
    prepare(channelId: string, content: string, uploads: object[], editedId?: string): Promise<Prepared>;
}

const RETRY_DELAY = 500;

/** Shows decrypted messages, and encrypts what is sent */
export function startMessages({ id: pluginId, cleanup, media, isEncrypted, decrypt, getLabel, getProblem, prepare }: Options) {
    const decrypted = shared.decrypted[pluginId] ??= new Map();
    /** Messages that couldn't be decrypted */
    const failed = new Map<string, Message>();
    let canEncrypt = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    /** What was decrypted can look like something encrypted, for example a hash */
    const isSealed = ({ id, content }: Message) =>
        isEncrypted(content) && !Object.values(shared.decrypted).some(texts => texts.get(id) === content);

    const showDecrypted = (message: Message) => {
        const { id, channel_id, content } = message;
        const text = decrypt(message);
        if (text === undefined) {
            failed.set(id, message);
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

    cleanup(
        () => clearTimeout(retryTimer),
        onModule("actions/MessageActionCreators.tsx", ({ default: actions }) => {
            // Everything that sends a message ends up in this function
            cleanup(valenced.patcher.instead(actions, "_sendMessage", ([channelId, message, options, ...rest], original) =>
                prepare(channelId, message.content, options?.attachmentsToUpload ?? []).then(({ content, uploads }) => {
                    const flags = uploads.some(media.isEncryptedUpload) ? withoutVoiceMessage(options.flags) : options?.flags;
                    const newOptions = uploads.length ? { ...options, flags, attachmentsToUpload: uploads } : options;
                    return original(channelId, { ...message, content }, newOptions, ...rest);
                })
            ));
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
                return problem ? showToast(problem) : original(options, ...rest);
            }));
        }),
        onModule("modules/messages/native/renderer/RowGenerator.tsx", ({ default: RowManager }) => {
            cleanup(valenced.patcher.instead(RowManager.prototype, "generate", function (args, original) {
                const [options, ...rest] = args;
                const given: Message & { sealedMessage?: Message; } | undefined = options.message;
                // The other plugin can have changed it already
                const message = given?.sealedMessage ?? given;
                const shown = message && media.getShownMessage(message, given!);
                const row = shown === given
                    ? original.apply(this, args)
                    : original.call(this, { ...options, message: Object.assign(shown!, { sealedMessage: message }) }, ...rest);
                if (!message || !row?.message) return row;
                if (row.message.attachments) row.message.attachments = media.usePictures(row.message.attachments);

                const { ReferencedMessageStore } = valenced.discord.flux.Stores;
                const repliedTo: Message | undefined = ReferencedMessageStore.getMessageByReference(message.messageReference)?.message;
                // The chat can't change while it is being drawn
                [message, repliedTo].filter(it => it && isSealed(it)).forEach(it => setTimeout(() => showDecrypted(it!), 0));

                const isTextDecrypted = decrypted.get(message.id) === message.content;
                const hasSealed = hasSealedFiles(message);
                if (hasSealed) setTimeout(() => media.showFiles(message), 0);
                if (isTextDecrypted) setTimeout(() => media.showPreviews(message), 0);

                const label = getLabel(message, {
                    isReadable: !isSealed(message) && !hasSealed,
                    isTextDecrypted,
                    hasDecryptedFiles: media.hasDecryptedFiles(message)
                });
                if (label) row.message.edited = [row.message.edited, label].filter(Boolean).join(", ");
                return row;
            }));
        })
    );

    return {
        canEncrypt: () => canEncrypt,
        wasEncrypted: (id: string | undefined) => id !== undefined && decrypted.has(id),
        /** Messages that are already on the screen aren't drawn again when a key changes */
        retry() {
            clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
                Array.from(failed.values()).forEach(showDecrypted);
                media.retry();
            }, RETRY_DELAY);
        }
    };
}

/** Tells the user why nothing was sent */
export function refuse(problem: string): never {
    showToast(problem);
    throw new Error(problem);
}
