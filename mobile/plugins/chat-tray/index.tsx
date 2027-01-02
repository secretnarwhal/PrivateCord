/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule } from "../../shared/discord";
import { getTrayButtons, TrayBadge, TrayButton } from "../../shared/tray";

interface Settings {
    /** IDs of buttons that are in the chat bar itself */
    pinned: Record<string, boolean>;
}

type Button = TrayButton & { id: string; };

/** The props of the buttons at the right side of Discord's text box */
interface BarProps {
    channel: { id: string; };
    shouldShowGiftButton: boolean;
    onPressExpression(tab: string): void;
    onPressAction(event: object, action: number): void;
}

const NITRO_GIFT = 3;
const ACTIVE_COLOR = "#5865f2";

const defaultSettings: Settings = { pinned: {} };

let useStyles: (() => Record<"badge" | "dot", object>) | undefined;

function getStyles() {
    const { colors } = valenced.discord.common.tokens.Tokens.default;
    const badge = {
        position: "absolute",
        top: 0,
        right: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 8,
        backgroundColor: colors.BADGE_NOTIFICATION_BACKGROUND ?? colors.STATUS_DANGER
    };
    useStyles ??= valenced.discord.design.Design.createStyles({
        badge: { ...badge, minWidth: 16, height: 16, paddingHorizontal: 4 },
        dot: { ...badge, top: 4, right: 4, width: 8, height: 8 }
    });
    return useStyles!();
}

function getButtons(bar?: BarProps): Button[] {
    const buttons: Button[] = [
        { id: "gifs", label: "GIFs", icon: "GifIcon", onPress: () => bar?.onPressExpression("gif") },
        { id: "stickers", label: "Stickers", icon: "StickerIcon", onPress: () => bar?.onPressExpression("sticker") }
    ];
    if (!bar || bar.shouldShowGiftButton) {
        buttons.push({ id: "gift", label: "Send a gift", icon: "GiftIcon", onPress: () => bar?.onPressAction({}, NITRO_GIFT) });
    }
    return [...Array.from(getTrayButtons(), ([id, button]) => ({ id, ...button })), ...buttons];
}

function mergeBadges(badges: (TrayBadge | undefined)[]): TrayBadge | undefined {
    const shown = badges.filter(badge => badge !== undefined);
    if (!shown.length) return;
    return {
        count: shown.reduce((sum, { count = 0 }) => sum + count, 0) || undefined,
        label: shown.map(({ label }) => label).join(", ")
    };
}

/** The button already says what it means */
function Badge({ count }: { count?: number; }) {
    const { Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    const styles = getStyles();
    return (
        <View style={count ? styles.badge : styles.dot} pointerEvents="none" importantForAccessibility="no-hide-descendants">
            {count && <Text variant="text-xs/bold" color="text-overlay-light">{count > 99 ? "99+" : count}</Text>}
        </View>
    );
}

function BarButton({ ActionButton, icon, isActive, badge, accessibilityLabel, ...props }: {
    ActionButton: React.ComponentType<any>;
    icon: string;
    isActive?: boolean;
    badge?: TrayBadge;
    accessibilityLabel: string;
    onPress?(): void;
}) {
    const { Image, View } = valenced.react.ReactNative;
    const Icon = valenced.react.React.useCallback(
        ({ style }: { style: object; }) => <Image source={valenced.assets.getAssetIdByName(icon)} style={style} />,
        [icon]
    );
    const button = (
        <ActionButton
            {...props}
            active={isActive}
            activeIconStyle={{ tintColor: ACTIVE_COLOR }}
            IconComponent={Icon}
            accessibilityLabel={badge ? `${accessibilityLabel}, ${badge.label}` : accessibilityLabel}
        />
    );
    return badge ? <View>{button}<Badge count={badge.count} /></View> : button;
}

function Tray({ ActionButton, buttons, channelId, pinned }: {
    ActionButton: React.ComponentType<any>;
    buttons: Button[];
    channelId: string;
    pinned: Settings["pinned"];
}) {
    const { ContextMenu } = valenced.discord.design.Design;
    const states = buttons.map(button => ({ ...button, isOn: button.useIsOn?.(channelId), badge: button.useBadge?.(channelId) }));
    const inTray = states.filter(({ id }) => !pinned[id]);

    return (
        <>
            {inTray.length > 0 && (
                <ContextMenu
                    align="above"
                    items={inTray.map(({ label, icon, isOn, badge, onPress }) => ({
                        label,
                        subLabel: badge?.label ?? (isOn == null ? undefined : isOn ? "On" : "Off"),
                        iconSource: valenced.assets.getAssetIdByName(icon),
                        action: () => onPress(channelId)
                    }))}
                >
                    {(props: object) => (
                        <BarButton
                            {...props}
                            ActionButton={ActionButton}
                            icon="ChevronSmallUpIcon"
                            isActive={inTray.some(({ isOn }) => isOn)}
                            badge={mergeBadges(inTray.map(({ badge }) => badge))}
                            accessibilityLabel="More buttons"
                        />
                    )}
                </ContextMenu>
            )}
            {states.filter(({ id }) => pinned[id]).map(({ id, label, icon, isOn, badge, onPress }) => (
                <BarButton
                    key={id}
                    ActionButton={ActionButton}
                    icon={icon}
                    isActive={isOn}
                    badge={badge}
                    accessibilityLabel={isOn == null ? label : `${label}, ${isOn ? "on" : "off"}`}
                    onPress={() => onPress(channelId)}
                />
            ))}
        </>
    );
}

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        let ActionButton: React.ComponentType<any> | undefined;

        const TrayForBar = ({ bar }: { bar: BarProps; }) => {
            const { pinned } = jsonStorage.use() ?? defaultSettings;
            const buttons = getButtons(bar);
            // Every button can use hooks, so this starts over if there are other buttons or other versions of them
            return (
                <Tray
                    key={buttons.map(({ id, useIsOn, useBadge }) => [id, !!useIsOn, !!useBadge]).join()}
                    ActionButton={ActionButton!}
                    buttons={buttons}
                    channelId={bar.channel.id}
                    pinned={pinned}
                />
            );
        };

        cleanup(
            onModule("modules/chat_input/native/action_buttons/ChatInputActionButton.tsx", exports => {
                ActionButton = exports.default;
            }),
            onModule("modules/chat_input/native/action_buttons/ChatInputRightActions.tsx", ({ default: RightActions }) => {
                cleanup(valenced.patcher.instead(RightActions, "type", ([props, ...rest], original) => {
                    if (!ActionButton) return original(props, ...rest);
                    const actions = original({ ...props, shouldShowGiftButton: false }, ...rest);
                    return valenced.react.React.cloneElement(actions, {}, <TrayForBar bar={props} />, actions.props.children);
                }));
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page, TableRowAssetIcon } = valenced.components;
        const { TableRowGroup, TableSwitchRow } = valenced.discord.design.Design;
        const { pinned } = jsonStorage.use() ?? defaultSettings;

        return (
            <Page>
                <TableRowGroup title="Always show in the chat bar" hasIcons>
                    {getButtons().map(({ id, label, icon }) => (
                        <TableSwitchRow
                            key={id}
                            label={label}
                            icon={<TableRowAssetIcon name={icon} />}
                            value={pinned[id] ?? false}
                            onValueChange={(value: boolean) => jsonStorage.set({ pinned: { [id]: value } })}
                        />
                    ))}
                </TableRowGroup>
            </Page>
        );
    }
});
