/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** What the SecureChats plugin tells EncryptDMs, so that only one of them encrypts a message */
interface SecureChats {
    isSecure(channelId: string): boolean;
    /** Whether SecureChats encrypts what is sent here. Rejects if nobody can know it yet, and then nothing may be sent */
    handlesChat(channelId: string, editedId?: string): Promise<boolean>;
    /** Messages that were decrypted with a password */
    passwordMessages: Set<string>;
}

/** Plugins are built separately, so this has to be global. It's empty while SecureChats isn't on */
export const getSecureChats = (): SecureChats | undefined => (globalThis as any).privateCordSecureChats;

export function setSecureChats(secureChats: SecureChats) {
    (globalThis as any).privateCordSecureChats = secureChats;
    return () => { (globalThis as any).privateCordSecureChats = undefined; };
}
