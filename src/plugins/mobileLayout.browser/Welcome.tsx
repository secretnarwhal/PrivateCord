/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { enableStyle } from "@api/Styles";
import { ReactDOM, useEffect, useState } from "@webpack/common";

import { cl, ClydeIcon } from "./common";
import style from "./style.css?managed";

// The screen in front of the login form
export function Welcome({ onRegister }: { onRegister(): void }) {
    const [isOpen, setOpen] = useState(location.pathname === "/login");

    // Plugins only start once logged in
    useEffect(() => void enableStyle(style), []);

    if (!isOpen) return null;

    return ReactDOM.createPortal(
        <div className={cl("welcome")}>
            <ClydeIcon width={92} height={92} size="custom" color="currentColor" />
            <h1>Welcome to Discord</h1>
            <p>Hang out, play games, or just talk. Tap below to get started!</p>
            <button type="button" onClick={onRegister}>
                Register
            </button>
            <button type="button" onClick={() => setOpen(false)}>
                Log In
            </button>
        </div>,
        document.body,
    );
}
