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

// How decrypted messages are shown, in all plugins that decrypt

import { classes } from "@utils/misc";
import { Message } from "@vencord/discord-types";
import { findCssClassesLazy } from "@webpack";
import { Parser, useEffect, useLayoutEffect, useRef, useState } from "@webpack/common";

import { cl } from "./utils";

// Discord's real message-content markup classes — applying them to our decrypted
// text makes bold/italic/code/spoilers/headers/custom-emoji render exactly like a
// native message instead of unstyled plain text.
const MarkupClasses = findCssClassesLazy("markup", "codeContainer");
const MessageContentClasses = findCssClassesLazy("messageContent", "markupRtl");

const decryptedTexts = new Map<string, string>();
const replyListeners = new Map<string, Set<(text: string) => void>>();

const MAX_TEXTS = 100;

/** Shows it in replies to this message too */
export function rememberText(messageId: string, text: string) {
    decryptedTexts.set(messageId, text);
    if (decryptedTexts.size > MAX_TEXTS)
        decryptedTexts.delete(decryptedTexts.keys().next().value!);
    replyListeners.get(messageId)?.forEach(fn => fn(text));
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

/** Shows the decrypted text in the reply bar. getText is for messages that weren't shown yet */
export function useDecryptedReply(message: Message, getText?: () => string | undefined) {
    const referencedMessageId = message.messageReference?.message_id;

    const [replyText, setReplyText] = useState<string | undefined>(
        () => referencedMessageId ? decryptedTexts.get(referencedMessageId) ?? getText?.() : undefined
    );

    useEffect(() => {
        if (!referencedMessageId) return;
        const set = replyListeners.get(referencedMessageId) ?? new Set();
        set.add(setReplyText);
        replyListeners.set(referencedMessageId, set);
        return () => {
            set.delete(setReplyText);
            if (!set.size) replyListeners.delete(referencedMessageId);
        };
    }, [referencedMessageId]);

    // The key can come later than the reply
    useEffect(() => {
        if (referencedMessageId && replyText === undefined) setReplyText(getText?.());
    });

    // Hide the reply bar's encrypted reference text and show the decrypted version
    useEffect(() => {
        if (!replyText) return;

        const listItem = document.querySelector<HTMLElement>(
            `li[id$="${message.id}"], [data-list-item-id$="${message.id}"]`
        );
        if (!listItem) return;

        const replyContent = listItem.querySelector<HTMLElement>(
            "[class*='repliedMessage'] [class*='messageContent']"
        );
        if (!replyContent || !replyContent.parentElement) return;

        listItem.querySelectorAll("[data-vc-secure-chats=\"1\"]").forEach(n => n.remove());

        replyContent.style.display = "none";
        const decoded = document.createElement("span");
        decoded.setAttribute("data-vc-secure-chats", "1");
        decoded.textContent = replyText;
        replyContent.parentElement.insertBefore(decoded, replyContent);

        return () => {
            replyContent.style.display = "";
            decoded.remove();
        };
    }, [replyText, message.id]);
}

interface DecryptedTextProps {
    message: Message;
    text: string;
    isOriginalShown?: boolean;
}

/** Before the encrypted text is ever painted */
export function useHiddenContent(messageId: string, isHidden = true) {
    useLayoutEffect(() => {
        if (!isHidden) return;

        const ac = new AbortController();
        let mc: HTMLElement | null = null;

        const hide = (el: HTMLElement | null) => {
            if (!el || ac.signal.aborted) return;
            mc = el;
            hideRefcounts.set(el, (hideRefcounts.get(el) ?? 0) + 1);
            el.style.display = "none";
        };
        const existing = findMessageContentEl(messageId);
        if (existing) hide(existing);
        else findMessageContentElAsync(messageId, ac.signal).then(hide);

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
    }, [isHidden, messageId]);
}

/** In place of the encrypted text */
export function DecryptedText({ message, text, isOriginalShown }: DecryptedTextProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    useHiddenContent(message.id, !isOriginalShown);

    // Match decrypted text color to the actual message content color
    useEffect(() => {
        if (!containerRef.current) return;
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
    }, [message.id]);

    return (
        <div ref={containerRef} className={classes(MarkupClasses.markup, MessageContentClasses.messageContent, cl("decoded-text"))}>
            {Parser.parse(text, true, {
                channelId: message.channel_id,
                messageId: message.id,
                allowLinks: true,
                allowHeading: true,
                allowList: true,
                allowEmojiLinks: true,
            })}
        </div>
    );
}
