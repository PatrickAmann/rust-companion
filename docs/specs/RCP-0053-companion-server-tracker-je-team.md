---
id: RCP-0053
title: Companion-Server, getrackte Spieler je Team
status: active
started: 2026-12-13
type: feature
priority: 1
depends_on: [RCP-0051, RCP-0052]
created: 2026-12-13
---

# RCP-0053: Companion-Server, getrackte Spieler je Team

## Nutzer

Patrick (2026-12-12/13): Der Companion-Server ist die zentrale Stelle; getrackte Spieler werden zwischen den Teammitgliedern geteilt, die Anzeige „fremder“ Einträge ist in der App ein- und ausschaltbar. Battlemetrics-Token und Steam-Schlüssel sollen am Server liegen, „damit alle Teilnehmer davon profitieren, ohne eigene Token besitzen zu müssen“.

Patrick (2026-12-13): „Der Piscord-Bot soll zukünftig keine Tracks etc. mehr haben, sondern lediglich als Kanal in Richtung Piscord dienen. Wenn über `!rust track ABC` ein Spieler getrackt wird, soll dieser im Companion-Server im entsprechenden Team als getrackt gelten.“

Stand vor dieser Spec: Der Server führt eine einzige Trackerliste (die des Bots, RCP-0051); angemeldete Nutzer dürfen sie nur nutzen, wenn sie mit dem Haupt-Account des Bots im Team sind (RCP-0052).

## Ziel

Jeder angemeldete Nutzer trackt Spieler auf dem Rust-Server, auf dem er spielt. Er sieht seine Einträge und die seiner aktuellen Teammitglieder (Team-Beziehung aus RCP-0052). Der Server beobachtet alle betroffenen Battlemetrics-Server rund um die Uhr. Niemand braucht dafür einen eigenen Battlemetrics-Token oder Steam-Schlüssel.

## Akzeptanzkriterien

### A. Einträge mit Besitzer und Rust-Server

- **Es gibt nur noch eine Trackerliste: die des Companion-Servers.** Jeder Eintrag gehört einem Nutzer (`owner`) und gilt für einen Rust-Server (Relay-ID). Eine eigene Liste des Bots gibt es nicht mehr.
- **Piscord ist ein Kanal, kein Besitzer.** Befehle aus Piscord handeln als der Nutzer des **Haupt-Accounts** (der am Server gekoppelte Rust+-Account, dessen SteamID; er gilt ohne Beitrittscode als zugelassen) auf dem aktiven Rust-Server. Einzelheiten in F.
- **Bestehende Zeilen** in `bm_tracked` (bisher ohne Besitzer und ohne Server) gehen bei der Umstellung auf den Nutzer des Haupt-Accounts und den aktiven Rust-Server über. Gibt es beim Start noch keinen Haupt-Account oder keinen aktiven Server, geschieht das, sobald beides bekannt ist; bis dahin sind sie nicht sichtbar, gehen aber nicht verloren.
- **Sichtbar** sind für einen Nutzer auf einem Rust-Server: seine eigenen Einträge und die Einträge aller Nutzer, mit denen er dort gerade in einer Team-Beziehung steht.
- **Ändern und Entfernen** darf, wer einen Eintrag sieht (keine Rollen). Der Server merkt sich je Eintrag, wer ihn angelegt hat und worüber (App oder Piscord); die Antwort nennt den Besitzer (`owner`: `self` oder Name des Teammitglieds) und die Herkunft.
- **Derselbe Spieler von mehreren Teammitgliedern getrackt:** erscheint einmal; „Entfernen“ entfernt alle sichtbaren Einträge dieses Spielers. Gruppen werden über den Namen (ohne Groß-/Kleinschreibung) zusammengeführt.
- Verlässt ein Nutzer das Team, bleiben seine Einträge seine; die anderen sehen sie nicht mehr, er sieht deren nicht mehr. Tritt er einem anderen Team bei, sieht dieses seine Einträge.
- Grenzen: höchstens 200 Einträge je Nutzer und Rust-Server.

### B. Zuordnung Rust-Server ↔ Battlemetrics-Server

- Die Zuordnung gilt je Rust-Server (Relay-ID) für alle Nutzer (`bm_servers`, wie bisher). Fehlt sie, sucht der Server beim ersten Tracken den Battlemetrics-Server über den gemeldeten Servernamen (wie `!rust bm` ohne Angabe: genau ein Treffer gilt).
- Bei keinem oder mehreren Treffern: `GET /api/v1/servers/<relay>/bm/search?q=` liefert Kandidaten, `PUT /api/v1/servers/<relay>/bm` mit `{ "id": "<BM-Server-ID>" }` legt die Zuordnung fest. Ändern darf sie jeder Nutzer, der für diesen Rust-Server eine gültige Team-Meldung hat; der Server prüft die ID bei Battlemetrics und loggt die Änderung.

