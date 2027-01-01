/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal } from "@webpack/common";

import { DevicesSection } from "./Devices";

const SettingsModal = ({ rootProps }: { rootProps: RenderModalProps; }) => (
    <Modal {...rootProps} title="Devices and backups">
        <DevicesSection />
    </Modal>
);

export const openSettingsModal = () => void openModal(props => <SettingsModal rootProps={props} />);
