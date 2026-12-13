// Einstieg: `node dist/main.js` startet den Dienst, `node dist/main.js token …` verwaltet Geräte-Token (RCP-0051),
// `node dist/main.js user …` die per Steam angemeldeten Nutzer (RCP-0052), beides ohne den Dienst und ohne Piscord,
// gegen den Datenordner `RC_DATA_DIR`.
if (process.argv[2] === 'token') {
  const { tokenCommand } = await import('./tokens.js');
  process.exitCode = tokenCommand(
    process.argv.slice(3),
    process.env,
    (line) => process.stdout.write(`${line}\n`),
    (line) => process.stderr.write(`${line}\n`),
  );
} else if (process.argv[2] === 'user') {
  // RCP-0052: per Steam angemeldete Nutzer auflisten, sperren, entsperren
  const { userCommand } = await import('./users.js');
  process.exitCode = userCommand(
    process.argv.slice(3),
    process.env,
    (line) => process.stdout.write(`${line}\n`),
    (line) => process.stderr.write(`${line}\n`),
  );
} else if (process.argv[2] === 'bm') {
  // Nacharbeit RCP-0053: Battlemetrics-Zuordnung je Rust-Server auflisten und setzen
  const { bmCommand } = await import('./bmcli.js');
  process.exitCode = await bmCommand(
    process.argv.slice(3),
    process.env,
    (line) => process.stdout.write(`${line}\n`),
    (line) => process.stderr.write(`${line}\n`),
  );
} else {
  await import('./service.js');
}
export {};
