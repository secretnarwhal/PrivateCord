/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule } from "../../shared/discord";

export default plugin({
    start({ cleanup }) {
        const { instead } = valenced.patcher;
        let firstRowLength = Infinity;

        cleanup(
            onModule("modules/reactions/native/useEmojisForReactionRow.tsx", exports => cleanup(
                instead(exports, "useEmojisForReactionRow", ([channel, maxWidth, emojiWidth], original) => {
                    firstRowLength = original(channel, maxWidth, emojiWidth).length;
                    // The first row also has the button for all emojis
                    const emojis = original(channel, maxWidth, emojiWidth / 2).slice(0, firstRowLength * 2 + 1);
                    // Discord fills up missing emojis with null
                    return emojis[firstRowLength] ? emojis : emojis.slice(0, firstRowLength);
                })
            )),
            onModule("modules/action_sheet/native/components/EmojiRow.tsx", exports => cleanup(
                instead(exports, "default", ([props], original) => {
                    const { cloneElement } = valenced.react.React;
                    const container = original(props);
                    const [row, doubleTapHint] = container.props.children;
                    const [emojis, allEmojisButton] = row.props.children;

                    const secondRow = emojis.slice(firstRowLength);
                    if (!secondRow.length) return container;

                    return cloneElement(
                        container,
                        {},
                        cloneElement(row, {}, emojis.slice(0, firstRowLength), allEmojisButton),
                        cloneElement(row, { style: [row.props.style, { marginTop: 8 }] }, secondRow),
                        doubleTapHint
                    );
                })
            ))
        );
    }
});
