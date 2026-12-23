/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule } from "./discord";

export const closeSheets = () => valenced.discord.actions.ActionSheetActionCreators.hideAllActionSheets();

export function openSheet(title: string, children: React.ReactNode) {
    const { ActionSheet, BottomSheetTitleHeader } = valenced.discord.design.Design;
    const Sheet = () => (
        <ActionSheet scrollable header={<BottomSheetTitleHeader title={title} />}>
            {children}
        </ActionSheet>
    );
    valenced.discord.actions.ActionSheetActionCreators.openLazy(Promise.resolve({ default: Sheet }), "PRIVATECORD_SHEET", {});
}

export function openAlert(title: string, content: React.ReactNode, confirmText: string, isDestructive: boolean, onConfirm: () => unknown) {
    const { AlertActionButton, AlertModal } = valenced.discord.design.Design;
    closeSheets();
    // The keyboard, and what opens in its place, would cover the alert
    onModule("utils/native/KeyboardManagerUtils.tsx", ({ dismissGlobalKeyboard }) => dismissGlobalKeyboard());
    valenced.discord.actions.AlertActionCreators.openAlert("PRIVATECORD_ALERT", (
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
