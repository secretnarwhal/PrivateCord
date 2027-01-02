/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DmState, Offer } from "./dm";
import { ASKED_AGAIN, GroupView, isSplit, Member, ReadResult } from "./engine";

/** What to tell the user about an offer. isNew is true if the chat never had a key */
export const WARNINGS: Record<Offer["kind"], (name: string, isNew: boolean) => { text: string; accept: string; decline?: string; }> = {
    new: (name, isNew) => isNew
        ? { text: `${name} wants to start a secure chat with you.`, accept: "Start secure chat" }
        : { text: `${name}'s key changed. They may have a new device or installed Discord again. It could also be somebody who has their account, so ask them in another way, for example in a call.`, accept: "Use the new key" },
    old: name => ({ text: `${name} uses an old key, maybe from a backup. Ask them in another way whether that's right, because somebody could have stolen it.`, accept: "Make a new key" }),
    device: () => ({ text: "Another device of yours uses a different key in this chat. Use it only if you accepted it there.", accept: "Use that key here too" }),
    answer: name => ({ text: `${name} let you in, but with another key than before. They may have a new device or installed Discord again. It could also be somebody who has their account, so ask them in another way, for example in a call.`, accept: "Use the new key" }),
    confirmed: name => ({ text: `${name} uses the key that you didn't want to keep.`, accept: "Use it after all" }),
    previous: name => ({ text: `${name} still uses the key from before you let them in again. Maybe somebody else asked in their name, so ask ${name} in another way, for example in a call: did they ask to join again?`, accept: "No, they didn't", decline: "Yes, they did" }),
    unlinked: () => ({ text: "A device of yours that isn't linked started a secure chat here. If that wasn't you, change your Discord password.", accept: "Make a new key" })
};

/** The question of an offer and its two answers */
export function describeOffer(offer: Offer, { isSecure, session }: DmState, name: string) {
    const { text, accept, decline = session ? "Keep the old key" : "Not now" } = WARNINGS[offer.kind](name, !isSecure);
    return { text, accept, decline };
}

export const PROBLEMS: Record<Exclude<ReadResult["kind"], "text">, string> = {
    missing: "This device doesn't have the key of this message",
    invalid: "This message couldn't be decrypted. It may have been changed or moved from another chat",
    newer: "Made by a newer version of SecureChats",
    hidden: "Part of a key exchange, with a text that others can see"
};

/** In place of a message whose key can still come */
const WAITING = {
    soon: "Decrypting…",
    others: "Waiting for the key. This continues by itself."
};
export const DECRYPTING = WAITING.soon;

/** Why a message can't be read */
export const describeProblem = (result: Exclude<ReadResult, { kind: "text"; }>) =>
    result.kind === "missing" && result.wait ? WAITING[result.wait] : PROBLEMS[result.kind];

export const PLAIN = "Not encrypted";
export const ENCRYPTED_LABEL = "Encrypted";
/** Somebody who knows the password could have written it */
export const PASSWORD_ONLY = "Password only";

/** If something matters for trust. What it is stands in the details of the message, see details.ts */
export const UNUSUAL_LABEL = `${ENCRYPTED_LABEL} · See details`;
export const DETAILS = "Encryption details";

/** What is shown under a message or file of a secure chat. Only the details say who shared its key, because that is normal for everything from before somebody joined */
export const getLabel = ({ isOutdated, isWrongTime, isCopy }: { isOutdated: boolean; isWrongTime: boolean; isCopy?: boolean; }) =>
    isOutdated || isWrongTime || isCopy ? UNUSUAL_LABEL : ENCRYPTED_LABEL;

export const PHRASES = {
    title: "What others see",
    text: "People without SecureChats see one of these phrases instead of your message. Others with SecureChats see your real message.",
    off: "If this is off, everybody without SecureChats sees a long text of random letters.",
    shuffle: "Use a random one each time instead of going in order",
    placeholder: "A phrase or an emoji",
    notWorking: "Discord currently removes what is hidden in phrases. Your messages are sent as a long text of random letters instead, and others with SecureChats can still read them.",
    unsupported: "Phrases don't work with this version of Discord. Your messages are sent as a long text of random letters instead, and others with SecureChats can still read them.",
    singleNotWorking: "Discord doesn't keep your message in a single word or emoji. Add another word",
    noneValid: (phrase: string) => `Until one of them can be used, people see “${phrase}”.`
};

/** How something is colored. It always has an icon and a text too */
export type Tone = "good" | "waiting" | "question" | "warning" | "muted";

interface Status {
    text: string;
    tone: Tone;
}

