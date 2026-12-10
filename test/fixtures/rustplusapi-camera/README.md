# Kamera-Aufzeichnungen aus RustPlusApi

Prüfvektoren für `apps/desktop/src/main/camera-rays.ts` (RCP-0040), unverändert übernommen aus
`tests/RustPlusApi.Camera.UnitTests/Fixtures/` von [RustPlusApi](https://github.com/HandyS11/RustPlusApi),
Commit `0501b2a169d8e688b30c8fda545b0bbbee7d7e5d`, Copyright (c) 2024 Clergue Valentin, MIT-Lizenz (`LICENSE` in
diesem Ordner).

Laut Quelle am 2026-12-04 an einem echten Server (Build 27133316) aufgezeichnet, je Gerät die ersten 40 Broadcasts
(zwei ganze Abtastkreise bei 3000 Strahlen je Broadcast, 320 × 180):

| Datei | Gerät |
| --- | --- |
| `cam01-frames.json` | feste Kamera |
| `ptz01-frames.json` | schwenkbare Kamera (PTZ) |
| `turret01-frames.json` | Geschütz |
| `drone01-frames.json` | Drohne |

`*-golden.png` ist das Bild, das die Quelle aus genau diesen Broadcasts rechnet und dort als richtig abgenommen hat.

Die Dateien enthalten nur die Kennung der Kamera auf dem Testserver der Quelle (`CAM01` usw.), Maße, Version und je
Broadcast `SampleOffset`, `SampleCount`, `SampleJitter`, `JitterSeed` und die Strahlen. Die Aufzeichnungen der Quelle
mit einem Spieler im Bild (`ptz01-sleeper*-frames.json`: Objekte samt Namen, Lage der Kamera) sind bewusst nicht
übernommen.
