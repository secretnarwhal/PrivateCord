/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule, showToast } from "../../shared/discord";
import { openAlert } from "../../shared/sheets";

interface Settings {
    /** The IDs that Discord's modules had last. A bubble can open before Discord loads its chats itself */
    moduleIds: Record<string, number>;
}

/** What Discord's share window gets from the intent that opened it */
interface SharedContent {
    text: string;
    targetChannelId: string | null;
}

// Has to match `BUBBLE_TEXT` in the Kotlin part
const BUBBLE_TEXT = "privatecord.dm-bubble";
const DM = 1;
const DM_GUILD = "@me";

const MODULES = {
    ChannelHeader: "modules/main_tabs_v2/native/channel/header/ChannelHeader.tsx",
    ChatView: "modules/chat/native/ChatView.tsx",
    ContextMenuContainer: "design/components/ContextMenu/native/ContextMenuContainer.native.tsx",
    MessageManager: "modules/messages/MessageManager.tsx",
    PortalKeyboardRenderer: "modules/keyboard/native/PortalKeyboardRenderer.tsx",
    ReadStateActionCreators: "actions/ReadStateActionCreators.tsx"
};
type Modules = Record<keyof typeof MODULES, any>;

const defaultSettings: Settings = { moduleIds: {} };

/** The DM whose bubble is in use, null when that's the main window or none */
let activeChannel: string | null = null;
const activeListeners = new Set<() => void>();
let useStyles: (() => { header: object; chat: object; }) | undefined;

const callNative = (name: string, ...args: unknown[]) =>
    valenced.modules.native.callNativeMethodSync(`privatecord.dm-bubbles.${name}`, args);
const openApp = (path?: string) => callNative("open-app", path ?? null);
const openChat = (channelId: string) => openApp(`/channels/${DM_GUILD}/${channelId}`);

function setActiveChannel(channelId: string | null) {
    activeChannel = channelId;
    activeListeners.forEach(listener => listener());
}

const useIsActive = (channelId: string) => valenced.react.React.useSyncExternalStore(
    listener => {
        activeListeners.add(listener);
        return () => activeListeners.delete(listener);
    },
    () => activeChannel === channelId
);

const useStore = <T extends string | number | boolean>(store: any, getValue: () => T) => valenced.react.React.useSyncExternalStore(
    listener => {
        store.addChangeListener(listener);
        return () => store.removeChangeListener(listener);
    },
    getValue
);

function loadModules(ids: Settings["moduleIds"]): Modules | undefined {
    const { lookupModuleWithImportedPath } = valenced.discord.utils.modules.finders;
    const modules: Partial<Modules> = {};
    for (const [name, path] of Object.entries(MODULES)) {
        let [exports] = lookupModuleWithImportedPath(path);
        if (!exports && ids[path] != null) {
            // After an update of Discord this can be any other module
            try {
                __r(ids[path]);
            } catch { }
            [exports] = lookupModuleWithImportedPath(path);
        }
        if (!exports) return;
        modules[name as keyof Modules] = exports;
    }
    return modules as Modules;
}

function IconButton({ icon, label, onPress }: { icon: string; label: string; onPress(): void; }) {
    const { IconButton } = valenced.discord.design.Design;
    return (
        <IconButton
            variant="tertiary"
            size="sm"
            icon={valenced.assets.getAssetIdByName(icon)}
            accessibilityLabel={label}
            onPress={onPress}
        />
    );
}

function getStyles() {
    const { colors } = valenced.discord.common.tokens.Tokens.default;
    useStyles ??= valenced.discord.design.Design.createStyles({
        header: {
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            minHeight: 56,
            paddingHorizontal: 16,
            backgroundColor: colors.STANDALONE_CHANNEL_CONTENT_BACKGROUND,
            borderBottomWidth: 1,
            borderBottomColor: colors.STANDALONE_CHANNEL_HEADER_BORDER
        },
        chat: { flex: 1 }
    });
    return useStyles!();
}