const MEMBERS: Record<Member["state"], Status> = {
    verified: { text: "Can read this chat, verified", tone: "good" },
    in: { text: "Can read this chat", tone: "good" },
    listed: { text: "Should be able to read this chat", tone: "muted" },
    asks: { text: "Wants to join", tone: "question" },
    "asks-again": { text: "Wants to join with a new device", tone: "question" },
    ignored: { text: "Wanted to join, and you ignored that", tone: "muted" },
    joining: { text: "Being let in…", tone: "waiting" },
    leaving: { text: "Being removed…", tone: "waiting" },
    plugin: { text: "Has SecureChats, but can't read this chat", tone: "muted" },
    none: { text: "Needs SecureChats to join", tone: "muted" }
};

/** The line under the name of a member */
export function describeMember({ state, exchange, isWaiting, isUnsafe, isConnected }: Member, groupState: GroupView["state"], hasChat = true): Status {
    if (exchange?.dm.offer) return { text: "Something changed, so check who this is", tone: "warning" };
    if (groupState === "none") return exchange?.dm.session ? { text: "Can read it right away", tone: "good" } : state === "plugin" ? { text: "Can ask to join", tone: "muted" } : MEMBERS.none;
    // Who can read depends on the chat that the user chooses
    if (!hasChat && ["plugin", "in", "verified", "listed"].includes(state)) return { text: "Has SecureChats", tone: "muted" };
    if (state === "in" && isUnsafe) return { text: "Gets a new key first, because you unlinked a device", tone: "waiting" };
    if (state === "in" && isWaiting) return { text: "Let in, waiting for them to come online", tone: "waiting" };
    if (state === "in" && !isConnected && groupState === "in") return { text: "Let in, but not connected with you yet", tone: "waiting" };
    return MEMBERS[state];
}

/** They can be removed, and not be let in */
export const isIn = ({ state }: Member) => state === "verified" || state === "in";

/** Whether the user has to decide something about this member */
export const needsAnswer = ({ state, exchange }: Member, groupState: GroupView["state"]) =>
    exchange?.dm.offer !== undefined || groupState === "in" && (state === "asks" || state === "asks-again");

interface GroupStatus extends Status {
    title: string;
    /** "start" makes a new secure chat, "ask" posts a wish to join */
    action?: "start" | "ask";
}

/** The line at the top of the menu of a group */
export function describeGroup(view: GroupView): GroupStatus {
    const { state, canAsk, hasAsked, hasChat, others, members } = view;
    const readers = members.filter(isIn).length + 1;
    const ask = { action: hasAsked ? undefined : "ask", tone: hasAsked ? "waiting" : "muted" } as const;
    if (isSplit(view)) return {
        title: "You're alone in your secure chat",
        text: "There is another one in this group, and you can't read each other. Ask to join that one, or agree that they ask to join yours.",
        tone: "question"
    };
    switch (state) {
        case "none": return {
            title: "Not encrypted",
            text: "Discord can read what is written here. If you encrypt this group, only people that are let in can read new messages.",
            tone: "muted",
            action: "start"
        };
        case "in": return {
            title: "Encrypted",
            text: readers === 1 ? `Only you can read new messages so far. ${members.some(member => needsAnswer(member, state)) ? "You decide who can join." : "Others ask to join by themselves once they have SecureChats."} When you let somebody in, you can also share older messages.` : `${readers} of ${members.length + 1} people can read new messages.`,
            tone: "good"
        };
        case "no-copy": return {
            title: "You're in",
            text: `New messages can be read once somebody else in this chat is online. This happens by itself.${canAsk && !hasAsked ? " If it takes too long, you can also ask to be let in again." : ""}`,
            tone: "waiting",
            action: canAsk && !hasAsked ? "ask" : undefined
        };
        case "removed": return {
            title: hasAsked ? "You asked to join again" : "You were removed from this chat",
            text: hasAsked ? "Somebody in this chat has to let you in." : "You can still read older messages. To read new ones, somebody has to let you in again.",
            ...ask
        };
        case "lost": return {
            title: hasAsked ? "You asked to join" : "This device can't read this chat",
            text: hasAsked ? "Somebody in this chat has to let you in." : "If another device of yours can, link the two in \"Devices and backups\". Otherwise ask to be let in again.",
            ...ask
        };
        case "choose": return {
            title: "Which secure chat is the right one?",
            text: "Somebody may have been removed from yours while you were away. If you aren't sure, ask your friends in another way first. Nothing is sent until you choose.",
            tone: "warning"
        };
        case "out": return !hasChat && others.length ? {
            title: others.length > 1 ? "Which secure chat do you want to join?" : "Do you want to join this secure chat?",
            text: others.length > 1
                ? "There are several in this group. If you aren't sure which one is right, ask your friends in another way first."
                : "This device can't check how it started. If you aren't sure that it's the right one, ask your friends in another way first.",
            tone: "question"
        } : {
            title: hasAsked ? "You asked to join" : "You can't read this chat yet",
            text: hasAsked ? "Somebody in this chat has to let you in. You don't have to wait here, and it continues by itself." : "Somebody in this chat has to let you in.",
            ...ask
        };
    }
}

