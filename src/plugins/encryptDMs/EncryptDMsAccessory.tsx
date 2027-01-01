/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2024 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { classes } from "@utils/misc";
import { Message } from "@vencord/discord-types";
import { findCssClassesLazy } from "@webpack";
import { ChannelStore, MessageStore, Parser, useEffect, useMemo, useRef, useState } from "@webpack/common";

import { EncryptDMsIcon } from "./EncryptDMsIcon";
import { isEncryptedAttachmentName } from "./encryptedAttachment";
import { EncryptedAttachments } from "./EncryptedAttachments";
import { channelKeys, getReceiveKeys, userKeys } from "./keys";
import { LinkPreviews } from "./LinkPreview";
import { ReadResult } from "./protocol/engine";
import { isSecureChat, readMessage, useEngine } from "./secureChats";
import { settings } from "./settings";
import { AES_LABEL, cl, ConversionResult, decryptWithKeys } from "./utils";

// Discord's real message-content markup classes — applying them to our decrypted
// text makes bold/italic/code/spoilers/headers/custom-emoji render exactly like a
// native message instead of unstyled plain text.
const MarkupClasses = findCssClassesLazy("markup", "codeContainer");
const MessageContentClasses = findCssClassesLazy("messageContent", "markupRtl");

const ConversionSetters = new Map<string, Set<(v: ConversionResult) => void>>();
const DecodedMessages = new Map<string, ConversionResult>();
const ReplyListeners = new Map<string, Set<(v: ConversionResult) => void>>();

const DECODED_CACHE_MAX = 100;

function notifyDecode(messageId: string, data: ConversionResult) {
    DecodedMessages.set(messageId, data);
    if (DecodedMessages.size > DECODED_CACHE_MAX)
        DecodedMessages.delete(DecodedMessages.keys().next().value!);
    ReplyListeners.get(messageId)?.forEach(fn => fn(data));
}

export function handleDecode(messageId: string, data: ConversionResult) {
    notifyDecode(messageId, data);
    ConversionSetters.get(messageId)?.forEach(fn => fn(data));
}

function findMessageContentEl(messageId: string): HTMLElement | null {
    return document.getElementById(`message-content-${messageId}`);
}

function findMessageContentElAsync(messageId: string, signal: AbortSignal): Promise<HTMLElement | null> {
    return new Promise(resolve => {
        const immediate = findMessageContentEl(messageId);
        if (immediate) return resolve(immediate);
        if (signal.aborted) return resolve(null);

        const root = document.querySelector("main") ?? document.body;
        const observer = new MutationObserver(() => {
            const el = findMessageContentEl(messageId);
            if (el) {
                cleanup();
                resolve(el);
            }
        });

        const timeout = setTimeout(() => {
            cleanup();
            resolve(null);
        }, 5000);

        const onAbort = () => {
            cleanup();
            resolve(null);
        };

        const cleanup = () => {
            observer.disconnect();
            clearTimeout(timeout);
            signal.removeEventListener("abort", onAbort);
        };

        signal.addEventListener("abort", onAbort);
        observer.observe(root, { childList: true, subtree: true });
    });
}

const hideRefcounts = new WeakMap<HTMLElement, number>();

const PROBLEMS: Record<Exclude<ReadResult["kind"], "text">, string> = {
    missing: "This device doesn't have the key of this message",
    invalid: "This message couldn't be decrypted. It may have been changed or moved from another chat",
    newer: "Made by a newer version of EncryptDMs",
    hidden: "Part of a key exchange"
};

/** What is shown under a message of a secure chat */
function getLabel(result: ReadResult & { kind: "text"; }) {
    return [
        `Encrypted with key ${result.epoch}`,
        result.isOutdated && "Old key: somebody who stole it could have written this",
        result.isWrongTime && `Written on ${new Date(result.time).toLocaleString()}`,
        result.isCopy && "Copy of an earlier message"
    ].filter(Boolean).join(" · ");
}

const readReference = ({ messageReference }: Message): ConversionResult | undefined => {
    const message = messageReference && MessageStore.getMessage(messageReference.channel_id, messageReference.message_id!);
    const result = message && readMessage(message);
    return result?.kind === "text" ? { text: result.text, encoding: AES_LABEL } : undefined;
};

