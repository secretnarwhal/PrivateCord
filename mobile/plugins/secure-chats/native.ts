/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const PREFIX = "privatecord.secure-chats.";

export const callNative = (name: string, ...args: unknown[]): Promise<any> => valenced.modules.native.callNativeMethod(PREFIX + name, args);
export const callNativeSync = (name: string, ...args: unknown[]): any => valenced.modules.native.callNativeMethodSync(PREFIX + name, args);
export const onNativeCall = (name: string, callback: (value: string) => void) => valenced.modules.native.registerJSMethod(PREFIX + name, callback);
