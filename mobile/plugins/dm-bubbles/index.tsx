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
const GROUP_DM = 3;
const DM_GUILD = "@me";

const MODULES = {
    BackPressTracking: "modules/routing/native/BackPressTracking.android.tsx",
    ChannelHeader: "modules/main_tabs_v2/native/channel/header/ChannelHeader.tsx",
    ChatView: "modules/chat/native/ChatView.tsx",
    ContextMenuContainer: "design/components/ContextMenu/native/ContextMenuContainer.native.tsx",
    KeyboardHeight: "modules/action_sheet/native/useKeyboardActionSheetHeight.tsx",
    KeyboardSpace: "modules/main_tabs_v2/native/channel/useChannelSafeAreaHeightSharedValue.android.tsx",
    MessageManager: "modules/messages/MessageManager.tsx",
    PortalKeyboardRenderer: "modules/keyboard/native/PortalKeyboardRenderer.tsx",
    PortalKeyboardUIStore: "modules/keyboard/native/PortalKeyboardUIStore.native.tsx",
    ReadStateActionCreators: "actions/ReadStateActionCreators.tsx",
    WindowDimensions: "modules/screen/useWindowDimensions.native.tsx"
};
const KEYBOARD_UI_STORE = "modules/keyboard/native/KeyboardUIStore.native.tsx";
const NOTIFICATION_UTILS = "modules/notifications/NotificationTextUtils.tsx";
const AVATAR_UTILS = "utils/AvatarUtils.tsx";
const CHANNEL_NAME_UTILS = "modules/channel/useChannelName.tsx";
type Modules = Record<keyof typeof MODULES | "Reanimated", any>;

const defaultSettings: Settings = { moduleIds: {} };

/** The chat whose bubble is in use, null when that's the main window or none */
let activeChannel: string | null = null;
/** The same one, but only while its window has the focus. Nobody reads a bubble without it */
let focusedChannel: string | null = null;
/** How much of that bubble the system keyboard covers */
let systemKeyboardHeight = 0;
const windowListeners = new Set<() => void>();
const windowStore = {
    addChangeListener: (listener: () => void) => windowListeners.add(listener),
    removeChangeListener: (listener: () => void) => windowListeners.delete(listener)
};
/** The space below the chat of a bubble, an animated value */
let KeyboardSpace: React.Context<unknown>;
let useStyles: (() => { header: object; chat: object; notLoaded: object; }) | undefined;

const callNative = (name: string, ...args: unknown[]) =>
    valenced.modules.native.callNativeMethodSync(`privatecord.dm-bubbles.${name}`, args);
const openApp = (path?: string) => callNative("open-app", path ?? null);
/** Discord also navigates by itself, mostly when it starts. That shouldn't open the app behind the bubble */
const isLeaving = () => activeChannel != null && callNative("was-touched");
const openChat = (channelId: string) => openApp(`/channels/${DM_GUILD}/${channelId}`);

function updateWindows() {
    const wasInBubble = activeChannel != null;
    activeChannel = callNative("get-active");
    focusedChannel = callNative("get-focused");
    windowListeners.forEach(listener => listener());

    // The main window didn't mark its chat as read while it was behind the bubble
    if (!wasInBubble || activeChannel != null) return;
    const channelId = valenced.discord.flux.Stores.SelectedChannelStore.getChannelId();
    valenced.discord.common.flux.Dispatcher.dispatch({ type: "TRY_ACK", channelId, location: {} });
}

function setSystemKeyboardHeight(height: number) {
    systemKeyboardHeight = height;
    windowListeners.forEach(listener => listener());
}

const useStore = <T extends string | number | boolean>(store: any, getValue: () => T) => valenced.react.React.useSyncExternalStore(
    listener => {
        store.addChangeListener(listener);
        return () => store.removeChangeListener(listener);
    },
    getValue
);

