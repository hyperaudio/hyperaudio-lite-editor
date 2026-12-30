# Parakeet vs TinyASR — anteprima HLE, 30 dicembre 2026

Apple M1, 8 GiB RAM. Playwright WebKit 26.5, headless, CPU WASM per entrambi, server senza isolamento cross-origin (un thread). Audio di anteprima HLE: 64.144 secondi, 165 parole di riferimento estratte da index.html, esclusa etichetta speaker. Riferimento editoriale di Mark accettato come riferimento del confronto; nessuna verifica indipendente delle singole parole o dei timestamp.

Parakeet: TDT 0.6B v3, encoder/decoder int8, ONNX Runtime Web 1.26.0. TinyASR: inglese en-ru-uk.tzf.gz, beam 4, revisione c2e03f26442ab2e4b9e14c3919a85eede2f86d84. Identità del codice e SHA256 audio in manifest.json.

## Risultati

| Motore | Inferenza prima / ripetizioni (s) | Media ripetizioni (s) | Velocità rispetto al tempo reale | WER | CER |
|---|---|---|---|---|---|
| tinyasr | 2.959 / 2.900 / 2.921 | 2.910 | 22.0× | 9.09% (15/165) | 1.52% |
| parakeet | 30.760 / 29.491 / 29.395 | 29.443 | 2.2× | 3.64% (6/165) | 0.30% |

WER: distanza di Levenshtein sulle parole dopo minuscole, eliminazione punteggiatura e apostrofi tipografici convertiti; apostrofi interni mantenuti. Nessuna correzione dei nomi propri o fusione di parole. CER: stessa normalizzazione, spazi inclusi. Testi e punteggi identici nelle tre esecuzioni di ciascun motore.

Parakeet differisce dal riferimento solo per “Hyper Audio” al posto di “Hyperaudio” (due volte) e “audio visual” al posto di “audiovisual”: queste tre separazioni valgono sei edit WER. TinyASR aggiunge “Light” per “Lite”, “Deep Gram”, “timing” per “timings”, “exporting” per “export in” e “burning” per “burn in”. Perciò il WER non equivale alla percentuale di contenuto incomprensibile.

## Tempi e limiti

Tre esecuzioni consecutive per motore attraverso i client reali della app, stesso file MP3 e decoder mono 16 kHz. Il campo seconds è il tempo di inferenza riportato dal worker; le due ripetizioni riusano il modello. Ordine TinyASR poi Parakeet, senza randomizzazione: confronto esplorativo su un solo campione inglese pulito, non un benchmark generale né un confronto GPU.

Il tempo totale grezzo termina all’arrivo del risultato del worker e comprende decodifica, eventuale download e caricamento; esclude il completamento del rendering e del salvataggio. Il primo avvio NON misura download comparabili: TinyASR ha una route verso asset locali (WebKit può bypassarla); Parakeet scarica da Hugging Face. Non usare quei tempi per una classifica di avvio a freddo.

WebKit ha segnalato errori di persistenza del progetto (origin write / commit failed). L’inferenza e il rendering delle parole hanno completato; questo esperimento non valida il salvataggio o la stabilità della app.

## Timestamp

Scarto assoluto rispetto ai timestamp editoriali, soltanto sulle parole uguali allineate con SequenceMatcher (non misura indipendente della precisione acustica):

| Motore | Parole abbinate | Mediana inizio | Mediana fine |
|---|---|---|---|
| tinyasr | 154 | 60 ms | 80 ms |
| parakeet | 162 | 0 ms | 0 ms |

## File

- results.json: risultati, messaggi di progresso e tempi per ciascuna esecuzione.
- scores.json: testo completo, WER, CER ed edit minimi.
- reference.json: parole e timestamp del riferimento.
- manifest.json: hardware, base Git e hash delle sorgenti e del file audio.
- run.mjs, score.py, report.py: script usati; run.mjs accetta checkout upstream, audio e directory di output.
- Audio non incluso nel repository: URL e SHA256 del campione sono in manifest.json.
