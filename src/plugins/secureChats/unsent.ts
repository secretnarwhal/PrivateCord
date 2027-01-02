/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { copyToClipboard } from "@utils/clipboard";
import { insertTextIntoChatInputBox } from "@utils/discord";
import { CloudUpload } from "@vencord/discord-types";
import { DraftStore, DraftType, FluxDispatcher, SelectedChannelStore, UploadAttachmentStore } from "@webpack/common";

/** The text box may only tell the draft store later */
const DRAFT_DELAY_MS = 1000;
/** Messages that fail right after each other are kept together */
const TOGETHER_MS = 20_000;

/** What was put in the text box and in the clipboard last */
let inBox: string | undefined;
let copied = { text: "", time: 0 };

async function keepText(channelId: string, text: string) {
    const getDraft = () => DraftStore.getDraft(channelId, DraftType.ChannelMessage);
    const current = getDraft();
    // Never over something that was typed since then
    if (!current || current === inBox) {
        const added = current ? `\n${text}` : text;
        if (SelectedChannelStore.getChannelId() === channelId) insertTextIntoChatInputBox(added);
        else FluxDispatcher.dispatch({ type: "DRAFT_SAVE", channelId, draft: current + added, draftType: DraftType.ChannelMessage });
        await new Promise(resolve => setTimeout(resolve, DRAFT_DELAY_MS));
        if (getDraft()?.includes(text)) {
            inBox = getDraft();
            return "Your text is back in the text box.";
        }
    }
    copied = { text: Date.now() - copied.time < TOGETHER_MS ? `${copied.text}\n${text}` : text, time: Date.now() };
    await copyToClipboard(copied.text);
    return "Your text was copied, so you can paste it.";
}

function keepFiles(channelId: string, uploads: CloudUpload[]) {
    if (UploadAttachmentStore.getUploads(channelId, DraftType.ChannelMessage).length) return "Attach the files again.";
    FluxDispatcher.dispatch({ type: "UPLOAD_ATTACHMENT_SET_UPLOADS", channelId, uploads, draftType: DraftType.ChannelMessage });
    return "The files are attached again.";
}

/** Gives the user back what wasn't sent, although Discord emptied the text box already. Resolves with where it is now */
export async function keepUnsent(channelId: string, text: string, uploads: CloudUpload[]) {
    return [text && await keepText(channelId, text), uploads.length > 0 && keepFiles(channelId, uploads)].filter(Boolean).join(" ");
}
