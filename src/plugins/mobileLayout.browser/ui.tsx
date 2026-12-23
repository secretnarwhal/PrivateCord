/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./screens.css";

import { User } from "@vencord/discord-types";
import { Avatar, PresenceStore, useRef, useStateFromStores } from "@webpack/common";
import { ComponentProps, ReactNode, TouchEvent } from "react";

import {
    ArrowLargeLeftIcon,
    ChevronSmallRightIcon,
    cl,
    getAvatar,
    IconType,
    MagnifyingGlassIcon,
    XLargeIcon,
} from "./common";
import { closeOverlay } from "./overlays";

// The building blocks that all of the app's screens are made of

const CLOSE_DISTANCE = 80;

export const Icon = ({ as: Component, size = 24 }: { as: IconType; size?: number }) => (
    <Component width={size} height={size} size="custom" color="currentColor" />
);

export function Screen({
    title,
    trailing,
    header,
    footer,
    children,
}: {
    title?: ReactNode;
    trailing?: ReactNode;
    header?: ReactNode;
    footer?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div className={cl("screen")}>
            {title && (
                <header className={cl("screen-header")}>
                    <BackButton />
                    <h1>{title}</h1>
                    {trailing}
                </header>
            )}
            {header}
            <div className={cl("screen-body")}>{children}</div>
            {footer && <footer className={cl("screen-footer")}>{footer}</footer>}
        </div>
    );
}

export const BackButton = () => (
    <button className={cl("back")} aria-label="Back" onClick={closeOverlay}>
        <Icon as={ArrowLargeLeftIcon} />
    </button>
);

export function Sheet({ title, children }: { title?: ReactNode; children: ReactNode }) {
    const sheetRef = useRef<HTMLDivElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const startRef = useRef<number | null>(null);

    function onTouchStart(e: TouchEvent) {
        startRef.current = bodyRef.current!.scrollTop > 0 ? null : e.touches[0].clientY;
    }

    function getDistance(e: TouchEvent) {
        return startRef.current === null
            ? 0
            : Math.max(0, e.changedTouches[0].clientY - startRef.current);
    }

    function onTouchMove(e: TouchEvent) {
        if (bodyRef.current!.scrollTop > 0) startRef.current = null;
        sheetRef.current!.style.translate = `0 ${getDistance(e)}px`;
    }

    function onTouchEnd(e: TouchEvent) {
        if (getDistance(e) > CLOSE_DISTANCE) closeOverlay();
        else sheetRef.current!.style.translate = "";
    }

    return (
        <>
            <div className={cl("backdrop")} onClick={closeOverlay} />
            <div
                ref={sheetRef}
                className={cl("sheet")}
                role="dialog"
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
            >
                <div className={cl("handle")} />
                {title && <h2 className={cl("sheet-title")}>{title}</h2>}
                <div ref={bodyRef} className={cl("sheet-body")}>
                    {children}
                </div>
            </div>
        </>
    );
}

export const Group = ({
    title,
    trailing,
    note,
    children,
}: {
    title?: ReactNode;
    trailing?: ReactNode;
    note?: ReactNode;
    children: ReactNode;
}) => (
    <section className={cl("group")}>
        {title && (
            <h3>
                {title}
                {trailing}
            </h3>
        )}
        <div className={cl("card-list")}>{children}</div>
        {note && <p className={cl("note")}>{note}</p>}
    </section>
);

export function Row({
    icon,
    label,
    subLabel,
    trailing,
    hasArrow,
    isSelected,
    isOn,
    isDanger,
    isDisabled,
    onClick,
}: {
    icon?: ReactNode;
    label: ReactNode;
    subLabel?: ReactNode;
    trailing?: ReactNode;
    hasArrow?: boolean;
    // Turns the row into one of multiple choices
    isSelected?: boolean;
    // Turns the row into a switch
    isOn?: boolean;
    isDanger?: boolean;
    isDisabled?: boolean;
    onClick?(): void;
}) {
    return (
        <div
            className={cl("row", { "row-danger": isDanger })}
            role={isSelected !== undefined ? "radio" : isOn !== undefined ? "switch" : "button"}
            aria-checked={isSelected ?? isOn}
            aria-disabled={isDisabled}
            onClick={isDisabled ? undefined : onClick}
        >
            {icon && <div className={cl("row-icon")}>{icon}</div>}
            <div className={cl("row-text")}>
                <div className={cl("row-label")}>{label}</div>
                {subLabel && <div className={cl("row-sublabel")}>{subLabel}</div>}
            </div>
            {trailing}
            {hasArrow && <Icon as={ChevronSmallRightIcon} size={20} />}
            {isSelected !== undefined && <span className={cl("radio")} />}
            {isOn !== undefined && <span className={cl("switch")} />}
        </div>
    );
}

