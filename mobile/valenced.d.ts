/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// The parts of Valenced's plugin API that these plugins use. Its modules load lazily, so only read them once a plugin runs

interface JsonStorage<T> {
    /** Undefined until it is loaded */
    cache?: T;
    get(): Promise<T>;
    /** Merges the value into what is saved, or replaces that */
    set(value: Partial<T>, replace?: boolean): Promise<void>;
    use(): T | undefined;
    /** Also called when the saved value is loaded. Returns a function to unsubscribe */
    subscribe(callback: () => void): () => void;
}

interface PluginApi<T> {
    cleanup(...callbacks: (() => void)[]): void;
    jsonStorage: JsonStorage<T>;
}

interface PluginOptions<T> {
    jsonStorage?: { load: boolean; default: T; };
    start(api: PluginApi<T>): void;
    SettingsComponent?(props: { api: PluginApi<T>; }): React.ReactNode;
}

type Unpatch = () => void;
type Component = React.ComponentType<any>;

declare function plugin<T>(options: PluginOptions<T>): PluginOptions<T>;

/** Discord's require */
declare function __r(id: number): any;

declare const valenced: {
    assets: { getAssetIdByName(name: string): number | undefined; };
    components: Record<"Page" | "TableRowAssetIcon", Component>;
    discord: {
        actions: {
            ActionSheetActionCreators: {
                openLazy(sheet: Promise<{ default: Component; }>, key: string, props: object): void;
                hideAllActionSheets(): void;
            };
            AlertActionCreators: { openAlert(key: string, alert: React.ReactElement): void; };
            ToastActionCreators: { open(key: string, options: { text: string; }): void; };
        };
        common: { flux: { Dispatcher: any; }; tokens: { Tokens: any; }; };
        design: { Design: Record<string, any>; };
        flux: {
            Stores: Record<"ChannelStore" | "DraftStore" | "GatewayConnectionStore" | "MessageStore" | "ReadStateStore" | "ReferencedMessageStore" | "RelationshipStore" | "SelectedChannelStore" | "StickersStore" | "ThemeStore" | "UploadAttachmentStore" | "UserStore", any>;
            onFluxEventDispatched(type: string, patch: (payload: any) => object | undefined): Unpatch;
        };
        utils: {
            modules: {
                finders: {
                    getModuleWithImportedPath(path: string, callback: (exports: any, id: number) => void): Unpatch;
                    /** Only finds modules that are loaded already */
                    lookupModuleWithImportedPath(path: string): [exports?: any, id?: number];
                };
            };
        };
    };
    externals: {
        Gorhom: { BottomSheet: { BottomSheetScrollView: React.ComponentType<any>; }; };
        ReactNativeClipboard: { Clipboard: { getString(): Promise<string>; setString(text: string): void; }; };
        ReactNativeSafeAreaContext: { ReactNativeSafeAreaContext: { useSafeAreaInsets(): { bottom: number; }; }; };
    };
    modules: {
        finders: {
            filters: { withProps(...names: string[]): unknown; };
            /** Only finds modules that are loaded already with this kind of filter */
            lookupModule(filter: unknown): [exports?: any, id?: number];
        };
        native: {
            callNativeMethod(name: string, args: unknown[]): Promise<any>;
            callNativeMethodSync(name: string, args: unknown[]): any;
            registerJSMethod(name: string, method: (...args: any[]) => unknown): void;
        };
    };
    patcher: {
        instead(object: any, name: string, hook: (this: any, args: any[], original: (...args: any[]) => any) => any): Unpatch;
    };
    react: { React: typeof React; ReactNative: Record<"Image" | "TouchableOpacity" | "View", Component> & { PermissionsAndroid: { request(permission: string): Promise<string>; }; Image: { getSize(url: string, onSize: () => void, onError: (error: unknown) => void): void; resolveAssetSource(asset: number): { uri: string; }; }; AppState: { currentState: string; }; BackHandler: any; Animated?: any; }; };
};

declare namespace valenced {
    // The types of JSX that is made with valenced.react.React.createElement
    namespace JSX {
        type Element = React.JSX.Element;
        type ElementType = React.JSX.ElementType;
        interface ElementAttributesProperty extends React.JSX.ElementAttributesProperty { }
        interface ElementChildrenAttribute extends React.JSX.ElementChildrenAttribute { }
        interface IntrinsicAttributes extends React.JSX.IntrinsicAttributes { }
    }
}
