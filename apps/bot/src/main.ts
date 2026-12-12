// Einstieg: `node dist/main.js` startet den Dienst, `node dist/main.js token …` verwaltet Geräte-Token (RCP-0051)
// ohne den Dienst und ohne Piscord, gegen den Datenordner `RC_DATA_DIR`.
if (process.argv[2] === 'token') {
  const { tokenCommand } = await import('./tokens.js');
  process.exitCode = tokenCommand(
    process.argv.slice(3),
    process.env,
    (line) => process.stdout.write(`${line}\n`),
    (line) => process.stderr.write(`${line}\n`),
  );
} else {
  await import('./service.js');
}
export {};