function Chat({ channelId, isActive, modules }: { channelId: string; isActive: boolean; modules: Modules; }) {
    const { React, ReactNative: { BackHandler, View } } = valenced.react;
    const { ChannelStore, GatewayConnectionStore, ReadStateStore } = valenced.discord.flux.Stores;
    const { ContextMenuContainer } = modules.ContextMenuContainer;
    const { PortalKeyboardRenderer } = modules.PortalKeyboardRenderer;
    const ChannelHeader = modules.ChannelHeader.default;
    const ChatView = modules.ChatView.default;

    const styles = getStyles();
    const chatInputRef = React.useRef(null);
    const isKnown = useStore(ChannelStore, () => ChannelStore.getChannel(channelId) != null);
    const isConnected = useStore(GatewayConnectionStore, () => GatewayConnectionStore.isConnected());
    const isUnread = useStore(ReadStateStore, () => ReadStateStore.hasUnread(channelId));

    // Discord does both of these for the chat that is open in its main window
    React.useEffect(() => {
        if (isKnown) modules.MessageManager.default.fetchMessages({ channelId });
    }, [isKnown, isConnected]);
    React.useEffect(() => {
        if (isActive && isUnread) modules.ReadStateActionCreators.ack(channelId);
    }, [isActive, isUnread]);
    // Collapses the bubble. The main window would go back otherwise
    React.useEffect(() => {
        if (!isActive) return;
        const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
            BackHandler.exitApp();
            return true;
        });
        return () => subscription.remove();
    }, [isActive]);

    if (!isKnown) return null;
    const screenIndex = `privatecord-bubble-${channelId}`;
    return (
        <View style={styles.chat}>
            <View style={styles.header}>
                <ChannelHeader channelId={channelId} isNavigationScreen={false} screenIndex={screenIndex} />
                <IconButton icon="WindowLaunchIcon" label="Open in Discord" onPress={() => openChat(channelId)} />
            </View>
            <View style={styles.chat}>
                <ChatView
                    channelId={channelId}
                    guildId={DM_GUILD}
                    chatInputRef={chatInputRef}
                    screenIndex={screenIndex}
                    HACK_fixModalInteraction
                />
            </View>
            {/* There is one keyboard and menu for all windows, the last of these shows it */}
            {isActive && <PortalKeyboardRenderer portal={false} />}
            {isActive && <ContextMenuContainer />}
        </View>
    );
}

function Bubble({ channelId, moduleIds }: { channelId: string; moduleIds: Settings["moduleIds"]; }) {
    const { React } = valenced.react;
    const isActive = useIsActive(channelId);
    const modules = React.useMemo(() => loadModules(moduleIds), [isActive]);

    React.useEffect(() => {
        if (isActive && !modules) openChat(channelId);
    }, [isActive, modules]);

    return modules && <Chat channelId={channelId} isActive={isActive} modules={modules} />;
}

