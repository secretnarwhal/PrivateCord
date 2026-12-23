/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./settings.css";

import ErrorBoundary from "@components/ErrorBoundary";
import { cl, icon } from "@plugins/mobileLayout.browser/common";
import { openScreen } from "@plugins/mobileLayout.browser/overlays";
import { Icon, Row, Screen } from "@plugins/mobileLayout.browser/ui";
import { useEffect, useMemo, useState } from "@webpack/common";
import { ReactNode } from "react";

import { NodeType, SettingNode } from "./nodes";

const MinusIcon = icon("MinusIcon");
const PlusIcon = icon("PlusSmallIcon");

// Inside of Discord's settings, so that the dialogs opened from there are above
export const openPage = (title: ReactNode, content: ReactNode) =>
    openScreen(
        <Screen title={title}>{content}</Screen>,
        document.querySelector('[class*="layerContainer_"] [role="dialog"]:has([data-settings-sidebar-item], .vc-mobile-settings)'),
    );

export const openNodes = (title: string, categories: SettingNode[]) =>
    openPage(title, <Settings categories={categories} />);

function Leaf({ node }: { node: SettingNode }) {
    const isVisible = node.usePredicate?.() ?? true;
    if (!isVisible) return null;

    const Renderer = RENDERERS[node.type];
    return (
        <div className={cl("setting")} data-nav-anchor-key={node.key}>
            <ErrorBoundary noop>{Renderer && <Renderer node={node} />}</ErrorBoundary>
        </div>
    );
}

function ButtonLeaf({ node }: { node: SettingNode }) {
    const trailing = node.useTrailingDecoration?.()?.text;
    const isDisabled = node.useDisabled?.();
    const page = node.type === NodeType.NESTED_PANEL ? node.layout ?? node.buildLayout!() : null;

    return (
        <Row
            label={node.useTitle?.()}
            subLabel={node.useSubtitle?.()}
            trailing={trailing && <span className={cl("row-trailing")}>{trailing}</span>}
            hasArrow={!node.isDanger && !node.isPlain}
            isDanger={node.isDanger}
            isDisabled={isDisabled}
            onClick={
                page
                    ? () => openNodes(page[0].useTitle!(), page[0].layout ?? page[0].buildLayout!())
                    : node.onClick
            }
        />
    );
}

function ToggleLeaf({ node }: { node: SettingNode }) {
    const isOn = !!node.useValue!();
    return (
        <Row
            label={node.useTitle?.()}
            subLabel={node.useSubtitle?.()}
            isOn={isOn}
            isDisabled={node.useDisabled?.()}
            onClick={() => node.setValue!(!isOn)}
        />
    );
}

function RadioLeaf({ node }: { node: SettingNode }) {
    const value = node.useValue!();
    const isDisabled = node.useDisabled?.();
    return node.useOptions!().map(option => {
        const id = option.value ?? option.id;
        return (
            <Row
                key={id}
                label={option.name ?? option.label}
                subLabel={option.desc}
                isSelected={id === value}
                isDisabled={isDisabled}
                onClick={() => node.setValue!(id)}
            />
        );
    });
}

function SliderLeaf({ node }: { node: SettingNode }) {
    const external = node.useExternalValue?.();
    const [value, setValue] = useState(() => external ?? node.getInitialValue?.() ?? 0);
    const defaultValue = node.useDefaultValue?.();
    useEffect(() => {
        if (external !== undefined) setValue(external);
    }, [external]);

    const { markers } = node;
    const min = node.minValue ?? markers?.[0] ?? 0;
    const max = node.maxValue ?? markers?.at(-1) ?? 100;
    const step = node.step ?? 1;
    // The ones with markers can only have those values
    const position = node.stickToMarkers ? markers!.indexOf(value) : value;
    const range = node.stickToMarkers
        ? { min: 0, max: markers!.length - 1, step: 1 }
        : { min, max, step };

    function change(position: number) {
        const clamped = Math.min(Math.max(position, range.min), range.max);
        const value = node.stickToMarkers ? markers![clamped] : clamped;
        setValue(value);
        node.asValueChanges?.(value);
    }

    const title = node.useTitle?.();
    return (
        <div className={cl("slider")}>
            <div className={cl("slider-title")}>
                <span>
                    {title}
                    {node.isBeta && <small>BETA</small>}
                </span>
                <span>{node.onValueRender?.(value) ?? Math.round(value)}</span>
            </div>
            <div className={cl("slider-track")}>
                <Icon as={MinusIcon} size={20} />
                <input
                    type="range"
                    aria-label={title}
                    {...range}
                    value={position}
                    style={{ "--progress": `${((position - range.min) / (range.max - range.min)) * 100}%` } as any}
                    onChange={e => change(Number(e.currentTarget.value))}
                />
                <Icon as={PlusIcon} size={20} />
            </div>
            {defaultValue !== undefined && value !== defaultValue && (
                <button
                    onClick={() => {
                        setValue(defaultValue);
                        node.asValueChanges?.(defaultValue);
                    }}
                >
                    Reset to default
                </button>
            )}
        </div>
    );
}

