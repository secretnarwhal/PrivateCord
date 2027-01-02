/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** What was there when the user pressed send */
export interface Press {
    channelId: string;
    /** The chat in Discord's main window. Chats in bubbles are others */
    openChannelId: string | undefined;
    box: any;
}

const NORMAL_DRAFT = 0;
/** Discord may still be emptying the text box, and some changes only show later */
const SETTLE_MS = 200;

/** Messages that fail right after each other are kept together */
const TOGETHER_MS = 20_000;

let lastPress: Press | undefined;
/** What was put in the text box and in the clipboard last */
let inBox = "";
let copied = { text: "", time: 0 };

// Nothing here is documented by Discord, so all of it can be missing. Then the next way is used
export const attempt = <T>(action: () => T): T | undefined => {
    try {
        return action();
    } catch (error) {
        console.error("PrivateCord", error);
    }
};

const settle = () => new Promise<void>(resolve => { setTimeout(resolve, SETTLE_MS); });
const getStores = () => valenced.discord.flux.Stores;
const getOpenChannelId = (): string | undefined => attempt(() => getStores().SelectedChannelStore.getChannelId()) ?? undefined;
const dispatch = (event: object) => attempt(() => valenced.discord.common.flux.Dispatcher.dispatch(event));

export const notePress = (options: any): Press => lastPress = {
    channelId: options.params.channel.id,
    openChannelId: getOpenChannelId(),
    box: options.params.chatInputRef?.current ?? options.chatInputRef?.current
};

/** Whether the text box still belongs to the same chat */
export const isStillThere = ({ openChannelId }: Press) => openChannelId === getOpenChannelId();

/** Returns nothing if Discord's text box can't be read */
export function getBoxText({ box }: Press): string | undefined {
    const text = attempt(() => box?.getText?.());
    return typeof text === "string" ? text : undefined;
}

const copy = (text: string) => attempt(() => {
    const all = Date.now() - copied.time < TOGETHER_MS ? `${copied.text}\n${text}` : text;
    valenced.externals.ReactNativeClipboard.Clipboard.setString(all);
    copied = { text: all, time: Date.now() };
    return "Your text was copied, so you can paste it";
}) ?? "Your text couldn't be kept";

/** Every way only counts if Discord shows that it worked. The clipboard is the last one, because other apps can read it */
function keepText(channelId: string, text: string): string | Promise<string> {
    const press = lastPress?.channelId === channelId && isStillThere(lastPress) ? lastPress : undefined;
    if (press) {
        // Never over something that was typed since then
        const current = getBoxText(press);
        if (current === undefined || current && current !== inBox) return copy(text);
        inBox = current ? `${current}\n${text}` : text;
        attempt(() => press.box.setText(inBox));
        return settle().then(() => getBoxText(press)?.includes(text) ? "Your text is back in the text box" : copy(text));
    }

    // The text box of an open chat may not show a new draft, and replace it with what is typed next
    const openChannelId = getOpenChannelId();
    const getDraft = () => attempt(() => getStores().DraftStore.getDraft(channelId, NORMAL_DRAFT));
    if (!openChannelId || openChannelId === channelId || getDraft() !== "") return copy(text);
    dispatch({ type: "DRAFT_SAVE", channelId, draft: text, draftType: NORMAL_DRAFT });
    return settle().then(() => getDraft() === text ? "Your text is still there when you open that chat" : copy(text));
}

function keepFiles(channelId: string, uploads: any[]): string | Promise<string> {
    const getCount = () => attempt(() => getStores().UploadAttachmentStore.getUploads(channelId, NORMAL_DRAFT).length);
    if (uploads.some(({ waveform }) => waveform)) return "Record the voice message again";
    if (getCount() !== 0) return "Attach the files again";
    dispatch({ type: "UPLOAD_ATTACHMENT_SET_UPLOADS", channelId, uploads, draftType: NORMAL_DRAFT });
    return settle().then(() => getCount() === uploads.length ? "The files are attached again" : "Attach the files again");
}

/** Gives the user back what wasn't sent, although Discord emptied the text box already. Resolves with where it is now */
export const keepUnsent = (channelId: string, text: string, uploads: object[]): Promise<string> => settle().then(() => Promise.all([
    text && keepText(channelId, text),
    uploads.length > 0 && keepFiles(channelId, uploads)
])).then(notices => notices.filter(Boolean).join(". "));
