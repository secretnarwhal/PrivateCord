/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isEncryptedText, MAX_TEXT_BYTES } from "../../src/plugins/secureChats/protocol/messages";
import { createSender } from "../../src/plugins/secureChats/protocol/parts";
import { splitText } from "../../src/plugins/secureChats/protocol/split";
import { getLocalMessageEvent, getWaitingLabel, showWaiting } from "../../src/plugins/secureChats/protocol/waiting";
import { Message, onModule, redraw, showChanges, showToast, withChanges } from "./discord";
import { getSealedFiles, hasSealedFiles, startMedia, withoutVoiceMessage } from "./encryptedMedia";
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
    /** Shown in place of a message that can't be decrypted (yet). Only what is drawn changes, and never the message */
    getProblem?(message: Message): string | undefined;
    /** Shown next to a message, like "edited" */
    getLabel(message: Message, shown: Shown): string | undefined;
    /** Whether messages that are sent now have to be encrypted */
    isEncrypting(channelId: string): boolean;
    /** The same, or that isn't known yet. Messages are shown in the chat while they wait for that */
    mayEncrypt(channelId: string): boolean;
    /** Whether the user turned encryption off */
    isOff(channelId: string): boolean;
    /** Called before Discord empties the text box. Rejects if nothing can be sent in this chat now, and returns nothing if there is nothing to wait for */
    check(channelId: string): Promise<unknown> | undefined;
    /** The text of a message that was encrypted already, because Discord sends failed messages again as they are */
    open(channelId: string, content: string): string | undefined;
    /** Encrypts what is sent. Nothing is sent if this rejects */
    prepare(channelId: string, content: string, uploads: object[], editedId?: string, part?: Part): Promise<Prepared>;
}

/** What Discord gets to draw a row with */
export type DrawnMessage = Message & {
    /** The one that it really has */
    sealedMessage?: Message;
};

const RETRY_DELAY = 250;
const NOT_SENT = "Not sent";
const TURNED_OFF = "Not sent: encryption was turned off before this was encrypted";
/** Messages are decrypted before they are drawn, so that the encrypted text is never seen. If there are many, the chat doesn't wait for all of them */
const DRAW_LIMIT_MS = 30;

const dispatch = (event: object) => { valenced.discord.common.flux.Dispatcher.dispatch(event); };
const isSent = ({ state }: Message) => state !== "SENDING" && state !== "SEND_FAILED";

