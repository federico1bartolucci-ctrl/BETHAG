# Audit — Accounting manual ledger insert idempotency

**Date:** 2 December 2026

## Difetto riprodotto

Nel ramo di creazione di `saveLedger()`, `AccountingPage.tsx` eseguiva:

- INSERT su `condominium_ledger_entries` senza assegnare un ID controllato dal client;
- nessuna rilettura di riconciliazione per workspace/condominio;
- chiusura del form soltanto se la risposta HTTP non conteneva un errore.

Se PostgreSQL committava la riga ma la risposta HTTP si perdeva, il client mostrava un errore. Un nuovo invio generava un altro UUID tramite il default DB e poteva creare un secondo movimento contabile per la stessa operazione.

La regressione deterministica simula il commit della prima riga, la perdita della risposta e una lettura di riconciliazione temporaneamente vuota. Il primo tentativo resta `unknown`; il retry deve riusare lo stesso ID e riconciliare la riga originale dopo il conflitto di chiave primaria.

## Correzione

- Riutilizza l'infrastruttura di fingerprint SHA-256 e token session-scoped già introdotta nella catena #770/#771.
- Isola il token per utente autenticato, workspace, condominio e creazione manuale del movimento.
- Persiste soltanto UUID, data locale e fingerprint; non salva descrizione, note o importo in Web Storage.
- Usa l'UUID del tentativo come PK e `accounting_ledger_request_id` come marker nel JSON `data`.
- Dopo un esito ambiguo, legge il movimento per ID, workspace e condominio e confronta tutti i campi contabili presenti nel payload, inclusi unità, condomino, documento, fondo e tipo di spesa; i campi assenti dal payload non vengono confrontati, così i default DB delle altre operazioni restano compatibili.
- Rifiuta un payload modificato finché il tentativo precedente non è riconciliato.
- Ripristina la data originale dopo un reload della stessa scheda.
- Rimuove il token solo dopo una scrittura confermata o un rifiuto DB definitivo; se la pulizia fallisce, mantiene il form in stato di verifica.
- Il percorso di modifica di un movimento esistente continua a usare `requireUpdatedLedgerEntry()`.

## Regressione runtime

`scripts/test-accounting-ledger-insert-idempotency.mjs` è registrato una sola volta in `npm test`.

Copre:
- commit seguito da risposta persa e lettura temporaneamente vuota;
- recupero del medesimo UUID dopo reload;
- retry con conflitto PK riconciliato alla riga originale;
- assenza di una seconda riga;
- rifiuto di payload modificati;
- confronto di unità/condomino/documento/fondo/tipo spesa;
- isolamento per utente;
- storage non disponibile, non scrivibile o non rimovibile;
- filtri di riconciliazione esatti e conservazione del percorso di modifica esistente.

## Riconciliazione PR

- #770/#771 riguardano il flusso distinto `RegisterPage.saveWorkExpense()`, non la creazione manuale in `AccountingPage.saveLedger()`.
- #344 riguarda la transazione dei pagamenti SAL; non sostituisce il movimento contabile manuale.
- #227 riguarda il collegamento zero-row delle acquisizioni di riparto, non l'INSERT manuale.
- Non è stata trovata una PR aperta dedicata all'idempotenza del ramo di creazione di `saveLedger()`.

## Limiti

`sessionStorage` sopravvive al reload nella stessa scheda ma non coordina schede indipendenti e termina con la sessione della scheda. Se il form viene perso, l'utente deve reinserire gli stessi valori; un payload diverso viene bloccato finché il tentativo non è risolto. La garanzia cross-tab/dispositivo richiederebbe una chiave server-side durevole e una RPC/constraint transazionale.

Nessuna migrazione SQL: la PK UUID esistente è sufficiente per la riconciliazione. Nessuna modifica alla catena canonica.

## Sicurezza

Branch Draft isolato, impilato su #771. Nessun accesso o write a QA/Production, nessuna chiamata a Supabase live, Storage o R2, nessuna modifica a secrets/main. Nessun merge, deploy, reset o dispatch manuale di workflow.

La chiusura audit richiede Build/npm test e PostgreSQL bootstrap PASS sullo SHA esatto finale della PR.


La regressione include anche una riga di work expense con colonne opzionali valorizzate dai default DB ma assenti dal payload: la riconciliazione deve continuare a riconoscere la riga originaria.


## Current integration record — 2026-12-13

This change was reconstructed directly on `main` after the work-expense idempotency implementation was merged as `d0703dc0f3ba52cbb1f12429f9f5931b1d867538`. The shared helper already includes same-tab session token recovery, SHA-256 payload fingerprints, optional ledger-field comparison and the configurable `accounting_ledger_request_id` marker. The manual Accounting page uses a distinct request scope and marker.

Exact-head CI for the reconstructed PR is pending. No live database, Storage, or R2 calls are made by the regression tests.