### C. Beobachtung rund um die Uhr

- Der Server fragt jeden Battlemetrics-Server, zu dem es Einträge gibt, höchstens einmal je Minute ab (ein Abruf je BM-Server, nicht je Nutzer oder Team) und schreibt den Verlauf wie bisher nach `bm_observed`.
- Grenzen: höchstens 30 beobachtete Battlemetrics-Server (darüber lehnt das Tracken auf einem weiteren Server mit klarer Meldung ab); die Abrufe verteilen sich über die Minute; bei 429 und Ausfall pausiert der Abruf wie bisher.
- Ein Battlemetrics-Server ohne Einträge wird nicht mehr abgefragt; sein Verlauf verfällt nach 90 Tagen.

### D. API (Änderungen gegenüber RCP-0051)

- Alle Tracker-Endpunkte tragen den Rust-Server: `GET /api/v1/tracker?relay=<Relay-ID>`, `GET /api/v1/tracker/<id>/history?relay=…`, `POST /api/v1/tracker` mit `relay` im Rumpf, `DELETE`/`PATCH /api/v1/tracker/<id>?relay=…`. Ohne `relay` gilt nur für Token von der Kommandozeile der aktive Server (siehe F); Nutzer geben `relay` immer an.
- Voraussetzung für `relay`: eine gültige eigene Team-Meldung für diesen Rust-Server (sonst 403 `no_report`). Damit kann niemand Einträge für einen Server anlegen, auf dem er nicht spielt.
- Die Liste nennt je Mitglied zusätzlich `owner` und liefert `lastLogin` und `weekMs` (Online-Zeit der laufenden Woche), damit die App die Spalten „Letzter Login“ und „Diese Woche“ ohne Anfrage je Spieler zeigen kann.
- **Gruppen:** `PATCH /api/v1/tracker/groups/<key>?relay=…` mit `{ "name" }` benennt eine Gruppe in allen sichtbaren Einträgen um, `DELETE /api/v1/tracker/groups/<key>?relay=…` entfernt alle sichtbaren Einträge der Gruppe.
- **Online-Liste:** `GET /api/v1/servers/<relay>/players` liefert die Spieler des letzten Abrufs (BM-Spieler-ID, Name, Sitzungsbeginn), sofern der BM-Server gerade beobachtet wird; sonst löst die Anfrage einen einmaligen Abruf aus (höchstens einer je Minute und Server).

### E. Token am Server: Suche und Auflösung

- **Battlemetrics-Token** des Servers (`RC_BM_TOKEN`) dient allen Nutzern. `POST /api/v1/tracker` nimmt als `ref` weiter BM-ID, BM-Adresse oder Name; bei einem Namen mit mehreren Treffern liefert der Server jetzt Kandidaten (BM-Spieler-ID, Name, online) statt nur eines Textes, die App lässt wählen.
- **Steam-Web-API-Schlüssel** am Server (`RC_STEAM_KEY`, freiwillig; Geheimnis wie `RC_BM_TOKEN`): `POST /api/v1/tracker/resolve` mit `{ "relay", "input": "<SteamID64 | steamcommunity.com/profiles/… | steamcommunity.com/id/…>" }` löst zum Profilnamen auf (`GetPlayerSummaries`, `ResolveVanityURL`), sucht ihn auf dem zugeordneten Battlemetrics-Server und liefert Kandidaten. Nie von selbst getrackt. Ohne Schlüssel am Server: 409 `no_steam_key`.
- **Die eingegebene SteamID geht dabei an den Companion-Server** (bisher verließ sie die App nie; Patrick 2026-12-13 dafür). Der Server nutzt sie nur für diese eine Auflösung, speichert sie nicht und schreibt sie nicht ins Log.
- Grenzen je Nutzer für Suche und Auflösung (teure Anfragen an Battlemetrics und Steam): z. B. 10 je Minute.
- Die eigenen Token in der App bleiben für den Betrieb ohne Companion-Server.

### F. Piscord zeigt nur an

Patrick (2026-12-13): „Keine ‚schreibenden‘ Befehle vom Piscord-Bot (auch nicht ingame) anbieten, sondern lediglich lesend arbeiten lassen. Tracks etc. geschehen über die App.“

