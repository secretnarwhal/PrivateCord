/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getPhrase, isBare, reveal } from "./carrier";
import { ReadResult } from "./engine";
import { describeProblem, PROBLEMS, Tone } from "./texts";

/** What is known about something that was decrypted, a text or a file */
export interface Opened {
    epoch: number;
    keyId: string;
    time: number;
    isOutdated: boolean;
    isWrongTime: boolean;
    isCopy?: boolean;
    sharedBy?: string;
}

interface DetailsFile {
    /** As Discord has them */
    name: string;
    size: number;
    /** Anybody can use the name of an encrypted file, so "sealed" only means that it looks like one */
    state: "opened" | "sealed" | "plain";
}

interface DetailsInput {
    /** What Discord has, or nothing if that isn't known anymore */
    content: string | undefined;
    result: ReadResult | undefined;
    /** It looks like something that EncryptDMs encrypted */
    hasPassword: boolean;
    files: DetailsFile[];
    openedFiles: Opened[];
    sender: { name: string; isSelf: boolean; isVerified: boolean; };
    /** The key of a 1:1 chat that is used now. Verifying says less about older ones */
    currentKeyId: string | undefined;
    /** The other person of a 1:1 chat */
    partner: string | undefined;
    getName(id: string): string;
}

interface Details {
    title: string;
    text: string;
    tone: Tone;
    /** Things that matter for trust */
    notes: string[];
    rows: { label: string; value: string; }[];
    /** What people without the plugin see, if the message is hidden in it */
    phrase?: string;
    /** What Discord has, without the phrase */
    raw?: string;
    files: { name: string; size: string; }[];
}

const HELP: Record<Exclude<ReadResult["kind"], "text">, string> = {
    missing: "It may be from before you were let in, or from before you had SecureChats on this device. If another device of yours can read it, link the two in \"Devices and backups\". Somebody who lets you into a group can also share older messages with you.",
    invalid: "Ask the sender to send it again.",
    newer: "Update SecureChats to read it.",
    hidden: "There is nothing to read in it."
};

const formatTime = (time: number) => new Date(time).toLocaleString();

export function formatSize(bytes: number) {
    if (bytes < 1000) return `${bytes} bytes`;
    return bytes < 1_000_000 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

const describeOpened = ({ isOutdated, isWrongTime, isCopy, sharedBy, time }: Opened, getName: (id: string) => string) => [
    isOutdated && "This was sent after its key was replaced. Somebody who stole that old key could have written it.",
    isWrongTime && `This was encrypted on ${formatTime(time)}, which isn't when Discord says it was sent. It could be something older that is shown again.`,
    sharedBy && `${sharedBy === "0" ? "Somebody in this group" : getName(sharedBy)} shared the key of this with you, because you weren't in this chat at that time. You rely on them that it's the right one.`,
    isCopy && "The same encrypted message was already in this chat earlier, so somebody may have posted it again."
].filter(it => typeof it === "string");

function describeSender({ sender: { name, isSelf, isVerified }, currentKeyId }: DetailsInput, opened: Opened[]) {
    if (isSelf) return "You";
    if (opened.some(({ isOutdated }) => isOutdated)) return `${name}, but that isn't certain with an old key`;
    if (!isVerified) return `${name}, not verified. Compare codes in the secure chat to be sure that nobody is in between`;
    return opened.every(({ keyId }) => !currentKeyId || keyId === currentKeyId) ? `${name}, verified` : `${name}, verified now. This has an older key`;
}

function getSummary({ content, result, hasPassword, files, openedFiles, partner }: DetailsInput): Pick<Details, "title" | "text" | "tone"> {
    const readers = partner ? `Only you and ${partner} can read this.` : "Only people who were let into this secure chat can read this.";
    const encrypted = { title: "Encrypted", text: `${readers} Discord only sees what is below.`, tone: "good" } as const;

    if (result?.kind === "text") return encrypted;
    if (result?.kind === "missing" && result.wait) return { title: "Can't be read yet", text: describeProblem(result), tone: "waiting" };
    if (result) return { title: result.kind === "hidden" ? "Part of a key exchange" : "Can't be read here", text: `${PROBLEMS[result.kind]}. ${HELP[result.kind]}`, tone: result.kind === "hidden" ? "muted" : "waiting" };
    if (hasPassword) return { title: "Not from this secure chat", text: "This looks like something that the EncryptDMs plugin encrypted with a password. Everybody who knows the password can read it.", tone: "muted" };
    if (!content && files.length && files.every(({ state }) => state !== "plain")) return openedFiles.length || files.some(({ state }) => state === "opened")
        ? encrypted
        : { title: "Not opened here", text: "This looks like an encrypted file. This device doesn't have its key, or the file wasn't loaded yet.", tone: "waiting" };
    return { title: "Not encrypted", text: "Discord can read this message.", tone: "warning" };
}

function describeFiles({ content, files }: DetailsInput, isEncrypted: boolean) {
    const count = (wanted: DetailsFile["state"]) => files.filter(({ state }) => state === wanted).length;
    const plain = count("plain"), sealed = count("sealed");
    return [
        isEncrypted && plain > 0 && (plain === files.length ? "The files aren't encrypted, so Discord can see them." : "Some of the files aren't encrypted, so Discord can see them."),
        sealed > 0 && (content || sealed < files.length) && `${sealed === files.length ? "The files" : "Some of the files"} couldn't be opened here yet.`,
        !isEncrypted && content && files.length > 0 && count("opened") === files.length && "The files are encrypted, only the text isn't."
    ].filter(it => typeof it === "string");
}

/** What the user can see about one message. There is never a key or anything secret in it */
export function describeDetails(input: DetailsInput): Details {
    const { content, result, files, openedFiles, getName } = input;
    const summary = getSummary(input);
    const text = result?.kind === "text" ? result : undefined;
    const opened = [...text ? [text] : [], ...openedFiles];
    const phrase = content && result ? getPhrase(content) : undefined;
    const raw = content && result && !isBare(content) ? reveal(content) : content;
    const main = opened[0];

    return {
        ...summary,
        notes: Array.from(new Set([...opened.flatMap(it => describeOpened(it, getName)), ...describeFiles(input, summary.tone === "good")])),
        rows: main ? [
            { label: "From", value: describeSender(input, opened) },
            { label: "Encrypted on", value: formatTime(main.time) },
            { label: "Encryption", value: "End-to-end with AES-256. The keys are safe against quantum computers" },
            { label: "Key", value: `Number ${main.epoch}` },
            ...text && content ? [{ label: "Hidden", value: raw === content ? "No, others see random letters" : "Yes, others see a phrase" }] : []
        ] : [],
        phrase,
        raw: raw || undefined,
        files: files.map(({ name, size }) => ({ name, size: formatSize(size) }))
    };
}
