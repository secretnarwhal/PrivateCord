/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { fromBase64, toBase64 } from "../../../src/plugins/secureChats/protocol/bytes";

// JSON has no bytes
const BYTES = "$bytes";

export const toJson = (value: unknown) =>
    JSON.stringify(value, (_, it) => it instanceof Uint8Array ? { [BYTES]: toBase64(it) } : it);

export const fromJson = (text: string) =>
    JSON.parse(text, (_, it) => typeof it?.[BYTES] === "string" ? fromBase64(it[BYTES]) : it);
