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
    set(value: Partial<T>): Promise<void>;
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
    components: { Page: Component; };
    discord: {
        actions: { ToastActionCreators: { open(key: string, options: { text: string; }): void; }; };
        common: { flux: { Dispatcher: any; }; };
        design: { Design: Record<"Stack" | "TableRowGroup" | "TableSwitchRow" | "TextInput", Component>; };
        flux: { Stores: { MessageStore: any; }; };
        utils: { modules: { finders: { getModuleWithImportedPath(path: string, callback: (exports: any) => void): Unpatch; }; }; };
    };
    modules: { native: { callNativeMethodSync(name: string, args: unknown[]): any; }; };
    patcher: {
        instead(object: any, name: string, hook: (this: any, args: any[], original: (...args: any[]) => any) => any): Unpatch;
    };
    react: { React: typeof React; };
};
