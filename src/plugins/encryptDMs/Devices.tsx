/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { ErrorCard } from "@components/ErrorCard";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { copyWithToast } from "@utils/discord";
import { Margins } from "@utils/margins";
import { chooseFile, saveFile } from "@utils/web";
import { RenderModalProps } from "@vencord/discord-types";
import { ConfirmModal, Modal, openModal, showToast, useEffect, useMemo, useRef, useState } from "@webpack/common";
import createQrCode from "qrcode-generator";

import { channelKeys, getChannelLabel, userKeys } from "./keys";
import { createQrCodes, finishBackup, openBackup, PasswordKind, readBackupHeader, startBackup, Transfer, writeTransfer } from "./protocol/devices";
import { getEngine, random, useEngine } from "./secureChats";
import { settings } from "./settings";
import { cl } from "./utils";

const MAX_VISIBLE_MS = 2 * 60 * 1000;
const CODE_MS = 700;
const MIN_PASSWORD_LENGTH = 12;
const QUIET_ZONE = 4;

const getPasswords = (): Transfer["passwords"] => [
    ...settings.store.aesSecret ? [{ kind: PasswordKind.Shared, id: "0", password: settings.store.aesSecret }] : [],
    ...Object.entries(userKeys.getAll()).map(([id, password]) => ({ kind: PasswordKind.User, id, password })),
    ...Object.entries(channelKeys.getAll()).map(([id, password]) => ({ kind: PasswordKind.Chat, id, password }))
];

/** Passwords that are here already stay as they are */
async function addPasswords(passwords: Transfer["passwords"]) {
    for (const { kind, id, password } of passwords) {
        if (kind === PasswordKind.Shared) settings.store.aesSecret ||= password;
        else {
            const store = kind === PasswordKind.User ? userKeys : channelKeys;
            if (!store.get(id)) await store.set(id, password);
        }
    }
}

// Linking

function QrCode({ text }: { text: string; }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const qr = createQrCode(0, "L");
        qr.addData(text, "Byte");
        qr.make();
        const count = qr.getModuleCount();
        const canvas = canvasRef.current!;
        canvas.width = canvas.height = count + 2 * QUIET_ZONE;
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = "#000";
        for (let y = 0; y < count; y++) {
            for (let x = 0; x < count; x++) if (qr.isDark(y, x)) context.fillRect(x + QUIET_ZONE, y + QUIET_ZONE, 1, 1);
        }
    }, [text]);
    return <canvas ref={canvasRef} className={cl("qr")} />;
}

function LinkModal({ rootProps }: { rootProps: RenderModalProps; }) {
    const [index, setIndex] = useState(0);
    // They have private keys in them, so they are only kept while this is open
    const codes = useMemo(() => createQrCodes(writeTransfer(getEngine()!.getTransfer(getPasswords(), true))), []);

    useEffect(() => {
        const interval = setInterval(() => setIndex(i => (i + 1) % codes.length), CODE_MS);
        const timeout = setTimeout(rootProps.onClose, MAX_VISIBLE_MS);
        return () => {
            clearInterval(interval);
            clearTimeout(timeout);
        };
    }, []);

    return (
        <Modal {...rootProps} title="Scan this with your phone" subtitle="In the settings of EncryptDMs on your phone, tap “Link with computer”">
            <QrCode text={codes[index]} />
            <Paragraph className={cl("qr-text")}>
                {codes.length > 1 && `Code ${index + 1} of ${codes.length}. They change by themselves, so keep the camera on them. `}
                This closes after 2 minutes.
            </Paragraph>
        </Modal>
    );
}

const openLinkWarning = () => openModal(props => (
    <ConfirmModal
        {...props}
        title="Nobody else may see these codes"
        confirmText="Show codes"
        onConfirm={async () => {
            await getEngine()!.prepareLink();
            openModal(modalProps => <LinkModal rootProps={modalProps} />);
        }}
    >
        <Paragraph>They contain your private keys. Whoever sees or films them can read your secure chats. Don't share your screen, and don't take a photo or screenshot.</Paragraph>
    </ConfirmModal>
));

const openUnlinkWarning = () => openModal(props => (
    <ConfirmModal
        {...props}
        title="Unlink all other devices?"
        confirmText="Unlink"
        onConfirm={() => getEngine()!.unlinkDevices()}
    >
        <Paragraph>All your keys are replaced, so other devices can't read new messages. In each chat that happens once the other person is online. Devices that you want to keep have to be linked again.</Paragraph>
    </ConfirmModal>
));

// Backups

async function deriveBackupKey(password: string, salt: Uint8Array, iterations: number) {
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" }, material, 256));
}