const listPeople = (ids: string[], getName: (id: string) => string, selfId: string) => {
    const names = ids.map(id => id === selfId ? "you" : getName(id));
    return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
};

/** The one that the user is in, next to the others that it may have become */
export const describeCurrent = ({ memberIds }: GroupView, getName: (id: string) => string, selfId: string) => ({
    title: "Your secure chat so far",
    text: `Who can read it: ${listPeople(memberIds, getName, selfId)}.`,
    button: "Stay in this one"
});

/** Another secure chat in the group. Only the user can decide to join that one. getName returns the name of a member */
export function describeOther({ makerId, memberIds }: GroupView["others"][number], { state, hasChat, others }: GroupView, getName: (id: string) => string, selfId: string) {
    const people = listPeople(memberIds, getName, selfId);
    return {
        title: makerId === selfId ? "Yours, from another device" : `${getName(makerId)}'s secure chat`,
        text: makerId === selfId ? `Who can read it: ${people}.` : `According to ${getName(makerId)}, this is who can read it: ${people}.`,
        warning: state === "in" ? "If you ask to join this one, you leave the one that you're in now." : undefined,
        button: state === "choose" ? "Switch to this one" : others.length > 1 || hasChat ? "Ask to join this one" : "Ask to join"
    };
}

/** For the badge on the button. Returns undefined if there is nothing to answer */
export function describeAttention({ count, hasWarning, isSplit }: { count: number; hasWarning: boolean; isSplit?: boolean; }) {
    if (!count && !hasWarning && !isSplit) return;
    const people = count && `${count} ${count === 1 ? "person wants" : "people want"} to join`;
    return { count: count || undefined, label: [hasWarning && "Security warning", isSplit && "Somebody has another secure chat in this group", people].filter(Boolean).join(", ") };
}

/** For messages that the user writes while nobody else is in their chat, because others started another one */
export const UNREAD = "Nobody else can read this yet, because somebody has another secure chat in this group. Open the secure chat to join it";

/** What to tell the user if something in the menu fails */
export const describeFailure = (error: unknown) => error instanceof Error && error.message === ASKED_AGAIN
    ? "They asked again just now, so this was stopped to be safe. Look at it again and press the button once more"
    : "That didn't work. Check your connection and try again";

export const HISTORY = {
    question: (name: string) => `${name} can read everything that is written from now on. What about older messages?`,
    warning: "Sharing older messages can't be undone.",
    onlyNew: "Only new messages",
    alsoOld: "Also share older messages"
};

export const ASKS_AGAIN = (name: string) => `${name} uses a new device, or installed Discord again. It could also be somebody who got into their account, so ask ${name} in another way first, for example in a call.`;

export const REMOVE = (name: string) => `${name} won't be able to read new messages, but keeps what they could read before. They stay in the Discord group.`;

export const describeNoAnswer = ({ canStart }: GroupView) => ({
    title: "Nobody answers?",
    text: `${canStart ? "You can start a new secure chat and let the others in there. " : ""}Nothing that you write here is sent until you can read this chat. If you turn encryption off, Discord and everybody in this group can read what you write.`
});

const ORDER: Member["state"][] = ["verified", "in", "listed", "joining", "leaving", "plugin", "ignored", "none"];

/** First the ones who can read this chat */
export const sortMembers = (members: Member[]) => [...members].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));

/** What is shown while encryption is set up in a chat, see setup.ts */
export const SETUP = {
    title: "Setting up encryption",
    lettingIn: (name: string) => `Letting ${name} in`,
    steps: {
        reading: "Reading the chat…",
        creating: "Creating the key…",
        checking: "Checking that it arrived…",
        older: "Reading the older messages that were shared…"
    },
    done: "Ready",
    letIn: "You were let in",
    ready: "New messages are encrypted.",
    failed: "Encryption isn't set up yet",
    problems: {
        reading: "The chat couldn't be read. Check your connection and try again.",
        creating: "The new key couldn't be sent. Check your connection and try again.",
        checking: "The new key didn't arrive in the chat. Check your connection and try again."
    },
    retry: "Try again"
};
