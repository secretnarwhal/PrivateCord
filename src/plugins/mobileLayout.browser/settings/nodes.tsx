/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IconType } from "@plugins/mobileLayout.browser/common";
import { lodash } from "@webpack/common";
import { ComponentType, ReactNode } from "react";

// The kinds of nodes that make up Discord's settings, as numbered by Discord
export const NodeType = {
    SECTION: 1,
    SIDEBAR_ITEM: 2,
    PANEL: 3,
    CATEGORY: 5,
    NESTED_PANEL: 11,
    BUTTON: 13,
    TOGGLE: 14,
    SLIDER: 15,
    SELECT: 16,
    RADIO: 17,
    CUSTOM: 19,
} as const;

export interface SettingNode {
    key: string;
    type: number;
    parent?: SettingNode;
    layout?: SettingNode[];
    buildLayout?(): SettingNode[];
    initialize?(): void | (() => void);
    usePredicate?(): boolean;
    useTitle?(): string;
    useSubtitle?(): ReactNode;
    useSearchTerms?(): string[];
    useLabel?(): string;
    useDisabled?(): boolean;
    useInlineNotice?(): { text?: ReactNode; notice?: ComponentType } | null | undefined;
    useTrailingDecoration?(): { text?: ReactNode } | null | undefined;
    icon?: any;
    onClick?(): void;
    Component?: ComponentType;
    StronglyDiscouragedCustomComponent?: ComponentType;

    useValue?(): any;
    setValue?(value: any): void;
    useOptions?(): { value?: any; id?: any; name?: ReactNode; label?: ReactNode; desc?: ReactNode }[];
    selectionMode?: string;

    minValue?: number;
    maxValue?: number;
    markers?: number[];
    stickToMarkers?: boolean;
    getInitialValue?(): number;
    useExternalValue?(): number;
    useDefaultValue?(): number;
    asValueChanges?(value: number): void;
    onValueRender?(value: number): string;

    // Ours. Discord passes everything it doesn't know on to the renderer
    isMobilePage?: boolean;
    // Text below the card
    useNote?(): ReactNode;
    // Belongs into the same card as the rows around it
    isRow?: boolean;
    isDanger?: boolean;
    // Without an arrow
    isPlain?: boolean;
    step?: number;
    isBeta?: boolean;
}

export type Overrides = Partial<
    Omit<SettingNode, "key" | "type"> & {
        title: string;
        subtitle: ReactNode;
        note: ReactNode;
        trailing: string;
    }
>;

export function withOverrides(node: SettingNode, overrides: Overrides): SettingNode {
    const { title, subtitle, note, trailing, ...rest } = overrides;
    const result = { ...node, ...rest };
    if (title !== undefined) result.useTitle = () => title;
    if ("subtitle" in overrides) result.useSubtitle = () => subtitle;
    if (note !== undefined) result.useNote = () => note;
    if (trailing !== undefined) result.useTrailingDecoration = () => ({ text: trailing });
    return result;
}

export const define = (key: string, type: number, overrides: Overrides) =>
    withOverrides({ key: `vc_mobile_${key}`, type }, overrides);

// A row, or anything else, that is drawn by a component of ours
export const custom = (
    key: string,
    searchTerm: string,
    Component: ComponentType,
    overrides: Overrides = {},
) =>
    define(key, NodeType.CUSTOM, {
        Component,
        useSearchTerms: () => [searchTerm],
        ...overrides,
    });

export const customRow = (
    key: string,
    searchTerm: string,
    Component: ComponentType,
    overrides: Overrides = {},
) => custom(key, searchTerm, Component, { isRow: true, ...overrides });

export const link = (key: string, title: string, onClick: () => void, overrides: Overrides = {}) =>
    define(key, NodeType.BUTTON, { title, useLabel: () => title, onClick, ...overrides });

export const toggle = (
    key: string,
    title: string,
    useValue: () => boolean,
    setValue: (value: boolean) => void,
    overrides: Overrides = {},
) => define(key, NodeType.TOGGLE, { title, useValue, setValue, ...overrides });

export const radio = (
    key: string,
    title: string,
    options: { value: any; name: string; desc?: string }[],
    useValue: () => any,
    setValue: (value: any) => void,
    overrides: Overrides = {},
) =>
    define(key, NodeType.RADIO, {
        title,
        useOptions: () => options,
        useValue,
        setValue,
        ...overrides,
    });

export interface Page {
    key: string;
    title: string;
    panelKey: string;
    icon?: IconType;
    useTrailing?(): string | undefined;
    usePredicate?(): boolean;
    categories: SettingNode[];
}

// Everything that's in Discord's own settings
let originals: Record<string, SettingNode> = {};

export function setOriginals(sections: SettingNode[]) {
    originals = {};
    const collect = (node: SettingNode) => {
        originals[node.key] = node;
        node.buildLayout?.().forEach(collect);
    };
    sections.forEach(collect);
}

export const getOriginal = (key: string): SettingNode | undefined => originals[key];

// Returns a list, because Discord doesn't have all of them on every device
export function original(key: string, overrides: Overrides = {}) {
    const node = originals[key];
    return node ? [withOverrides(node, overrides)] : [];
}

export const category = (key: string, title: string | undefined, layout: SettingNode[], overrides: Overrides = {}) =>
    withOverrides(
        { ...lodash.pick(originals[key], ["initialize", "usePredicate"]), key, type: NodeType.CATEGORY, buildLayout: () => layout },
        { title, ...overrides },
    );

// The real app has the descriptions of most settings below the card
export const originalWithNote = (key: string, title?: string, overrides: Overrides = {}) =>
    original(key, {
        ...(title && { title }),
        subtitle: undefined,
        useNote: originals[key]?.useSubtitle,
        ...overrides,
    });
