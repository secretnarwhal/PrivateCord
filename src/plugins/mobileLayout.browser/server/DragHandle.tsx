/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl, icon } from "@plugins/mobileLayout.browser/common";
import { Icon } from "@plugins/mobileLayout.browser/ui";

const DragIcon = icon("DragIcon");

// Moves the element with this id in its data-id to where another one is
export const DragHandle = ({
    id,
    order,
    setOrder,
}: {
    id: string;
    order: string[];
    setOrder(order: string[]): void;
}) => (
    <span
        className={cl("drag-handle")}
        onTouchMove={e => {
            const { clientX, clientY } = e.touches[0];
            const target = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-id]")?.dataset.id;
            if (!target || target === id || !order.includes(target)) return;
            setOrder(order.filter(other => other !== id).toSpliced(order.indexOf(target), 0, id));
        }}
    >
        <Icon as={DragIcon} size={20} />
    </span>
);