const PASSWORD_LETTERS = "abcdefghijkmnpqrstuvwxyz23456789";
/** 120 random bits. There are 32 letters, so each is as likely as the others */
const createPassword = () => Array.from({ length: 6 }, () => Array.from(random(4), byte => PASSWORD_LETTERS[byte % PASSWORD_LETTERS.length]).join("")).join("-");

interface PasswordModalProps {
    rootProps: RenderModalProps;
    title: string;
    text: string;
    confirmText: string;
    isNew?: boolean;
    onConfirm(password: string): Promise<void>;
}

function PasswordModal({ rootProps, title, text, confirmText, isNew, onConfirm }: PasswordModalProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const suggest = () => {
        inputRef.current!.value = createPassword();
        copyWithToast(inputRef.current!.value, "Password copied. Keep it somewhere safe");
    };
    return (
        <ConfirmModal
            {...rootProps}
            title={title}
            confirmText={confirmText}
            variant="primary"
            onConfirm={async setError => {
                const password = inputRef.current?.value ?? "";
                if (isNew && password.length < MIN_PASSWORD_LENGTH) {
                    setError(`Use at least ${MIN_PASSWORD_LENGTH} characters`);
                    throw new Error("The password is too short");
                }
                try {
                    await onConfirm(password);
                } catch (error) {
                    setError(isNew ? "The backup couldn't be made" : "Wrong password, or this file isn't a backup of this account");
                    throw error;
                }
            }}
        >
            <Paragraph className={Margins.bottom8}>{text}</Paragraph>
            <div className={cl("secret-row")}>
                <input ref={inputRef} type={isNew ? "text" : "password"} className={cl("secret-input")} placeholder="Password" autoComplete="off" spellCheck={false} autoFocus />
                {isNew && <button type="button" className={cl("secret-toggle")} onClick={suggest}>Make one</button>}
            </div>
        </ConfirmModal>
    );
}

const openBackupModal = () => openModal(props => (
    <PasswordModal
        rootProps={props}
        title="Save a backup"
        text="The file has all your keys and can read all your secure chats, so it needs a strong password. Without the password nobody can open it, also not you."
        confirmText="Save"
        isNew
        onConfirm={async password => {
            const head = startBackup(random);
            const { salt, iterations } = readBackupHeader(head);
            const key = await deriveBackupKey(password, salt, iterations);
            const backup = finishBackup(head, key, getEngine()!.getTransfer(getPasswords()), random);
            saveFile(new File([backup as BlobPart], `encryptdms-${new Date().toISOString().slice(0, 10)}.vcbak`));
        }}
    />
));

async function restoreBackup() {
    const file = await chooseFile(".vcbak");
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    openModal(props => (
        <PasswordModal
            rootProps={props}
            title="Restore a backup"
            text="Old messages can be read right away. Before you can write in a secure chat, a new key is made with the other person, and they may see a warning."
            confirmText="Restore"
            onConfirm={async password => {
                const { salt, iterations } = readBackupHeader(bytes);
                const transfer = openBackup(bytes, await deriveBackupKey(password, salt, iterations));
                const engine = getEngine()!;
                if (transfer.userId !== engine.userId) throw new Error("This backup is from another account");
                await engine.importTransfer(transfer);
                await addPasswords(transfer.passwords);
                showToast({ text: "Your keys are back" });
            }}
        />
    ));
}

export function DevicesSection() {
    const engine = useEngine();
    if (!engine) return null;
    const unsafe = Object.entries(engine.getRecords()).filter(([, record]) => record.unsafe).map(([channelId]) => getChannelLabel(channelId));
    return (
        <section className={Margins.bottom16}>
            <Heading className={Margins.bottom8}>Your devices</Heading>
            <Paragraph className={Margins.bottom8}>Link your phone to use the same secure chats on both, and save a backup in case you lose them.</Paragraph>
            {unsafe.length > 0 && (
                <ErrorCard className={cl("warning")}>
                    <Paragraph>Unlinked devices can still read these chats until their keys are replaced: {unsafe.join(", ")}</Paragraph>
                </ErrorCard>
            )}
            <Flex flexWrap="wrap">
                <Button size="small" onClick={openLinkWarning}>Link phone</Button>
                <Button size="small" variant="secondary" onClick={openBackupModal}>Save backup</Button>
                <Button size="small" variant="secondary" onClick={restoreBackup}>Restore backup</Button>
                {engine.hasLinkKey() && <Button size="small" variant="dangerSecondary" onClick={openUnlinkWarning}>Unlink devices</Button>}
            </Flex>
        </section>
    );
}
