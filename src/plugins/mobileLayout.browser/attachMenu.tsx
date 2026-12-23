/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Channel } from "@vencord/discord-types";
import { DraftType, UploadHandler } from "@webpack/common";

import { cl, icon } from "./common";
import { LabelledButton } from "./ui";

const PICKERS = [
    {
        label: "Camera",
        icon: icon("CameraIcon"),
        attributes: { accept: "image/*", capture: "environment" },
    },
    {
        label: "Photos",
        icon: icon("ImageIcon"),
        attributes: { accept: "image/*,video/*", multiple: true },
    },
    { label: "Files", icon: icon("AttachmentIcon"), attributes: { multiple: true } },
];

function pickFiles(channel: Channel, attributes: Partial<HTMLInputElement>) {
    const input = document.createElement("input");
    Object.assign(input, attributes, { type: "file", hidden: true });
    input.onchange = () =>
        UploadHandler.promptToUpload([...input.files!], channel, DraftType.ChannelMessage);

    document.body.append(input);
    input.click();
    input.remove();
}

export const FilePickers = ({ channel, close }: { channel: Channel; close(): void }) => (
    <div className={cl("labelled-buttons")}>
        {PICKERS.map(({ label, icon, attributes }) => (
            <LabelledButton
                key={label}
                icon={icon}
                label={label}
                onClick={() => {
                    pickFiles(channel, attributes);
                    close();
                }}
            />
        ))}
    </div>
);
