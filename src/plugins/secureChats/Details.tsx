/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { copyWithToast } from "@utils/discord";
import { Margins } from "@utils/margins";
import { Message, RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, MessageStore, Modal, openModal, UserStore } from "@webpack/common";

import { isEncryptedAttachmentName } from "./encryptedAttachment";
import { describeDetails, Opened } from "./protocol/details";
import { DETAILS } from "./protocol/texts";
import { getEngine, isSecureChat, readMessage, useEngine } from "./secureChats";
import { ShieldIcon } from "./ShieldIcon";
import { getDisplayName } from "./store";
import { cl } from "./utils";

/** Encrypted with a password by EncryptDMs */
export const PASSWORD_MESSAGE = /^[\w+/=-]{38,}$/;

/** What is known about files that were decrypted, by their id */
export const openedFiles = new Map<string, Opened>();

/** Calls, pins and the like aren't written by anybody */
const MESSAGE_TYPES = [0, 19];
export const hasDetails = ({ channel_id, type, state }: Message) => isSecureChat(channel_id) && MESSAGE_TYPES.includes(type) && state !== "SENDING";

function getDetails(message: Message) {
    const { channel_id, author, content, attachments } = message;
    const engine = getEngine()!;
    const result = readMessage(message);
    const dm = engine.getRecord(channel_id)?.dm;
    const channel = ChannelStore.getChannel(channel_id);
    return describeDetails({
        content,
        result,
        hasPassword: !result && PASSWORD_MESSAGE.test(content),
        files: attachments.map(({ id, filename, size }) => ({ name: filename, size, state: openedFiles.has(id) ? "opened" : isEncryptedAttachmentName(filename) ? "sealed" : "plain" })),
        openedFiles: attachments.flatMap(({ id }) => openedFiles.get(id) ?? []),
        sender: {
            name: getDisplayName(author.id),
            isSelf: author.id === UserStore.getCurrentUser().id,
            isVerified: channel?.isDM()
                ? dm?.isVerified ?? false
                : engine.getGroupView(channel_id).members.some(({ id, state }) => id === author.id && state === "verified")
        },
        isCurrentKey: !channel?.isDM() || result?.kind === "text" && result.keyId === dm?.session?.keyId,
        partner: channel?.isDM() ? getDisplayName(channel.recipients[0]) : undefined,
        getName: getDisplayName
    });
}

function DetailsModal({ rootProps, message: opened }: { rootProps: RenderModalProps; message: Message; }) {
    const engine = useEngine();
    const message = MessageStore.getMessage(opened.channel_id, opened.id) ?? opened;
    if (!engine) return null;
    const { title, text, tone, notes, rows, phrase, raw, files } = getDetails(message);
    return (
        <Modal {...rootProps} title={DETAILS}>
            <div className={cl("summary")}>
                <ShieldIcon width={24} height={24} className={cl(`tone-${tone}`)} />
                <div>
                    <Heading>{title}</Heading>
                    <Paragraph>{text}</Paragraph>
                </div>
            </div>
            {notes.map(note => <Paragraph key={note} className={cl("details-note")}>{note}</Paragraph>)}
            {rows.length > 0 && (
                <dl className={cl("details-rows")}>
                    {rows.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
                </dl>
            )}
            {(raw || files.length > 0) && <Heading className={Margins.top16}>What Discord sees</Heading>}
            {phrase && <Paragraph className={Margins.top8}>“{phrase}”, with this hidden in it:</Paragraph>}
            {raw && (
                <>
                    <code className={cl("details-raw")} tabIndex={0}>{raw}</code>
                    <Button size="small" variant="secondary" onClick={() => copyWithToast(raw)}>Copy</Button>
                </>
            )}
            {files.length > 0 && (
                <dl className={cl("details-rows")}>
                    {files.map(({ name, size }, i) => <div key={i}><dt>{size}</dt><dd>{name}</dd></div>)}
                </dl>
            )}
        </Modal>
    );
}

export const openDetails = (message: Message) => openModal(props => <DetailsModal rootProps={props} message={message} />);
