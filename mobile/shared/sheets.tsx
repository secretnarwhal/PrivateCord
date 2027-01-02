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

function findScrolling() {
    try {
        const { BottomSheetScrollView } = valenced.externals.Gorhom.BottomSheet;
        const { useSafeAreaInsets } = valenced.externals.ReactNativeSafeAreaContext.ReactNativeSafeAreaContext;
        if (BottomSheetScrollView) return { BottomSheetScrollView, useSafeAreaInsets };
    } catch (error) {
        console.error("PrivateCord", error);
    }
}

/** For content that can be higher than the screen. "scrollable" alone only tells Discord that there is something inside that scrolls */
export function openLongSheet(title: string, children: React.ReactNode) {
    const { BottomSheet, BottomSheetTitleHeader } = valenced.discord.design.Design;
    const scrolling = findScrolling();
    // The top of a normal sheet can still be used
    if (!scrolling) return openSheet(title, children);

    const { BottomSheetScrollView, useSafeAreaInsets } = scrolling;
    const Sheet = () => {
        const { bottom } = useSafeAreaInsets();
        return (
            <BottomSheet scrollable header={<BottomSheetTitleHeader title={title} />}>
                <BottomSheetScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: bottom + 16 }}>
                    {children}
                </BottomSheetScrollView>
            </BottomSheet>
        );
    };
    valenced.discord.actions.ActionSheetActionCreators.openLazy(Promise.resolve({ default: Sheet }), "PRIVATECORD_SHEET", {});
}

/** Closes the sheets, because an alert can be behind them */
export function showAlert(alert: React.ReactElement) {
    closeSheets();
    // The keyboard, and what opens in its place, would cover the alert
    onModule("utils/native/KeyboardManagerUtils.tsx", ({ dismissGlobalKeyboard }) => dismissGlobalKeyboard());
    valenced.discord.actions.AlertActionCreators.openAlert("PRIVATECORD_ALERT", alert);
}

export function openAlert(title: string, content: React.ReactNode, confirmText: string, isDestructive: boolean, onConfirm: () => unknown) {
    const { AlertActionButton, AlertModal } = valenced.discord.design.Design;
    showAlert(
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
    );
}
