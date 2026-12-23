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
}

interface PluginApi<T> {
    cleanup(...callbacks: (() => void)[]): void;
    jsonStorage: JsonStorage<T>;
}

interface PluginOptions<T> {
    jsonStorage: { load: boolean; default: T; };
    start(api: PluginApi<T>): void;
    SettingsComponent(props: { api: PluginApi<T>; }): React.ReactNode;
}

type Unpatch = () => void;
type Component = React.ComponentType<any>;

declare function plugin<T>(options: PluginOptions<T>): PluginOptions<T>;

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
        common: { flux: { Dispatcher: any; }; };
        design: { Design: Record<string, any>; };
        flux: { Stores: { MessageStore: any; UserStore: any; }; };
        utils: { modules: { finders: { getModuleWithImportedPath(path: string, callback: (exports: any) => void): Unpatch; }; }; };
    };
    externals: { ReactNativeClipboard: { Clipboard: { getString(): Promise<string>; setString(text: string): void; }; }; };
    modules: { native: { callNativeMethodSync(name: string, args: unknown[]): any; }; };
    patcher: {
        instead(object: any, name: string, hook: (this: any, args: any[], original: (...args: any[]) => any) => any): Unpatch;
    };
    react: { React: typeof React; ReactNative: Record<"Image" | "TouchableOpacity" | "View", Component>; };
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
