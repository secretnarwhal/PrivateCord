/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// The phrases that people without the plugin see instead of an encrypted message

import { parse } from "./messages";

export interface PhraseSettings {
    /** Off if somebody with an old version can't read hidden messages */
    isOn: boolean;
    phrases: string[];
    isShuffled: boolean;
}

export const DEFAULT_PHRASE = "Encrypted message";
export const defaultPhrases: PhraseSettings = { isOn: true, phrases: [DEFAULT_PHRASE], isShuffled: false };

/** In UTF-16 units */
export const MAX_PHRASE = 100;
export const MAX_PHRASES = 50;

const CUSTOM_EMOJI = /<a?:\w{2,32}:\d{17,20}>/g;
/** Joiners are also in emojis and in some languages, so those are only removed next to a space or each other */
const INVISIBLE = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udd00-\uddef]/g;
const LOOSE_JOINER = /(^|[\s\u200c\u200d])[\u200c\u200d]+|[\u200c\u200d]+(?=\s|$)/g;
/** These are only part of the flags of England, Scotland and Wales */
const LOOSE_TAGS = /(^|[^\udff4\udc20-\udc7f])(?:\udb40[\udc00-\udc7f])+/g;
/** Look empty, but aren't spaces */
const BLANK = /[\s\u115f\u1160\u2800\u3164\uffa0]|[\u17b4\u17b5]|[\ufe00-\ufe0f]|\u034f/g;

/** As it is sent. What was copied from a hidden message must not become part of another one */
export const cleanPhrase = (phrase: string) => phrase
    .replace(INVISIBLE, "")
    .replace(LOOSE_TAGS, "$1")
    .replace(/\s+/g, " ")
    .replace(LOOSE_JOINER, "$1")
    .trim();

/** Each has a reason that is shown under the phrase */
const RULES: [RegExp, string][] = [
    [/@(?:everyone|here|silent)\b/i, "Can't have @everyone, @here or @silent"],
    [/<(?:[@#/]|t:|id:)/, "Can't mention people or channels"],
    [/:\/\/|\bwww\.|\bdiscord(?:app)?\.\w/i, "Can't have a link"],
    [/:(?=\d*[a-z_])\w{2,}:/i, "Use the emoji itself, not its name"],
    [/^[/!+#>$;-]|^\.(?!\.)|^s\/|^\d+\. /, "Can't start like a command or a list"],
    [/[*_`\\]|~~|\|\|/, "Can't have * _ ` \\ ~~ or ||"]
];

/** Of this plugin or of EncryptDMs */
const isEncryptedLooking = (text: string) => parse(text) !== undefined || /^[\w+/=-]{36,}$/.test(text);

/** Why a phrase can't be used, or undefined if it can. others are those before it in the list */
export function getPhraseProblem(phrase: string, others: string[] = []) {
    const text = cleanPhrase(phrase);
    if (!text.replace(BLANK, "")) return "Write something, or remove it";
    if (text.length > MAX_PHRASE) return `Too long, use up to ${MAX_PHRASE} characters`;
    if (isEncryptedLooking(text)) return "Looks like an encrypted message";
    const withoutEmojis = text.replace(CUSTOM_EMOJI, "");
    const problem = RULES.find(([pattern]) => pattern.test(withoutEmojis))?.[1];
    if (problem) return problem;
    return others.some(other => cleanPhrase(other) === text) ? "Already in the list" : undefined;
}

/** What can be sent, without what the user is still typing */
export const getValidPhrases = (phrases: string[]) =>
    phrases.filter((phrase, i) => !getPhraseProblem(phrase, phrases.slice(0, i))).slice(0, MAX_PHRASES).map(cleanPhrase);

/** The phrases in the order in which they should be tried for the next message. Never the last one first, if there are others */
export function getNextPhrases({ phrases, isShuffled }: PhraseSettings, last: string | undefined) {
    const valid = getValidPhrases(phrases);
    const next = valid.indexOf(last!) + 1;
    const inOrder = [...valid.slice(next), ...valid.slice(0, next)];
    if (!isShuffled) return inOrder;
    const shuffled = inOrder.map(phrase => ({ phrase, place: phrase === last ? 1 : Math.random() })).sort((a, b) => a.place - b.place);
    return shuffled.map(({ phrase }) => phrase);
}

/** The line under the name of the list */
export const describePhrases = ({ isOn, phrases }: PhraseSettings) => {
    if (!isOn) return "Off";
    const valid = getValidPhrases(phrases);
    return valid.length > 1 ? `${valid.length} phrases` : valid[0] ?? DEFAULT_PHRASE;
};