const useIsActive = (channelId: string) => useStore(windowStore, () => activeChannel === channelId);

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

    const { filters, lookupModule } = valenced.modules.finders;
    [modules.Reanimated] = lookupModule(filters.withProps("makeMutable", "useSharedValue"));
    return modules.Reanimated && modules as Modules;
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
        chat: { flex: 1 },
        notLoaded: { flex: 1, justifyContent: "center", gap: 16, padding: 32 }
    });
    return useStyles!();
}

/** Discord only knows how far the keyboard reaches into its main window */
function useKeyboardSpace(modules: Modules, isActive: boolean, bubbleHeight: number) {
    const restingSpace = modules.KeyboardSpace.useChannelSafeAreaRestingHeight();
    const systemKeyboard = useStore(windowStore, () => systemKeyboardHeight);
    const isPanelOpen = modules.PortalKeyboardUIStore.PortalKeyboardUIStore.useField("keyboard") != null;
    // Discord places its own keyboards, like the one for photos, from the top
    const panelTop = modules.WindowDimensions.default({ ignoreKeyboard: true }).height - modules.KeyboardHeight.default().minimum;

    let space = restingSpace;
    if (isActive) space = Math.max(space, isPanelOpen ? bubbleHeight - panelTop : systemKeyboard);

    const animatedSpace = modules.Reanimated.useSharedValue(space);
    valenced.react.React.useEffect(() => {
        animatedSpace.set(space);
    }, [space]);
    return animatedSpace;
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
    const isFocused = useStore(windowStore, () => focusedChannel === channelId);
    const [height, setHeight] = React.useState(0);
    const keyboardSpace = useKeyboardSpace(modules, isActive, height);

    // Discord does both of these for the chat that is open in its main window
    React.useEffect(() => {
        if (isKnown) modules.MessageManager.default.fetchMessages({ channelId });
    }, [isKnown, isConnected]);
    React.useEffect(() => {
        if (isFocused && isUnread) modules.ReadStateActionCreators.ack(channelId);
    }, [isFocused, isUnread]);
    // Collapses the bubble. The main window would go back otherwise, or if it can't, Android would only hide the bubble's window.
    // Discord only gets the gesture while one of the listeners that it knows of is there
    React.useEffect(() => {
        if (!isActive) return;
        const subscription = modules.BackPressTracking.addBackPressListener(() => {
            BackHandler.exitApp();
            return true;
        });
        return () => subscription.remove();
    }, [isActive]);

    if (!isKnown) return null;
    const screenIndex = `privatecord-bubble-${channelId}`;
    return (
        <View style={styles.chat} onLayout={(event: any) => setHeight(event.nativeEvent.layout.height)}>
            <View style={styles.header}>
                <ChannelHeader channelId={channelId} isNavigationScreen={false} screenIndex={screenIndex} />
                <IconButton icon="WindowLaunchIcon" label="Open in Discord" onPress={() => openChat(channelId)} />
            </View>
            <View style={styles.chat}>
                <KeyboardSpace.Provider value={keyboardSpace}>
                    <ChatView
                        channelId={channelId}
                        guildId={DM_GUILD}
                        chatInputRef={chatInputRef}
                        screenIndex={screenIndex}
                        HACK_fixModalInteraction
                    />
                </KeyboardSpace.Provider>
            </View>
            {/* There is one keyboard and menu for all windows, the last of these shows it */}
            {isActive && <PortalKeyboardRenderer portal={false} />}
            {isActive && <ContextMenuContainer />}
        </View>
    );
}

function NotLoaded({ channelId }: { channelId: string; }) {
    const { View } = valenced.react.ReactNative;
    const { Button, Text } = valenced.discord.design.Design;
    return (
        <View style={getStyles().notLoaded}>
            <Text variant="text-md/medium" style={{ textAlign: "center" }}>Discord was updated. Open this chat in the app once, then it works here again.</Text>
            <Button text="Open in Discord" onPress={() => openChat(channelId)} />
        </View>
    );
}

