/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule } from "../../shared/discord";
import { getTrayButtons, TrayButton } from "../../shared/tray";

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

function BarButton({ ActionButton, icon, isActive, ...props }: {
    ActionButton: React.ComponentType<any>;
    icon: string;
    isActive?: boolean;
    accessibilityLabel: string;
    onPress?(): void;
}) {
    const { Image } = valenced.react.ReactNative;
    const Icon = valenced.react.React.useCallback(
        ({ style }: { style: object; }) => <Image source={valenced.assets.getAssetIdByName(icon)} style={style} />,
        [icon]
    );
    return <ActionButton {...props} active={isActive} activeIconStyle={{ tintColor: ACTIVE_COLOR }} IconComponent={Icon} />;
}

function Tray({ ActionButton, buttons, channelId, pinned }: {
    ActionButton: React.ComponentType<any>;
    buttons: Button[];
    channelId: string;
    pinned: Settings["pinned"];
}) {
    const { ContextMenu } = valenced.discord.design.Design;
    const states = buttons.map(button => ({ ...button, isOn: button.useIsOn?.(channelId) }));
    const inTray = states.filter(({ id }) => !pinned[id]);

    return (
        <>
            {inTray.length > 0 && (
                <ContextMenu
                    align="above"
                    items={inTray.map(({ label, icon, isOn, onPress }) => ({
                        label,
                        subLabel: isOn == null ? undefined : isOn ? "On" : "Off",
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
                            accessibilityLabel="More buttons"
                        />
                    )}
                </ContextMenu>
            )}
            {states.filter(({ id }) => pinned[id]).map(({ id, label, icon, isOn, onPress }) => (
                <BarButton
                    key={id}
                    ActionButton={ActionButton}
                    icon={icon}
                    isActive={isOn}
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
            // Every button can use hooks, so this starts over if there are other buttons
            return (
                <Tray
                    key={buttons.map(({ id }) => id).join()}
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
