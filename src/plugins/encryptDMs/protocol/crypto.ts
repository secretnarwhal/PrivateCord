/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { gcm } from "@noble/ciphers/aes.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";

import { concat, isEqual, uint } from "./bytes";

export { sha256, xwing };

export type Random = (length: number) => Uint8Array<ArrayBuffer>;

const PREFIX = "PrivateCord EncryptDMs v2 ";
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;
export const NO_KEY = new Uint8Array(32);

const label = (name: string) => {
    const bytes = utf8ToBytes(PREFIX + name);
    return concat(uint(bytes.length, 1), bytes);
};

export const hash = (name: string, ...parts: Uint8Array[]) => sha256(concat(label(name), ...parts));

export const derive = (secret: Uint8Array, name: string, context: Uint8Array = new Uint8Array(), length = 32, salt: Uint8Array = NO_KEY) =>
    hkdf(sha256, secret, salt, concat(label(name), context), length);

export const mac = (key: Uint8Array, data: Uint8Array) => hmac(sha256, key, data);

/** Zeros mean that there is none, so everybody would know the key */
export const checkLinkKey = (linkKey: Uint8Array) => {
    if (linkKey.length !== 32 || isEqual(linkKey, NO_KEY)) throw new Error("Invalid link key");
    return linkKey;
};

/** nonce + ciphertext + tag */
export const seal = (key: Uint8Array, plain: Uint8Array, aad: Uint8Array, random: Random) => {
    const nonce = random(NONCE_BYTES);
    return concat(nonce, gcm(key, nonce, aad).encrypt(plain));
};

/** Throws if the key or aad is wrong */
export const open = (key: Uint8Array, sealed: Uint8Array, aad: Uint8Array) =>
    gcm(key, sealed.slice(0, NONCE_BYTES), aad).decrypt(sealed.slice(NONCE_BYTES));