function Bubble({ channelId, moduleIds }: { channelId: string; moduleIds: Settings["moduleIds"]; }) {
    const isActive = useIsActive(channelId);
    const modules = valenced.react.React.useMemo(() => loadModules(moduleIds), [isActive]);
    return modules
        ? <Chat channelId={channelId} isActive={isActive} modules={modules} />
        : <NotLoaded channelId={channelId} />;
}

const getUserName = (user: any): string => user.globalName ?? user.username;

/** A DM or group, as the Kotlin part needs it */
function getChat(channelId: string) {
    const { ChannelStore, RelationshipStore, UserStore } = valenced.discord.flux.Stores;
    const channel = ChannelStore.getChannel(channelId);

    if (channel.type === GROUP_DM) {
        const { lookupModuleWithImportedPath } = valenced.discord.utils.modules.finders;
        const [avatarUtils] = lookupModuleWithImportedPath(AVATAR_UTILS);
        const [channelNameUtils] = lookupModuleWithImportedPath(CHANNEL_NAME_UTILS);
        // Groups without an icon have one of the pictures that come with the app
        const icon: string | number = avatarUtils.default.getChannelIconURL({
            id: channelId,
            icon: channel.icon,
            applicationId: channel.getApplicationId(),
            size: 96
        });
        return {
            id: channelId,
            name: channelNameUtils.computeChannelName(channel, UserStore, RelationshipStore),
            avatar: typeof icon === "number" ? valenced.react.ReactNative.Image.resolveAssetSource(icon).uri : icon,
            isGroup: true
        };
    }

    const user = UserStore.getUser(channel.getRecipientId());
    const avatarPath = user.avatar
        ? `avatars/${user.id}/${user.avatar}.png?size=256`
        : `embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
    return { id: channelId, name: getUserName(user), avatar: `https://cdn.discordapp.com/${avatarPath}`, isGroup: false };
}

const isPrivateChat = (channelId: string) =>
    [DM, GROUP_DM].includes(valenced.discord.flux.Stores.ChannelStore.getChannel(channelId)?.type);

/** Android's notifications only bring bubbles for messages that arrive while Discord isn't open */
function receiveMessage(message: any) {
    const channelId = message.channel_id;
    if (!isPrivateChat(channelId) || channelId === focusedChannel || valenced.react.ReactNative.AppState.currentState !== "active") return;

    // Discord loads this for its own banner
    const [utils] = valenced.discord.utils.modules.finders.lookupModuleWithImportedPath(NOTIFICATION_UTILS);
    const includesOpenChat = !callNative("is-app-visible") || utils.shouldIncludeSelectedChannel();
    if (!utils.shouldNotify(message, channelId, includesOpenChat)) return;

    const { ChannelStore, UserStore } = valenced.discord.flux.Stores;
    const author = UserStore.getUser(message.author.id);
    const { body } = utils.makeTextChatNotification(ChannelStore.getChannel(channelId), message, author);
    return valenced.modules.native.callNativeMethod(
        "privatecord.dm-bubbles.receive",
        [getChat(channelId), message.id, getUserName(author), body || "Sent an attachment"]
    );
}

function markAsRead(channelId: string) {
    const { ReadStateStore } = valenced.discord.flux.Stores;
    if (!isPrivateChat(channelId) || ReadStateStore.hasUnread(channelId)) return;
    return valenced.modules.native.callNativeMethod("privatecord.dm-bubbles.mark-as-read", [channelId, ReadStateStore.ackMessageId(channelId) ?? "0"]);
}

