/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { classes } from "@utils/misc";

import type { Setup } from "./protocol/setup";
import { SETUP } from "./protocol/texts";
import { cl } from "./utils";

export const SetupProgress = ({ title, text, part, state, retry }: Setup) => (
    <div className={cl("setup")}>
        <Heading tag="h3">{title}</Heading>
        <div
            className={cl("setup-track")}
            role="progressbar"
            aria-label={title}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(part * 100)}
        >
            <div className={classes(cl("setup-bar"), cl(`setup-${state}`))} style={{ transform: `scaleX(${part})` }} />
        </div>
        <Paragraph role="status">{text}</Paragraph>
        {retry && <Button size="small" onClick={retry}>{SETUP.retry}</Button>}
    </div>
);
