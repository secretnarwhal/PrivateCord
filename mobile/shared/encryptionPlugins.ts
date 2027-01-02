/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { WaitingMessage } from "../../src/plugins/secureChats/protocol/waiting";
import type { Attachment } from "./discord";

/** Encrypted by the plugin that returned it */
export interface Prepared {
    content: string;
    uploads: object[];
    /** What didn't fit in this message and has to be sent after it. The uploads belong to the last one, so they aren't encrypted yet then */
    rest?: string;
}

/** For texts that can be sent in parts. "encrypted" refuses to send it in another way, also if encryption was turned off while it had to wait */
export type Part = "any" | "encrypted";

interface Shared {
    /** Messages that are shown while they wait for encryption, by id. Missing if an older version made this object */
    waiting?: Map<string, WaitingMessage>;
    /** What Discord has of messages that are shown decrypted, by id. Missing if an older version made this object */
    sealedTexts?: Map<string, string>;
    /** The same for files */
    sealedFiles?: Map<string, Attachment>;
    /** SecureChats sets this while it's on */
    secureChats?: {
        isSecure(channelId: string): boolean;
        /**
         * Resolves with nothing if this isn't a secure chat. Rejects if nothing may be sent.
         * EncryptDMs calls this before it uses a password. A chat can get its first key at any moment, so if both plugins
         * only asked whether there is one, they could get different answers for the same message.
         * Without a part, which is how older versions call it, texts that are too long are refused
         */
        prepare(channelId: string, content: string, uploads: object[], editedId?: string, part?: Part): Promise<Prepared | undefined>;
    };
    /** EncryptDMs sets this while it's on. Returns the text if it was encrypted with a password */
    openPasswordText?(channelId: string, content: string): string | undefined;
    /** The files behind those that were encrypted with a password, so that they aren't encrypted twice */
    passwordUploads: WeakMap<object, object>;
    /** All files that are encrypted already */
    encryptedUploads: WeakSet<object>;
    /** Messages that were decrypted with a password */
    passwordMessages: Set<string>;
    /** Messages that are shown decrypted, with what they were decrypted to. For each plugin */
    decrypted: Record<string, Map<string, string>>;
}

/** Plugins are built separately, so this has to be global. It also stays when one of them is turned off, because Discord keeps showing what was decrypted */
export const shared: Shared = (globalThis as any).privateCordEncryption ??= {
    passwordUploads: new WeakMap(),
    encryptedUploads: new WeakSet(),
    passwordMessages: new Set(),
    decrypted: {}
};
