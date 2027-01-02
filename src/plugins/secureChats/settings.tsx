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

import { PhrasesEntry } from "./Phrases";
import { defaultPhrases } from "./protocol/phrases";
import { openSettingsModal } from "./SettingsModal";

// Keys aren't here, because settings can be synced to a server
export const settings = definePluginSettings({
    linkPreviews: {
        type: OptionType.BOOLEAN,
        description: "Show previews of links in encrypted messages (desktop only). Well-known sites like YouTube and Tenor load by themselves, others when you click",
        default: true,
    },
    previewEverySite: {
        type: OptionType.BOOLEAN,
        description: "Load previews of links to every site by themselves. Whoever owns the site can then see your IP address, also if they sent you the link for that",
        default: false,
    },
    phrases: {
        type: OptionType.CUSTOM,
        default: defaultPhrases
    },
    editPhrases: {
        type: OptionType.COMPONENT,
        component: PhrasesEntry
    },
    manageSettings: {
        type: OptionType.COMPONENT,
        component: () => <Button onClick={openSettingsModal}>Devices and backups</Button>,
    },
});