- **Es entfallen in Piscord:** `!rust track`, `!rust untrack`, `!rust bm`. Wer sie tippt, bekommt einen Satz, dass das jetzt in der App geschieht. Die Hilfe (`help.ts`) nennt sie nicht mehr.
- **Es bleiben als Anzeige:** `!rust tracked`, `!rust players`, Login/Logout/Namenswechsel im Kanal `events`, die Karte „Spieler online“ und die Zeilen der Raid-Alarme. Sie zeigen, was der Nutzer des **Haupt-Accounts** (der am Server gekoppelte Rust+-Account) auf dem aktiven Rust-Server sieht: seine Einträge und die seiner Teammitglieder. Was jemand aus dem Team in der App trackt, steht damit in Piscord.
- Ohne gekoppelten Account oder ohne aktiven Server antworten die Anzeige-Befehle wie bisher mit dem Grund.
- Das gilt auch ohne `RC_API_LISTEN` (Bot nur an Piscord). Dann lässt sich allerdings nichts mehr tracken, weil die App die API braucht: `!rust tracked` sagt das, statt eine leere Liste zu zeigen.
- Token von der Kommandozeile (RCP-0051) handeln als Nutzer des Haupt-Accounts auf dem aktiven Server; `GET /api/v1/tracker` ohne `relay` gibt es nur für sie.
- Die übrigen ändernden Funktionen des Bots (Geräte schalten und verwalten, Teamchat Piscord → Spiel, Antwort auf `!time` im Spiel) streicht RCP-0056; die Einrichtungsbefehle bleiben, bis die App sie ersetzt.

### G. App

- „Spieler & Tracker“ mit Anmeldung per Steam: Die Liste gilt für den aktiven Rust-Server der App (`relay`), unabhängig davon, ob der Bot im Team ist. Schalter **„Einträge von Teammitgliedern zeigen“** (Standard an, in `rust_state` gemerkt); je Eintrag steht, von wem er stammt.
- Wieder verfügbar im Server-Modus: Gruppen umbenennen und entfernen, die volle Online-Liste mit „Tracken“, die Spalten „Letzter Login“ und „Diese Woche“, Zuordnung des Battlemetrics-Servers samt Suche, Kandidatenauswahl bei Namen und SteamID ohne eigenen Token.
- **„Lokale Liste übernehmen“:** Hat die App eine eigene Trackerliste, bietet sie einmal an, deren Spieler samt Gruppen am Server anzulegen (nur BM-Spieler-IDs und Gruppennamen; der lokale Verlauf bleibt lokal).
- Login/Logout-Meldungen, Alarm-Zeilen und „Zuweisen …“ in Kämpfe nutzen die Liste des aktiven Rust-Servers (der Namensvergleich mit dem Server des Bots aus RCP-0051 entfällt).
- Mit Token von Hand (ohne Steam-Anmeldung) sieht die App, was der Nutzer des Haupt-Accounts auf dem aktiven Server des Companion-Servers sieht (siehe F).

## Grenzen (hart)

- Battlemetrics nur über die offizielle API mit dem Token des Servers; der Server verfolgt über Rust+ niemanden.
- Kein Nutzer erfährt etwas über Einträge, Gruppen oder die Existenz von Nutzern außerhalb seiner Team-Beziehungen. Die Zuordnung Rust-Server ↔ Battlemetrics-Server ist keine Team-Angabe (sie ist öffentlich nachschlagbar) und gilt für alle.
- Geheimnisse (`RC_BM_TOKEN`, `RC_STEAM_KEY`) nie in Antworten oder Log; SteamIDs nie im Log.
- Was Piscord zeigt und annimmt, bleibt für ein Team ohne weitere Nutzer unverändert (bestehende Tests als Maßstab).

## Offen

- **Kern:** Die Trackerlogik des Bots (`packages/core/src/bm.ts`: eine Liste, ein aktiver Server, Antworten als Chat-Texte) wird zur Liste je Nutzer und Rust-Server; die Chat-Befehle rufen sie als Nutzer des Haupt-Accounts auf. Das ist keine rein additive Änderung am Kern mehr (von Patrick mit dieser Entscheidung gewollt); die sichtbaren Antworten in Piscord bleiben gleich, die bestehenden Tests dazu bleiben der Maßstab. Die Desktop-App ohne Companion-Server nutzt `createBm` weiter mit ihrer eigenen lokalen Liste: Die Umsetzung legt fest, wie beide dieselbe Logik teilen.
- **„etc.“:** Patrick will den Bot insgesamt nur als Kanal. Geräte, Alarme, Karte und Team-Meldungen des Bots hängen weiter am Rust+-Account des Servers; was davon in den Companion-Server wandert, klären die Folgespecs.
- Last bei vielen Battlemetrics-Servern (30 Abrufe je Minute liegen weit unter dem Limit von 300).