function openBubble(channelId: string) {
    const { ChannelStore, UserStore } = valenced.discord.flux.Stores;
    const user = UserStore.getUser(ChannelStore.getChannel(channelId).getRecipientId());
    const avatarPath = user.avatar
        ? `avatars/${user.id}/${user.avatar}.png?size=256`
        : `embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;

    valenced.modules.native
        .callNativeMethod("privatecord.dm-bubbles.open", [
            channelId,
            user.globalName ?? user.username,
            `https://cdn.discordapp.com/${avatarPath}`
        ])
        .then(isAllowed => {
            if (isAllowed) return;
            const { Text } = valenced.discord.design.Design;
            openAlert(
                "Allow chat bubbles",
                <Text variant="text-md/medium">Android has to allow bubbles for Discord first. Choose "All conversations can bubble" there.</Text>,
                "Open settings",
                false,
                () => callNative("open-settings")
            );
        }, () => showToast("Couldn't open the bubble"));
}

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        if (!callNative("is-supported")) return;

        const { onFluxEventDispatched } = valenced.discord.flux;
        const { instead } = valenced.patcher;

        valenced.modules.native.registerJSMethod("privatecord.dm-bubbles.active-changed", setActiveChannel);
        setActiveChannel(callNative("get-active"));

        for (const path of Object.values(MODULES)) {
            cleanup(onModule(path, (_, id) => {
                if (jsonStorage.cache?.moduleIds[path] !== id) jsonStorage.set({ moduleIds: { [path]: id } });
            }));
        }

        const BubbleContent = ({ channelId }: { channelId: string; }) => {
            const settings = jsonStorage.use();
            return settings && <Bubble channelId={channelId} moduleIds={settings.moduleIds} />;
        };
        cleanup(onModule("modules/share/native/ShareScreen.tsx", exports => {
            cleanup(instead(exports, "default", ([props], original) => {
                const screen = original(props);
                const { text, targetChannelId }: SharedContent = props.sharedContent;
                if (text !== BUBBLE_TEXT || !targetChannelId) return screen;
                const { cloneElement } = valenced.react.React;
                return cloneElement(screen, {}, cloneElement(screen.props.children, {}, <BubbleContent channelId={targetChannelId} />));
            }));
        }));

        cleanup(onModule("modules/main_tabs_v2/native/channel/header/PrivateChannelButtons.tsx", ({ default: Buttons }) => {
            cleanup(instead(Buttons, "type", (args, original) => {
                const { channelId } = args[0];
                const buttons = original(...args);
                if (!buttons || valenced.discord.flux.Stores.ChannelStore.getChannel(channelId)?.type !== DM) return buttons;
                return valenced.react.React.cloneElement(
                    buttons,
                    {},
                    <IconButton icon="ChatIcon" label="Open as chat bubble" onPress={() => openBubble(channelId)} />,
                    buttons.props.children
                );
            }));
        }));

        // The bubble only shows its chat and what opens over it, everything else is in the main window
        cleanup(onFluxEventDispatched("SHOW_ACTION_SHEET", payload => activeChannel ? { ...payload, appEntryKey: "share" } : payload));

        const openAppAfter = (object: any, name: string) => cleanup(instead(object, name, function (args, original) {
            const result = original.apply(this, args);
            if (activeChannel) openApp();
            return result;
        }));
        cleanup(
            onModule("modules/main_tabs_v2/RootNavigationRef.native.tsx", exports => {
                openAppAfter(exports.getRootNavigationRef(), "navigate");
                openAppAfter(exports, "runWhenRootNavigationReady");
            }),
            onModule("modules/main_tabs_v2/helpers/NavigationRouteUtils.native.tsx", exports => openAppAfter(exports, "navigateToRootTab")),
            onModule("modules/main_tabs_v2/native/modal/ModalDispatchQueue.tsx", exports => openAppAfter(exports.default, "enqueue")),
            onModule(MODULES.ChannelHeader, exports => cleanup(
                instead(exports, "navigateToChannelDetails", (args, original) => activeChannel ? openChat(activeChannel) : original(...args))
            )),
            onModule("modules/routing/router_utils.tsx", exports => cleanup(
                instead(exports, "transitionTo", (args, original) => activeChannel ? openApp(args[0]) : original(...args)),
                instead(exports, "transitionToGuild", (args, original) => {
                    const [guildId, channelId, messageId] = args;
                    if (!activeChannel) return original(...args);
                    openApp(`/${["channels", guildId, channelId, messageId].filter(Boolean).join("/")}`);
                })
            ))
        );
    },

    SettingsComponent() {
        const { Page, TableRowAssetIcon } = valenced.components;
        const { TableRow, TableRowGroup } = valenced.discord.design.Design;

        if (!callNative("is-supported")) {
            return (
                <Page>
                    <TableRowGroup>
                        <TableRow label="Chat bubbles need Android 12 or newer" />
                    </TableRowGroup>
                </Page>
            );
        }
        return (
            <Page>
                <TableRowGroup hasIcons>
                    <TableRow
                        label="Android's bubble settings"
                        subLabel={callNative("are-allowed")
                            ? "New direct messages open as bubbles"
                            : "Choose \"All conversations can bubble\" to get a bubble for every new direct message"}
                        icon={<TableRowAssetIcon name="ChatIcon" />}
                        arrow
                        onPress={() => callNative("open-settings")}
                    />
                </TableRowGroup>
            </Page>
        );
    }
});
