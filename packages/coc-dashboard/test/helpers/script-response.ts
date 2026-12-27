/** What a run-script chat says, as coc-server writes it (`rust/server/src/turn_start/script.rs`). */
export function formatScriptResponse(
    script: string,
    cwd: string | undefined,
    success: boolean,
    stdout: string,
    stderr: string,
    exitCode: number | null,
    timedOut: boolean,
    durationMs: number,
): string {
    const parts: string[] = [];
    const status = timedOut ? '⏱️ Timed out' : success ? '✅ Success' : `❌ Failed (exit code ${exitCode})`;
    parts.push(`**Script:** \`${script}\``);
    if (cwd) parts.push(`**Working directory:** \`${cwd}\``);
    parts.push(`**Status:** ${status}`);
    parts.push(`**Duration:** ${durationMs}ms`);
    if (stdout.trim()) parts.push(`\n**stdout:**\n\`\`\`\n${stdout.trim()}\n\`\`\``);
    if (stderr.trim()) parts.push(`\n**stderr:**\n\`\`\`\n${stderr.trim()}\n\`\`\``);
    return parts.join('\n');
}