/** Shows decrypted messages, and encrypts what is sent */
export function startMessages({ id: pluginId, cleanup, media, isEncrypted, decrypt, getProblem, getLabel, isEncrypting, mayEncrypt, isOff, check, open, prepare }: Options) {
    const decrypted = shared.decrypted[pluginId] ??= new Map();
    /** Messages that couldn't be decrypted */
    const failed = new Map<string, Message>();
    /** What was drawn in place of them */
    const problems = new Map<string, string>();
    let drawMs = 0;
    let canEncrypt = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const sendInOrder = createSender();
    const waitingMessages = shared.waiting ??= new Map();
    const sealedTexts = shared.sealedTexts ??= new Map();
    const sealedFiles = shared.sealedFiles ??= new Map();
    let stop!: (reason: Error) => void;
    const stopped = new Promise<never>((_, reject) => { stop = reject; });
    stopped.catch(() => { });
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
            const problem = getProblem?.(message);
            if (problems.has(id) && problems.get(id) !== problem) {
                if (problem) problems.set(id, problem);
                else problems.delete(id);
                redraw(message);
            }
            return;
        }
        failed.delete(id);
        problems.delete(id);
        decrypted.set(id, text);
        sealedTexts.set(id, content);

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

    /** Only what Discord would show in the chat too. Returns nothing if that isn't the case, and then it is sent without this */
    const showInChat = (channelId: string, content: string, files: any[], options: any) => attempt(() => {
        if (!mayEncrypt(channelId) || options?.poll || options?.scheduledTimestamp != null) return;
        // Discord sends failed messages again as they are
        const text = open(channelId, content) ?? shared.openPasswordText?.(channelId, content) ?? (isEncryptedText(content) ? "" : content);
        const isSplit = text && shared.secureChats?.isSecure(channelId);
        const parts = isSplit ? splitText(text, MAX_TEXT_BYTES) : [text || files.map(({ filename }) => filename ?? "File").join(", ")];
        if (!parts[0]) return;
        return showWaiting(waitingMessages, {
            add(_, id, placeholder, isFirst) {
                const { StickersStore, UserStore } = valenced.discord.flux.Stores;
                dispatch(getLocalMessageEvent({
                    channelId,
                    id,
                    content: placeholder,
                    user: UserStore.getCurrentUser(),
                    messageReference: isFirst ? options?.messageReference : undefined,
                    stickers: isFirst ? options?.stickerIds?.map((stickerId: string) => StickersStore.getStickerById(stickerId)).filter(Boolean) : undefined
                }));
            },
            change: (_, id, newContent) => showChanges(channelId, id, { content: newContent }),
            remove: (_, id) => dispatch({ type: "MESSAGE_DELETE", channelId, id, local: true }),
            onError: error => console.error("PrivateCord", error)
        }, { channelId, parts, id: options?.nonce, label: getWaitingLabel(isEncrypting(channelId), files.length) });
    });

    const send = (channelId: string, message: { content: string; }, options: any, post: (message: object, options: any) => Promise<any>) => {
        const files: object[] = options?.attachmentsToUpload ?? [];
        const mustEncrypt = isEncrypting(channelId);
        const wasOn = mayEncrypt(channelId);
        const waiting = showInChat(channelId, message.content, files, options);
        const stopAndGiveBack = (text: string, error: Error) => {
            waiting?.stop();
            return giveBack(channelId, text, files, error);
        };
        return sendInOrder(channelId, message.content, {
            prepare: (text: string, isFirst: boolean) =>
                Promise.race([
                    new Promise<Prepared>(resolve => { resolve(prepare(channelId, text, files, undefined, isFirst && !mustEncrypt ? "any" : "encrypted")); }),
                    stopped
                ]).then(prepared => {
                    if (isFirst && wasOn && isOff(channelId)) refuse(TURNED_OFF);
                    return prepared;
                }).catch(error => stopAndGiveBack(text, error)),
            post({ content, uploads, rest }: Prepared, isFirst: boolean, isLast: boolean) {
                // Discord keeps the message that is there already, so if it fails, only the encrypted text can be sent again
                const id = waiting?.handOver(content, rest === undefined ? [] : splitText(rest, MAX_TEXT_BYTES));
                let newOptions = options;
                // A reply, stickers and the like belong to the first part, and files to the last one
                if (!isFirst) newOptions = { ...newOptions, messageReference: undefined, stickerIds: undefined, poll: undefined, nonce: undefined };
                if (!isLast) newOptions = { ...newOptions, attachmentsToUpload: undefined };
                else if (uploads.length) newOptions = { ...newOptions, flags: uploads.some(media.isEncryptedUpload) ? withoutVoiceMessage(options.flags) : options.flags, attachmentsToUpload: uploads };
                if (id) newOptions = { ...newOptions, nonce: id };
                return post({ ...message, content }, newOptions);
            },
            giveBack({ prepared, text, rest, isUnanswered }: { prepared: Prepared; text: string; rest: string; isUnanswered: boolean; }) {
                // Discord keeps messages that failed in the chat, where they can be sent again
                const sentText = open(channelId, prepared.content) ?? prepared.content;
                const hasFailed = attempt(() => valenced.discord.flux.Stores.MessageStore.getMessages(channelId)._array
                    .some(({ state, content }: any) => state === "SEND_FAILED" && (open(channelId, content) ?? content) === sentText));
                if (isUnanswered) return stopAndGiveBack(rest, new Error("Not sent completely: Discord didn't answer, so check what arrived"));
                return hasFailed
                    ? stopAndGiveBack(rest, new Error("Not sent completely: tap the message that failed to send it again. This is for what comes after it"))
                    : stopAndGiveBack(text, new Error("Not sent completely: Discord refused a part of your message"));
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

    const decryptToDraw = (message: Message) => {
        if (drawMs > DRAW_LIMIT_MS) return;
        if (!drawMs) setTimeout(() => { drawMs = 0; }, 0);
        const startedAt = Date.now();
        const text = decrypt(message);
        drawMs += Date.now() - startedAt + 0.1;
        return text;
    };

    /** A changed copy of a message, because the chat can't change while it is being drawn. Returns nothing if it is drawn as it is */
    const getShownMessage = (given: DrawnMessage) => {
        // The other plugin can have changed it already
        const message = given.sealedMessage ?? given;
        const waiting = waitingMessages.get(message.id);
        let text: string | undefined;
        let problem: string | undefined;
        if (given.content === message.content) {
            if (waiting) {
                text = waiting.text;
            } else if (isSealed(message)) {
                text = decryptToDraw(message);
                problem = text === undefined ? getProblem?.(message) : undefined;
                if (problem) problems.set(message.id, problem);
            }
        }

        let shown: DrawnMessage = media.getShownMessage(message, given);
        if (text !== undefined || problem) shown = withChanges(shown, { content: text ?? `*${problem}*` });
        return shown === given ? undefined : { text, shown: Object.assign(shown, { sealedMessage: message }) };
    };

    /** The text is only given if this plugin put it into the row */
    const changeRow = (row: any, message: Message, text: string | undefined) => {
        if (row.attachments) row.attachments = media.usePictures(row.attachments);
        const addLabel = (label: string | undefined) => {
            if (label) row.edited = [row.edited, label].filter(Boolean).join(", ");
        };
        const waiting = waitingMessages.get(message.id);
        if (waiting) {
            if (text !== undefined) addLabel(waiting.label);
            return;
        }

        const { ReferencedMessageStore } = valenced.discord.flux.Stores;
        const repliedTo: Message | undefined = ReferencedMessageStore.getMessageByReference(message.messageReference)?.message;
        [message, repliedTo].filter(it => it && isSent(it) && isSealed(it)).forEach(it => setTimeout(() => showDecrypted(it!), 0));

        const isTextDecrypted = text !== undefined || decrypted.get(message.id) === message.content;
        const hasSealed = hasSealedFiles(message);
        getSealedFiles(message).forEach(file => sealedFiles.set(file.id, file));
        if (hasSealed) setTimeout(() => media.showFiles(message), 0);
        // Until then this is what the message is hidden in
        if (decrypted.get(message.id) === message.content) setTimeout(() => media.showPreviews(message), 0);

        const label = getLabel(message, {
            isReadable: (text !== undefined || !isSealed(message)) && !hasSealed,
            isTextDecrypted,
            hasDecryptedFiles: media.hasDecryptedFiles(message)
        });
        addLabel([label, isTextDecrypted && media.getPreviewLabel(message)].filter(Boolean).join(" · "));
    };

    cleanup(
        () => clearTimeout(retryTimer),
        () => stop(new Error(TURNED_OFF)),
        // Once this is over, Discord draws them as they are
        () => setTimeout(() => failed.forEach((message, id) => { if (problems.has(id)) redraw(message); }), 0),
        onModule("actions/MessageActionCreators.tsx", ({ default: actions }) => {
            // Everything that sends a message ends up in this function
            cleanup(valenced.patcher.instead(actions, "_sendMessage", ([channelId, message, options, ...rest], original) =>
                send(channelId, message, options, (newMessage, newOptions) => original(channelId, newMessage, newOptions, ...rest))
            ));
            cleanup(valenced.patcher.instead(actions, "editMessage", ([channelId, id, message, ...rest], original) =>
                new Promise<Prepared>(resolve => { resolve(waitingMessages.has(id) ? refuse("Not changed: this message is still being encrypted") : prepare(channelId, message.content, [], id)); })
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
                const given: DrawnMessage | undefined = options.message;
                if (!given) return original.apply(this, args);
                // Nothing in the chat is drawn anymore if this function throws
                const changed = attempt(() => getShownMessage(given));
                let row;
                try {
                    row = changed ? original.call(this, { ...options, message: changed.shown }, ...rest) : original.apply(this, args);
                } catch (error) {
                    if (!changed) throw error;
                    console.error("PrivateCord", error);
                    return original.apply(this, args);
                }
                if (row?.message) attempt(() => changeRow(row.message, given.sealedMessage ?? given, changed?.text));
                return row;
            }));
        })
    );

    return {
        canEncrypt: () => canEncrypt,
        /** What Discord's servers have. The content is missing if an older version decrypted it */
        getSealed(given: DrawnMessage) {
            const message = given.sealedMessage ?? given;
            const { id, content } = message;
            const isDecrypted = Object.values(shared.decrypted).some(texts => texts.get(id) === content);
            return { content: isDecrypted ? sealedTexts.get(id) : content, files: message.attachments.map(file => sealedFiles.get(file.id) ?? file) };
        },
        /** Also if it was never decrypted here */
        wasEncrypted: (channelId: string, id: string | undefined) => id !== undefined
            && (decrypted.has(id) || isEncrypted(valenced.discord.flux.Stores.MessageStore.getMessage(channelId, id)?.content ?? "")),
        /** Messages that are already on the screen aren't drawn again when a key changes */
        retry() {
            retryTimer ??= setTimeout(() => {
                retryTimer = undefined;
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
