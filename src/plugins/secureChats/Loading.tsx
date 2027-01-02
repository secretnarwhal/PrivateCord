/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findComponentByCodeLazy } from "@webpack";

import { cl } from "./utils";

export interface Size {
    width: number;
    height: number;
}

const Spinner = findComponentByCodeLazy<{ type: string; }>("SPINNER_LOADING_LABEL");

/** A picture or a file that is still loading. It has the size of what comes after it, if that is known */
export const Loading = ({ size }: { size?: Size; }) => (
    <div className={cl("loading")} style={size}>
        <Spinner type="spinningCircle" />
    </div>
);
