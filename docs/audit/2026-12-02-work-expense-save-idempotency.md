# Audit — work-expense insert idempotency

**Date:** 2 December 2026

## Difetto riprodotto

saveWorkExpense inseriva una riga in condominium_ledger_entries senza assegnare un identificativo stabile. Se PostgreSQL committava l'INSERT ma la risposta HTTP si perdeva, il client riceveva un errore e lasciava aperto il form. Un nuovo invio generava un secondo movimento contabile per la stessa spesa.

Il difetto era riproducibile con un client mock che persisteva la prima riga, simulava la perdita della risposta dopo il commit, restituiva una lettura temporaneamente vuota e riceveva un nuovo INSERT alla ripetizione del form.

## Correzione

- Genera un UUID stabile per il tentativo di spesa e lo usa come PK della riga contabile.
- Conserva UUID, fingerprint del payload e data locale originale in una ref del componente.
- Dopo ogni esito non confermato legge la riga per ID, workspace e condominio.
- Accetta il salvataggio solo se tutti i campi contabili e il marker coincidono.
- Un conflitto UUID con contenuto diverso non viene considerato successo.
- Un esito ambiguo mantiene il form e il medesimo ID per il retry; un payload modificato viene respinto.
- Integra anche la validazione positiva dell'importo già proposta nella vecchia PR #169, evitando di riaprire quella branch.
- Nessuna migrazione SQL: condominium_ledger_entries.id è già UUID con gen_random_uuid() come default.

## Regressione

scripts/test-work-expense-save-idempotency.mjs è registrato una sola volta in npm test.

Copre riuso dell'identità e della data locale, rifiuto di un payload modificato, INSERT confermato, commit seguito da risposta persa, retry con lo stesso UUID e conflitto PK riconciliato, assenza di una seconda riga contabile, lettura di riconciliazione fallita, rifiuto DB definitivo, conflitto UUID con contenuto diverso e rifiuto di importi zero/non validi.

## Limiti e sicurezza

La chiave pending vive nella ref del Register e viene persistita anche in `sessionStorage`, con una chiave separata per workspace, condominio e lavoro. Il token è scritto e riletto prima dell'INSERT; dopo un reload della stessa scheda il client recupera UUID, fingerprint e data originale. Se `sessionStorage` è indisponibile, non leggibile o non scrivibile, il flusso fallisce prima di inviare una nuova registrazione. Il token viene rimosso soltanto dopo una scrittura confermata o un rifiuto DB definitivo; se la rimozione non riesce, il form resta in stato di verifica e conserva lo stesso ID. `sessionStorage` è isolato per scheda e termina con la sessione della scheda: non garantisce deduplicazione tra schede, dopo la chiusura del contesto o se l'utente cancella i dati del sito. Una chiave durevole lato database/RPC resta il passo necessario per una garanzia cross-tab e indipendente dal browser.

Nessun accesso o write a QA/Production, Supabase live, Storage o R2. Nessuna modifica alle migrazioni canoniche, ai secrets, a main o ai dati. Nessun merge, deploy, reset o dispatch manuale di workflow.


## Follow-up — recovery del token dopo reload della stessa scheda

Il follow-up isolato aggiunge persistenza client-side in `sessionStorage`:
- la chiave è derivata dal workspace, dal condominio e dal lavoro;
- UUID, fingerprint canonico e data locale originale sono persistiti prima della richiesta contabile;
- dopo un reload, una nuova istanza del Register riusa il token e rifiuta payload modificati;
- storage non disponibile/corrotto o non scrivibile blocca l'INSERT prima di qualsiasi chiamata al database;
- il token viene rimosso soltanto dopo un esito confermato o un rifiuto DB definitivo;
- un errore di rimozione mantiene aperta la verifica e conserva l'identità pendente.

La copertura non è cross-tab né server-side: `sessionStorage` appartiene alla singola scheda e può essere cancellato. Non è una prova di idempotenza dopo chiusura della scheda o cancellazione dei dati del sito. Per queste garanzie resta necessario un token persistente lato database/RPC.
