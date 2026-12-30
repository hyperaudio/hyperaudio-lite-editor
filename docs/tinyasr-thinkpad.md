# Prova dello snapshot TinyASR sul ThinkPad

Questo snapshot **1.3.65 unreleased**, allineato alle convenzioni dell’app, contiene il prototipo sperimentale italiano/inglese di Hyperaudio Lite Editor. È autonomo: non serve un checkout Git e non serve pubblicare nulla su GitHub. I modelli non sono inclusi; al primo utilizzo il browser scarica circa 35 MB per la lingua scelta e li conserva nella propria cache.

## Copia e avvio

Dal ThinkPad, sostituisci `HOST_MAC` con lo stesso indirizzo o alias che usi già per collegarti al Mac via SSH:

```sh
scp mini@HOST_MAC:/private/tmp/hyperaudio-lite-editor-tinyasr-aligned-20261230.tar.gz .
tar -xzf hyperaudio-lite-editor-tinyasr-aligned-20261230.tar.gz
cd hyperaudio-lite-editor-tinyasr
PORT=4187 node __TEST__/static-server.mjs
```

Non serve `npm install` per usare l'editor. Se Node non è disponibile, dalla stessa cartella puoi usare:

```sh
python3 -m http.server 4187 --bind 127.0.0.1
```

Apri **http://localhost:4187** nel browser del ThinkPad. Usa il server locale, non un doppio clic su `index.html`.

1. In **Settings → Application**, attiva **Experimental features**.
2. Apri **Transcribe → Local → TinyASR**.
3. Negli snapshot precedenti seleziona **Italian** oppure **English**; il worktree aggiornato offre tutto il catalogo sperimentale. Seleziona la lingua della registrazione, scegli un file e premi **TRANSCRIBE**.
4. Puoi interrompere download/inferenza con **Cancel transcription**.
5. Trovi i modelli in **Settings → Downloaded models**. La lingua scelta resta memorizzata.

Il riconoscimento usa la CPU e non richiede una GPU o chiavi API. L'audio rimane nel browser. La scheda non identifica i diversi speaker.

## Prove utili

Prova lo stesso file prima in TinyASR e poi in Whisper/Parakeet. Parti da un campione di 2–5 minuti, poi passa a registrazioni più lunghe. Conserva separatamente i risultati che vuoi confrontare, perché Retranscribe sostituisce la trascrizione del progetto selezionato.

Annota:

- CPU, RAM, sistema operativo, browser e versione;
- lingua, durata e tipo di registrazione (voce singola, intervista, rumore, sovrapposizioni);
- tempo di trascrizione in **Project info**, distinguendo il primo download dai passaggi successivi;
- errori evidenti nel testo e parole cliccabili che partono troppo presto/tardi;
- consumo di memoria del browser e comportamento su file lunghi;
- eventuali messaggi di errore, problema di annullamento o mancato salvataggio.

Esporta i progetti `.hyperaudio` dei risultati che vuoi conservare: includono i metadati del motore. I file e i progetti restano sul ThinkPad finché non decidi di condividerli.

Le prove iniziali su M1 hanno mostrato Firefox sensibilmente più lento di Chromium con questa build WASM. Sul ThinkPad vale la pena confrontarli: non assumiamo che il rapporto sia lo stesso.

Il decoder mantiene l'audio completo in RAM. La precisione dei timestamp per il montaggio, la qualità su audio reale e il confronto con gli altri motori non sono ancora validati. [Dettagli e risultati del prototipo](tinyasr-prototype.md).
