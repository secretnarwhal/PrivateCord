/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Offer } from "./dm";
import { ReadResult } from "./engine";

/** What to tell the user about an offer. isNew is true if the chat never had a key */
export const WARNINGS: Record<Offer["kind"], (name: string, isNew: boolean) => { text: string; accept: string; }> = {
    new: (name, isNew) => isNew
        ? { text: `${name} wants to start a secure chat with you.`, accept: "Start secure chat" }
        : { text: `${name}'s key changed. They may have a new device or installed Discord again. It could also be somebody who has their account, so ask them in another way, for example in a call.`, accept: "Use the new key" },
    old: name => ({ text: `${name} uses an old key, maybe from a backup. Ask them in another way whether that's right, because somebody could have stolen it.`, accept: "Make a new key" }),
    device: () => ({ text: "Another device of yours uses a different key in this chat. Use it only if you accepted it there.", accept: "Use that key here too" }),
    confirmed: name => ({ text: `${name} uses the key that you didn't want to keep.`, accept: "Use it after all" }),
    unlinked: () => ({ text: "A device of yours that isn't linked started a secure chat here. If that wasn't you, change your Discord password.", accept: "Make a new key" })
};

export const PASSWORD_TEXTS = {
    matches: "You both have the same password for this chat. That's a good sign, but only comparing the codes makes sure.",
    differs: "Your passwords for this chat are different. Compare the codes before you trust this chat.",
    missing: "You have a password for this chat, but the other side doesn't. Compare the codes before you trust this chat."
};

export const PROBLEMS: Record<Exclude<ReadResult["kind"], "text">, string> = {
    missing: "This device doesn't have the key of this message",
    invalid: "This message couldn't be decrypted. It may have been changed or moved from another chat",
    newer: "Made by a newer version of EncryptDMs",
    hidden: "Part of a key exchange, with a text that others can see"
};

export const PLAIN = "Not encrypted";
/** Somebody who knows the password could have written it */
export const PASSWORD_ONLY = "Password only";

/** What is shown under a message or file of a secure chat */
export function getLabel(result: { epoch: number; time: number; isOutdated: boolean; isWrongTime: boolean; isCopy?: boolean; }) {
    return [
        `Encrypted with key ${result.epoch}`,
        result.isOutdated && "Old key: somebody who stole it could have written this",
        result.isWrongTime && `Written on ${new Date(result.time).toLocaleString()}`,
        result.isCopy && "Copy of an earlier message"
    ].filter(Boolean).join(" · ");
}
