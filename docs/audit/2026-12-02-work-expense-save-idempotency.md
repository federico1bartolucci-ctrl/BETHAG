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

La chiave pending vive nella ref del Register montato: copre il retry nella stessa sessione montata, non garantisce idempotenza dopo reload o da una seconda scheda. Per quella garanzia servirebbe un token durevole lato database/RPC.

Nessun accesso o write a QA/Production, Supabase live, Storage o R2. Nessuna modifica alle migrazioni canoniche, ai secrets, a main o ai dati. Nessun merge, deploy, reset o dispatch manuale di workflow.