export function EncryptDMsAccessory({ message }: { message: Message; }) {
    const { autoDecodeReceived, linkPreviews } = settings.use(["autoDecodeReceived", "aesSecret", "linkPreviews"]);
    userKeys.use();
    channelKeys.use();
    const channel = ChannelStore.getChannel(message.channel_id);

    const keys = getReceiveKeys(message, channel);
    // A channel or per-user key forces auto-decrypt regardless of the autoDecodeReceived toggle.
    const autoKeys = keys.filter(({ source }) => autoDecodeReceived || source !== "shared");
    const keysId = JSON.stringify(autoKeys);

    const engine = useEngine();
    const record = engine?.getRecord(message.channel_id);
    const secure = useMemo(() => readMessage(message), [engine, record?.dm?.session, record?.dm?.history, record?.dm?.replies, record?.group?.keys, message.id, message.content, message.editedTimestamp]);

    const [decoded, setResult] = useState<ConversionResult | undefined>();
    const result = useMemo(() => secure?.kind === "text" ? { text: secure.text, encoding: getLabel(secure) } : secure ? undefined : decoded, [secure, decoded]);
    const [showOriginal, setShowOriginal] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    const referencedMessageId = message.messageReference?.message_id;

    const [referenceResult, setReferenceResult] = useState<ConversionResult | undefined>(
        () => referencedMessageId ? DecodedMessages.get(referencedMessageId) ?? readReference(message) : undefined
    );

    useEffect(() => {
        if (secure && result) notifyDecode(message.id, result);
    }, [secure, result, message.id]);

    useEffect(() => {
        if (!referencedMessageId) return;
        const set = ReplyListeners.get(referencedMessageId) ?? new Set();
        set.add(setReferenceResult);
        ReplyListeners.set(referencedMessageId, set);
        return () => {
            set.delete(setReferenceResult);
            if (!set.size) ReplyListeners.delete(referencedMessageId);
        };
    }, [referencedMessageId]);

    useEffect(() => {
        // vencordEmbeddedBy is runtime-injected by another Vencord plugin (e.g. quotePreview).
        if ((message as Message & { vencordEmbeddedBy?: unknown; }).vencordEmbeddedBy) return;

        const set = ConversionSetters.get(message.id) ?? new Set();
        set.add(setResult);
        ConversionSetters.set(message.id, set);

        if (autoKeys.length && message.content && !secure) {
            decryptWithKeys(message.content, autoKeys)
                .then(found => {
                    if (found) {
                        setResult(found);
                        notifyDecode(message.id, found);
                    }
                })
                .catch(() => { /* silent — auto-decrypt is best-effort */ });
        }

        return () => {
            set.delete(setResult);
            if (!set.size) ConversionSetters.delete(message.id);
        };
    }, [message.id, message.content, keysId, secure]);

    // Hide the original encrypted message content when decrypted; show when toggled
    useEffect(() => {
        if (!result || showOriginal) return;

        const ac = new AbortController();
        let mc: HTMLElement | null = null;

        findMessageContentElAsync(message.id, ac.signal).then(el => {
            if (!el || ac.signal.aborted) return;
            mc = el;
            hideRefcounts.set(el, (hideRefcounts.get(el) ?? 0) + 1);
            el.style.display = "none";
        });

        return () => {
            ac.abort();
            if (!mc) return;
            const n = (hideRefcounts.get(mc) ?? 1) - 1;
            if (n <= 0) {
                mc.style.display = "";
                hideRefcounts.delete(mc);
            } else {
                hideRefcounts.set(mc, n);
            }
        };
    }, [result, showOriginal, message.id]);

    // Hide the reply bar's encrypted reference text and show the decrypted version
    useEffect(() => {
        if (!referenceResult) return;

        const listItem = document.querySelector<HTMLElement>(
            `li[id$="${message.id}"], [data-list-item-id$="${message.id}"]`
        );
        if (!listItem) return;

        const replyContent = listItem.querySelector<HTMLElement>(
            "[class*='repliedMessage'] [class*='messageContent']"
        );
        if (!replyContent || !replyContent.parentElement) return;

        listItem.querySelectorAll("[data-vc-encryptdms=\"1\"]").forEach(n => n.remove());

        replyContent.style.display = "none";
        const decoded = document.createElement("span");
        decoded.setAttribute("data-vc-encryptdms", "1");
        decoded.textContent = referenceResult.text;
        replyContent.parentElement.insertBefore(decoded, replyContent);

        return () => {
            replyContent.style.display = "";
            decoded.remove();
        };
    }, [referenceResult, message.id]);

    // Match decrypted text color to the actual message content color
    useEffect(() => {
        if (!result || !containerRef.current) return;
        const ac = new AbortController();
        findMessageContentElAsync(message.id, ac.signal).then(mc => {
            if (!mc || !containerRef.current || ac.signal.aborted) return;
            const { color } = window.getComputedStyle(mc);
            containerRef.current.style.color = color;
        });
        return () => {
            ac.abort();
            if (containerRef.current) containerRef.current.style.color = "";
        };
    }, [result, message.id]);

    const hasEncryptedAttachments = (message.attachments ?? []).some(a => isEncryptedAttachmentName(a.filename));

    const problem = secure && secure.kind !== "text" ? PROBLEMS[secure.kind] : undefined;

    if (!result && !hasEncryptedAttachments && !problem) return null;

    return (
        <div ref={containerRef} className={cl("accessory")}>
            <EncryptDMsIcon width={16} height={16} className={cl("accessory-icon")} />
            <div className={cl("content")}>
                {problem && <div className={cl("attachment-error")}>{problem}</div>}
                {result && (
                    <div className={classes(MarkupClasses.markup, MessageContentClasses.messageContent, cl("decoded-text"))}>
                        {Parser.parse(result.text, true, {
                            channelId: message.channel_id,
                            messageId: message.id,
                            allowLinks: true,
                            allowHeading: true,
                            allowList: true,
                            allowEmojiLinks: true,
                        })}
                    </div>
                )}
                {result && (
                    <span className={cl("meta")}>
                        <span className={cl("encoding-label")}>{result.encoding}{!secure && isSecureChat(message.channel_id) && " · Password only"}</span>
                        {!secure && " — "}
                        {!secure && <>
                            <button type="button" className={cl("toggle-original")} onClick={() => setShowOriginal(v => !v)}>
                                {showOriginal ? "Hide original" : "Show original"}
                            </button>
                            {" — "}
                            <button type="button" className={cl("dismiss")} onClick={() => { setResult(undefined); setShowOriginal(false); }}>
                                Dismiss
                            </button>
                        </>}
                    </span>
                )}
                {hasEncryptedAttachments && (
                    <EncryptedAttachments
                        message={message}
                        keys={keys}
                        // A manual text decrypt (result set) is also a clear signal the
                        // user wants this message's attachments decrypted.
                        enabled={autoKeys.length > 0 || !!result || isSecureChat(message.channel_id)}
                    />
                )}
                {result && linkPreviews && <LinkPreviews text={result.text} />}
            </div>
        </div>
    );
}
