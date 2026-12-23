/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classNameFactory } from "@utils/css";
import { findExportedComponentLazy } from "@webpack";
import { ComponentType } from "react";

export const cl = classNameFactory("vc-mobile-");

const icon = (name: string) => findExportedComponentLazy(name) as ComponentType<{ width?: number; height?: number; size?: string; color?: string; }>;

export const BellIcon = icon("BellIcon");
export const ChatIcon = icon("ChatIcon");
export const ChevronSmallDownIcon = icon("ChevronSmallDownIcon");
export const ClydeIcon = icon("ClydeIcon");
export const MagnifyingGlassIcon = icon("MagnifyingGlassIcon");
export const MaximizeIcon = icon("MaximizeIcon");
export const NitroWheelIcon = icon("NitroWheelIcon");
export const PhoneCallIcon = icon("PhoneCallIcon");
export const PlusLargeIcon = icon("PlusLargeIcon");
export const QuestsIcon = icon("QuestsIcon");
export const SettingsIcon = icon("SettingsIcon");
export const ShopIcon = icon("ShopIcon");
export const VideoIcon = icon("VideoIcon");
export const XLargeIcon = icon("XLargeIcon");
