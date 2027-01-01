/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface TrayButton {
    label: string;
    /** Name of one of Discord's icons */
    icon: string;
    /** Runs as a React hook. Only for buttons that turn something on and off */
    useIsOn?(channelId: string): boolean;
    onPress(channelId: string): void;
}

/** Plugins are built separately, so this has to be global for them to share it. They can start in any order */
export const getTrayButtons = (): Map<string, TrayButton> => (globalThis as any).privateCordTray ??= new Map();

export function addTrayButton(id: string, button: TrayButton) {
    getTrayButtons().set(id, button);
    return () => { getTrayButtons().delete(id); };
}
