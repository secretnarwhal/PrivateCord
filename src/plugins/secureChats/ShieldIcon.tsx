/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classes } from "@utils/misc";
import { IconComponent } from "@utils/types";

import { cl } from "./utils";

export const ShieldIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg
        viewBox="0 0 24 24"
        height={height}
        width={width}
        fill="currentColor"
        className={classes(cl("icon"), className)}
    >
        <path fillRule="evenodd" d="M12 1.5 3.5 4.7v6.6c0 5.2 3.6 9.6 8.5 11.2 4.9-1.6 8.5-6 8.5-11.2V4.7L12 1.5Zm-1.2 14.7 6-6-1.5-1.5-4.5 4.5-2.1-2.1-1.5 1.5 3.6 3.6Z" clipRule="evenodd" />
    </svg>
);