function openBubble(channelId: string) {
    valenced.modules.native
        .callNativeMethod("privatecord.dm-bubbles.open", [getChat(channelId)])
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
        const { registerJSMethod } = valenced.modules.native;
        const { instead } = valenced.patcher;

        registerJSMethod("privatecord.dm-bubbles.windows-changed", updateWindows);
        registerJSMethod("privatecord.dm-bubbles.keyboard-changed", setSystemKeyboardHeight);
        updateWindows();

        for (const path of Object.values(MODULES)) {
            cleanup(onModule(path, (_, id) => {
                if (jsonStorage.cache?.moduleIds[path] !== id) jsonStorage.set({ moduleIds: { [path]: id } });
            }));
        }

        // Discord marks the chat that is open in its main window as read, also while only a bubble is visible
        cleanup(onModule("modules/panels/isChannelFocused.native.tsx", exports => {
            cleanup(instead(exports, "isChannelFocusedForReadStateAck", (args, original) => original(...args) && callNative("is-app-visible")));
        }));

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

        KeyboardSpace = valenced.react.React.createContext<unknown>(null);
        cleanup(onModule(MODULES.KeyboardSpace, exports => {
            cleanup(instead(exports, "default", (args, original) => {
                const space = original(...args);
                return valenced.react.React.useContext(KeyboardSpace) ?? space;
            }));
        }));

        // Discord reads what its own keyboards show, like the tab for GIFs, per window, but only ever sets it for the main one
        cleanup(onModule(KEYBOARD_UI_STORE, exports => {
            const { setKeyboardContext } = exports;
            const setInBubble = (type: string, context: object | undefined) => {
                if (activeChannel && context && type !== "system") setKeyboardContext(type, context, "share");
            };
            cleanup(
                instead(exports, "setKeyboardContext", (args, original) => {
                    original(...args);
                    setInBubble(args[0], args[1]);
                }),
                instead(exports, "setKeyboardType", (args, original) => {
                    original(...args);
                    setInBubble(args[0].type, args[0].context);
                })
            );
        }));

        cleanup(onModule("modules/main_tabs_v2/native/channel/header/PrivateChannelButtons.tsx", ({ default: Buttons }) => {
            cleanup(instead(Buttons, "type", (args, original) => {
                const { channelId } = args[0];
                const buttons = original(...args);
                if (!buttons || !isPrivateChat(channelId)) return buttons;
                return valenced.react.React.cloneElement(
                    buttons,
                    {},
                    <IconButton icon="ChatIcon" label="Open as chat bubble" onPress={() => openBubble(channelId)} />,
                    buttons.props.children
                );
            }));
        }));

        // These run before Discord handles the event
        const afterEvent = (type: string, handle: (payload: any) => unknown) => cleanup(onFluxEventDispatched(type, payload => {
            Promise.resolve(payload).then(handle).catch(error => console.error("[DM Bubbles]", type, error));
            return payload;
        }));
        afterEvent("MESSAGE_CREATE", ({ message, optimistic }) => optimistic || receiveMessage(message));
        afterEvent("CHANNEL_ACK", ({ channelId }) => markAsRead(channelId));
        afterEvent("MESSAGE_ACK", ({ channelId }) => markAsRead(channelId));

        // The bubble only shows its chat and what opens over it, everything else is in the main window
        cleanup(onFluxEventDispatched("SHOW_ACTION_SHEET", payload => activeChannel ? { ...payload, appEntryKey: "share" } : payload));

        const openAppAfter = (object: any, name: string) => cleanup(instead(object, name, function (args, original) {
            const result = original.apply(this, args);
            if (isLeaving()) openApp();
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
                instead(exports, "transitionTo", (args, original) => isLeaving() ? openApp(args[0]) : original(...args)),
                instead(exports, "transitionToGuild", (args, original) => {
                    const [guildId, channelId, messageId] = args;
                    if (!isLeaving()) return original(...args);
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
                            ? "New messages in DMs and groups open as bubbles"
                            : "Choose \"All conversations can bubble\" to get a bubble for every new message in DMs and groups"}
                        icon={<TableRowAssetIcon name="ChatIcon" />}
                        arrow
                        onPress={() => callNative("open-settings")}
                    />
                </TableRowGroup>
            </Page>
        );
    }
});
