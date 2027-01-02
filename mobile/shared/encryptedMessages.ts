/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createSender } from "../../src/plugins/secureChats/protocol/parts";
import { Message, onModule, showChanges, showToast } from "./discord";
import { hasSealedFiles, startMedia, withoutVoiceMessage } from "./encryptedMedia";
import { Part, Prepared, shared } from "./encryptionPlugins";
import { attempt, getBoxText, isStillThere, keepUnsent, notePress } from "./unsent";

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
    /** Whether messages that are sent now have to be encrypted */
    isEncrypting(channelId: string): boolean;
    /** Called before Discord empties the text box. Rejects if nothing can be sent in this chat now, and returns nothing if there is nothing to wait for */
    check(channelId: string): Promise<unknown> | undefined;
    /** The text of a message that was encrypted already, because Discord sends failed messages again as they are */
    open(channelId: string, content: string): string | undefined;
    /** Encrypts what is sent. Nothing is sent if this rejects */
    prepare(channelId: string, content: string, uploads: object[], editedId?: string, part?: Part): Promise<Prepared>;
}

const RETRY_DELAY = 500;
const NOT_SENT = "Not sent";

/** Shows decrypted messages, and encrypts what is sent */
export function startMessages({ id: pluginId, cleanup, media, isEncrypted, decrypt, getLabel, isEncrypting, check, open, prepare }: Options) {
    const decrypted = shared.decrypted[pluginId] ??= new Map();
    /** Messages that couldn't be decrypted */
    const failed = new Map<string, Message>();
    let canEncrypt = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const sendInOrder = createSender();
    /** Chats where the text box waits for an answer */
    const checking = new Set<string>();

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

    const giveBack = (channelId: string, text: string, uploads: object[], error: Error): Promise<never> =>
        keepUnsent(channelId, open(channelId, text) ?? text, uploads).then(where => {
            showToast([getReason(error), where].filter(Boolean).join(". "));
            throw error;
        });

    const send = (channelId: string, message: { content: string; }, options: any, post: (message: object, options: any) => Promise<any>) => {
        const files: object[] = options?.attachmentsToUpload ?? [];
        const mustEncrypt = isEncrypting(channelId);
        return sendInOrder(channelId, message.content, {
            prepare: (text: string, isFirst: boolean) =>
                new Promise<Prepared>(resolve => { resolve(prepare(channelId, text, files, undefined, isFirst && !mustEncrypt ? "any" : "encrypted")); }).catch(error => giveBack(channelId, text, files, error)),
            post({ content, uploads }: Prepared, isFirst: boolean, isLast: boolean) {
                let newOptions = options;
                // A reply, stickers and the like belong to the first part, and files to the last one
                if (!isFirst) newOptions = { ...newOptions, messageReference: undefined, stickerIds: undefined, poll: undefined, nonce: undefined };
                if (!isLast) newOptions = { ...newOptions, attachmentsToUpload: undefined };
                else if (uploads.length) newOptions = { ...newOptions, flags: uploads.some(media.isEncryptedUpload) ? withoutVoiceMessage(options.flags) : options.flags, attachmentsToUpload: uploads };
                return post({ ...message, content }, newOptions);
            },
            giveBack({ prepared, text, rest, isUnanswered }: { prepared: Prepared; text: string; rest: string; isUnanswered: boolean; }) {
                // Discord keeps messages that failed in the chat, where they can be sent again
                const sentTexts = [prepared.content, open(channelId, prepared.content)];
                const hasFailed = attempt(() => valenced.discord.flux.Stores.MessageStore.getMessages(channelId)._array
                    .some(({ state, content }: any) => state === "SEND_FAILED" && sentTexts.includes(content)));
                if (isUnanswered) return giveBack(channelId, rest, files, new Error("Not sent completely: Discord didn't answer, so check what arrived"));
                return hasFailed
                    ? giveBack(channelId, rest, files, new Error("Not sent completely: tap the message that failed to send it again. This is for what comes after it"))
                    : giveBack(channelId, text, files, new Error("Not sent completely: Discord refused a part of your message"));
            }
        });
    };

    /** Discord only empties the text box in sendNow, so everything stays there until the message can be encrypted */
    const sendFromBox = (options: any, sendNow: () => unknown) => {
        const press = notePress(options);
        const { channelId } = press;
        if (checking.has(channelId)) return showToast("The keys of this chat are still being checked. Your message is sent after that");
        const checked = check(channelId);
        if (!checked) return sendNow();

        const text = getBoxText(press);
        checking.add(channelId);
        checked.then(() => {
            if (!isStillThere(press)) refuse("Not sent: you left the chat before its keys were checked");
            const newText = getBoxText(press);
            if (text && !newText) return giveBack(channelId, text, [], new Error("Not sent: the text box was emptied before the keys of this chat were checked"));
            if (newText !== text) refuse("Not sent: the text changed before the keys of this chat were checked. Send it again");
            sendNow();
        }).catch(error => {
            console.error("PrivateCord", error);
            if (!isRefused(error)) showToast(getReason(error));
        }).then(() => { checking.delete(channelId); });
    };

    cleanup(
        () => clearTimeout(retryTimer),
        onModule("actions/MessageActionCreators.tsx", ({ default: actions }) => {
            // Everything that sends a message ends up in this function
            cleanup(valenced.patcher.instead(actions, "_sendMessage", ([channelId, message, options, ...rest], original) =>
                send(channelId, message, options, (newMessage, newOptions) => original(channelId, newMessage, newOptions, ...rest))
            ));
            cleanup(valenced.patcher.instead(actions, "editMessage", ([channelId, id, message, ...rest], original) =>
                prepare(channelId, message.content, [], id)
                    .then(({ content }) => original(channelId, id, { ...message, content }, ...rest))
            ));
            canEncrypt = true;
        }),
        // Keeps the message in the text box until it can be sent
        onModule("modules/chat_input/native/accessories/ChatInputSendUtils.tsx", exports => {
            cleanup(valenced.patcher.instead(exports, "chatInputHandleSendText", ([options, ...rest], original) => {
                const sendNow = () => original(options, ...rest);
                return options?.params?.channel?.id ? sendFromBox(options, sendNow) : sendNow();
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
        /** Also if it was never decrypted here */
        wasEncrypted: (channelId: string, id: string | undefined) => id !== undefined
            && (decrypted.has(id) || isEncrypted(valenced.discord.flux.Stores.MessageStore.getMessage(channelId, id)?.content ?? "")),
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

const isRefused = (error: any) => String(error?.message).startsWith(NOT_SENT);
const getReason = (error: any): string => isRefused(error) ? error.message : `${NOT_SENT}: something went wrong while encrypting`;

/** Tells the user why nothing was sent. The problem has to start with "Not sent" */
export function refuse(problem: string): never {
    showToast(problem);
    throw new Error(problem);
}
