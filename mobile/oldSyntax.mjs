/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ts from "typescript";

// TypeScript makes ** to Math.pow, which doesn't work with BigInt
const POWER = `function __power(base, exponent) {
    if (typeof base !== "bigint") return Math.pow(base, exponent);
    var result = BigInt(1);
    for (var i = BigInt(0); i < exponent; i++) result *= base;
    return result;
}`;

function replacePowers(context) {
    const { factory } = context;
    const visit = node => {
        const visited = ts.visitEachChild(node, visit, context);
        if (!ts.isBinaryExpression(visited)) return visited;
        const { left, operatorToken, right } = visited;
        if (operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskEqualsToken) throw new Error("**= isn't supported");
        return operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskToken
            ? factory.createCallExpression(factory.createIdentifier("__power"), undefined, [left, right])
            : visited;
    };
    return file => ts.visitNode(file, visit);
}

/** Without classes, and with loops whose variables work in callbacks. Older versions of Hermes have neither */
export function toOldSyntax(code) {
    const { outputText } = ts.transpileModule(code, {
        fileName: "index.js",
        compilerOptions: { allowJs: true, target: ts.ScriptTarget.ES5, module: ts.ModuleKind.None, downlevelIteration: true, ignoreDeprecations: "6.0" },
        transformers: { before: [replacePowers] }
    });
    return `${POWER}\n${outputText}`;
}
