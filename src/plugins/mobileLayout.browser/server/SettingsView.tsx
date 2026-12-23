/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./server.css";

import ErrorBoundary from "@components/ErrorBoundary";
import {
    ArrowLargeLeftIcon,
    cl,
    IconType,
    text,
    XLargeIcon,
} from "@plugins/mobileLayout.browser/common";
import { closeOverlay, openScreen } from "@plugins/mobileLayout.browser/overlays";
import { category, radio } from "@plugins/mobileLayout.browser/settings/nodes";
import { Settings } from "@plugins/mobileLayout.browser/settings/SettingsPage";
import { Group, Icon, Row, Screen } from "@plugins/mobileLayout.browser/ui";
import { Alerts } from "@webpack/common";
import { ComponentType, ReactNode } from "react";

import { ChannelOverview } from "./ChannelSettings";
import { ServerLanding } from "./ServerSettings";

// Discord's view with a list of sections, which is what the settings of servers and channels are

export interface Section {
    section: string;
    label?: ReactNode;
    ariaLabel?: string;
    leadingIcon?: IconType;
    element?: ComponentType<any>;
    variant?: string;
    onClick?(): void;
    predicate?(): boolean;
}

export interface View {
    props: {
        title: string;
        section: string;
        sections: Section[];
        onSetSection(section: string): void;
        onClose(): void;
    };
    setState(state: object): void;
    // Whether there are no unsaved changes. If there are, it points at them
    validNavigation(): boolean;
}

let currentView: View | undefined;

export const getSection = (view: View, id: string) =>
    view.props.sections.find(({ section, predicate }) => section === id && (!predicate || predicate()));

export function openSection(view: View, { section, element, onClick }: Section) {
    if (!element) return onClick?.();
    view.props.onSetSection(section);
    view.setState({ sidebarOpen: false });
}

export const getViewElement = () =>
    [...document.querySelectorAll('[class*="standardSidebarView_"]')].at(-1);

// Inside of the view, so that the dialogs opened from there are above
export const openInView = (content: ReactNode) => openScreen(content, getViewElement());

export const openSubpage = (title: ReactNode, content: ReactNode, trailing?: ReactNode) =>
    openInView(
        <Screen title={title} trailing={trailing}>
            {content}
        </Screen>,
    );

export const openChoice = (
    title: string,
    options: { value: any; name: string }[],
    useValue: () => any,
    setValue: (value: any) => void,
) =>
    openSubpage(
        title,
        <Settings
            categories={[
                category("vc_mobile_choice", undefined, [
                    radio("choice", "", options, useValue, value => {
                        setValue(value);
                        closeOverlay();
                    }),
                ]),
            ]}
        />,
    );

export const ViewHeader = ({
    title,
    trailing,
    isRoot,
    onBack,
}: {
    title: ReactNode;
    trailing?: ReactNode;
    isRoot?: boolean;
    onBack(): void;
}) => (
    <header className={cl("screen-header", "view-header")}>
        <button className={cl("back")} aria-label={isRoot ? "Close" : "Back"} onClick={onBack}>
            <Icon as={isRoot ? XLargeIcon : ArrowLargeLeftIcon} />
        </button>
        <h1>{title}</h1>
        {trailing}
    </header>
);

export function confirmClose(view: View, hasChanges: boolean) {
    if (!hasChanges) return view.props.onClose();
    Alerts.show({
        title: text("pvRCSu"),
        body: text("DRi46S"),
        confirmText: text("6GQDFu"),
        cancelText: text("ETE/oC"),
        onConfirm: view.props.onClose,
    });
}

// Any other view, in its own order
function SectionList({ view }: { view: View }) {
    const groups: { title?: ReactNode; sections: Section[] }[] = [{ sections: [] }];
    for (const section of view.props.sections) {
        if (section.predicate && !section.predicate()) continue;
        if (section.section === "HEADER") groups.push({ title: section.label, sections: [] });
        else if (section.section === "DIVIDER") groups.push({ sections: [] });
        else if (section.label) groups.at(-1)!.sections.push(section);
    }

    return (
        <>
            <ViewHeader isRoot title={view.props.title} onBack={view.props.onClose} />
            <div className={cl("view-body")}>
                {groups
                    .filter(({ sections }) => sections.length)
                    .map(({ title, sections }, i) => (
                        <Group key={i} title={title}>
                            {sections.map(section => (
                                <Row
                                    key={section.section}
                                    icon={section.leadingIcon && <Icon as={section.leadingIcon} />}
                                    label={section.label}
                                    isDanger={section.variant === "destructive"}
                                    hasArrow={!!section.element}
                                    onClick={() => openSection(view, section)}
                                />
                            ))}
                        </Group>
                    ))}
            </div>
        </>
    );
}

function getList(view: View) {
    if (getSection(view, "ENGAGEMENT")) return ServerLanding;
    if (getSection(view, "OVERVIEW")) return ChannelOverview;
    return SectionList;
}

export function renderSectionList(view: View) {
    currentView = view;
    const List = getList(view);
    return (
        <ErrorBoundary>
            <div className={cl("view")}>
                <List view={view} />
            </div>
        </ErrorBoundary>
    );
}

export function renderSectionHeader(section: string) {
    const view = currentView;
    if (view?.props.section !== section) return null;
    const { label, ariaLabel } = getSection(view, section) ?? {};
    return (
        <ErrorBoundary noop>
            <ViewHeader
                title={label ?? ariaLabel}
                onBack={() => view.validNavigation() && view.setState({ sidebarOpen: true })}
            />
        </ErrorBoundary>
    );
}
