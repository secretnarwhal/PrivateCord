/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** Encrypted by the plugin that returned it */
export interface Prepared {
    content: string;
    uploads: object[];
}

interface Shared {
    /** SecureChats sets this while it's on */
    secureChats?: {
        isSecure(channelId: string): boolean;
        /**
         * Resolves with nothing if this isn't a secure chat. Rejects if nothing may be sent.
         * EncryptDMs calls this before it uses a password. A chat can get its first key at any moment, so if both plugins
         * only asked whether there is one, they could get different answers for the same message
         */
        prepare(channelId: string, content: string, uploads: object[], editedId?: string): Promise<Prepared | undefined>;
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
