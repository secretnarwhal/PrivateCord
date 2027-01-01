/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2024 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { OptionType } from "@utils/types";

import { DEFAULT_COVER, MAX_COVER } from "./protocol/carrier";
import { openSettingsModal } from "./SettingsModal";

// Keys aren't here, because settings can be synced to a server
export const settings = definePluginSettings({
    coverText: {
        type: OptionType.STRING,
        description: "What people without the plugin see instead of your message. It can be any text or emoji",
        default: DEFAULT_COVER,
        isValid: (value: string) => Array.from(value.trim()).length <= MAX_COVER || `At most ${MAX_COVER} characters`,
    },
    linkPreviews: {
        type: OptionType.BOOLEAN,
        description: "Show a click-to-load preview button for links in decrypted messages (desktop only). Nothing is fetched until you click — and clicking reveals your IP to that link's server, which is why it isn't automatic.",
        default: true,
    },
    manageSettings: {
        type: OptionType.COMPONENT,
        component: () => <Button onClick={openSettingsModal}>Devices and backups</Button>,
    },
});