export function Button({
    icon,
    size = "md",
    variant = "secondary",
    children,
    ...props
}: {
    icon?: IconType;
    size?: "sm" | "md" | "lg";
    variant?: "primary" | "secondary" | "danger";
    children: ReactNode;
    disabled?: boolean;
    "aria-label"?: string;
    onClick?(): void;
}) {
    return (
        <button className={cl("button", `button-${size}`, `button-${variant}`)} {...props}>
            {icon && <Icon as={icon} size={size === "sm" ? 16 : 20} />}
            {children}
        </button>
    );
}

export const IconButton = ({
    icon,
    label,
    size = 20,
    ...props
}: {
    icon: IconType;
    label: string;
    size?: number;
    disabled?: boolean;
    onClick?(): void;
}) => (
    <button className={cl("icon-button")} aria-label={label} {...props}>
        <Icon as={icon} size={size} />
    </button>
);

// An icon button with its name below
export const LabelledButton = ({
    icon,
    label,
    onClick,
}: {
    icon: IconType;
    label: string;
    onClick?(): void;
}) => (
    <button className={cl("labelled-button")} onClick={onClick}>
        <span>
            <Icon as={icon} />
        </span>
        {label}
    </button>
);

export function SearchInput({
    value,
    onChange,
    onSubmit,
    placeholder = "Search",
    autoFocus,
}: {
    value: string;
    onChange(value: string): void;
    onSubmit?(): void;
    placeholder?: string;
    autoFocus?: boolean;
}) {
    return (
        <form
            className={cl("search-input")}
            onSubmit={e => {
                e.preventDefault();
                (document.activeElement as HTMLElement).blur();
                onSubmit?.();
            }}
        >
            <Icon as={MagnifyingGlassIcon} size={16} />
            <input
                value={value}
                placeholder={placeholder}
                enterKeyHint="search"
                autoFocus={autoFocus}
                autoCapitalize="none"
                onChange={e => onChange(e.currentTarget.value)}
            />
            {value && (
                <button type="button" aria-label="Clear" onClick={() => onChange("")}>
                    <Icon as={XLargeIcon} size={16} />
                </button>
            )}
        </form>
    );
}

export function TextField({
    label,
    value,
    onChange,
    description,
    error,
    isMultiline,
    ...props
}: {
    label: string;
    value: string;
    onChange(value: string): void;
    description?: ReactNode;
    error?: ReactNode;
    isMultiline?: boolean;
    placeholder?: string;
    maxLength?: number;
    disabled?: boolean;
}) {
    const Input: any = isMultiline ? "textarea" : "input";
    return (
        <label className={cl("text-field")}>
            <span>{label}</span>
            {description && <p>{description}</p>}
            <Input
                value={value}
                rows={isMultiline ? 4 : undefined}
                onChange={e => onChange(e.currentTarget.value)}
                {...props}
            />
            {error && <p className={cl("text-field-error")}>{error}</p>}
        </label>
    );
}

export function Tabs<T extends string,>({
    tabs,
    selected,
    onSelect,
    isSegmented,
}: {
    tabs: { id: NoInfer<T>; label: ReactNode }[];
    selected: T;
    onSelect(id: NoInfer<T>): void;
    isSegmented?: boolean;
}) {
    return (
        <div className={cl(isSegmented ? "segments" : "tabs")} role="tablist">
            {tabs.map(({ id, label }) => (
                <button
                    key={id}
                    role="tab"
                    aria-selected={id === selected}
                    onClick={() => onSelect(id)}
                >
                    {label}
                </button>
            ))}
        </div>
    );
}

export const Empty = ({
    title,
    text,
    children,
}: {
    title: string;
    text?: string;
    children?: ReactNode;
}) => (
    <div className={cl("empty")}>
        <h2>{title}</h2>
        {text && <p>{text}</p>}
        {children}
    </div>
);

export function UserAvatar({
    user,
    size = "SIZE_32",
    hasStatus = true,
}: {
    user: User;
    size?: ComponentProps<typeof Avatar>["size"];
    hasStatus?: boolean;
}) {
    const status = useStateFromStores([PresenceStore], () => PresenceStore.getStatus(user.id));
    return (
        <Avatar
            src={getAvatar(user)}
            size={size}
            status={hasStatus ? status : undefined}
            aria-hidden
        />
    );
}