function CustomLeaf({ node }: { node: SettingNode }) {
    const Component = node.Component!;
    return <Component />;
}

const RENDERERS: Record<number, (props: { node: SettingNode }) => ReactNode> = {
    [NodeType.BUTTON]: ButtonLeaf,
    [NodeType.NESTED_PANEL]: ButtonLeaf,
    [NodeType.TOGGLE]: ToggleLeaf,
    [NodeType.RADIO]: RadioLeaf,
    [NodeType.SELECT]: RadioLeaf,
    [NodeType.SLIDER]: SliderLeaf,
    [NodeType.CUSTOM]: CustomLeaf,
};

const isChoice = ({ type }: SettingNode) => type === NodeType.RADIO || type === NodeType.SELECT;
const isBlock = ({ type, isRow }: SettingNode) => type === NodeType.CUSTOM && !isRow;

// Rows share a card until there is a text below it
function groupRows(nodes: SettingNode[]) {
    const groups: SettingNode[][] = [];
    let isOpen = false;
    for (const node of nodes) {
        const isAlone = isChoice(node) || isBlock(node);
        if (isOpen && !isAlone) groups.at(-1)!.push(node);
        else groups.push([node]);
        isOpen = !isAlone && !node.useNote;
    }
    return groups;
}

function Note({ node }: { node: SettingNode }) {
    const isVisible = node.usePredicate?.() ?? true;
    const note = node.useNote!();
    return isVisible && note ? <p className={cl("note")}>{note}</p> : null;
}

function ChoiceTitle({ node }: { node: SettingNode }) {
    const isVisible = node.usePredicate?.() ?? true;
    const title = node.useTitle?.();
    return isVisible && title ? <h3>{title}</h3> : null;
}

function Category({ node }: { node: SettingNode }) {
    const isVisible = node.usePredicate?.() ?? true;
    const title = node.useTitle?.();
    const description = node.useSubtitle?.();
    const notice = node.useInlineNotice?.()?.text;
    const groups = useMemo(() => groupRows(node.layout ?? node.buildLayout!()), [node]);
    useEffect(() => {
        const cleanUp = node.initialize?.();
        return () => {
            if (typeof cleanUp === "function") cleanUp();
        };
    }, []);
    if (!isVisible) return null;

    return (
        <section className={cl("group", "settings-group")} data-nav-anchor-key={node.key}>
            {title && <h3>{title}</h3>}
            {description && <p className={cl("notice")}>{description}</p>}
            {notice && <p className={cl("notice")}>{notice}</p>}
            {groups.map(([first, ...rest]) => (
                <div key={first.key} className={cl("settings-card")}>
                    {isChoice(first) && <ChoiceTitle node={first} />}
                    <div className={cl({ "card-list": !isBlock(first) })}>
                        {[first, ...rest].map(node => (
                            <Leaf key={node.key} node={node} />
                        ))}
                    </div>
                    {[first, ...rest].map(node => node.useNote && <Note key={node.key} node={node} />)}
                </div>
            ))}
            {node.useNote && <Note node={node} />}
        </section>
    );
}

export const Settings = ({ categories }: { categories: SettingNode[] }) => (
    <div className={cl("settings")}>
        {categories.map(node => (
            <ErrorBoundary key={node.key} noop>
                <Category node={node} />
            </ErrorBoundary>
        ))}
    </div>
);
