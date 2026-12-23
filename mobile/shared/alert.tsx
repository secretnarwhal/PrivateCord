/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule } from "./discord";

export function openAlert(title: string, content: React.ReactNode, confirmText: string, isDestructive: boolean, onConfirm: () => void) {
    const { AlertActionButton, AlertModal } = valenced.discord.design.Design;
    const { ActionSheetActionCreators, AlertActionCreators } = valenced.discord.actions;

    ActionSheetActionCreators.hideAllActionSheets();
    // The keyboard, and what opens in its place, would cover the alert
    onModule("utils/native/KeyboardManagerUtils.tsx", ({ dismissGlobalKeyboard }) => dismissGlobalKeyboard());
    AlertActionCreators.openAlert("PRIVATECORD_ALERT", (
        <AlertModal
            title={title}
            extraContent={content}
            actions={
                <>
                    <AlertActionButton
                        text={confirmText}
                        variant={isDestructive ? "destructive" : "primary"}
                        onPress={onConfirm}
                    />
                    <AlertActionButton text="Cancel" variant="secondary" />
                </>
            }
        />
    ));
}
