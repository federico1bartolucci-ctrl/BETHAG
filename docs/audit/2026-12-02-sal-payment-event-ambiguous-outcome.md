# Audit — SAL payment event ambiguous write outcome

**Date:** 2 December 2026

## Difetto riprodotto

Il flusso `registerProgressPayment()` persiste prima il movimento contabile e aggiorna `condominium_work_progress`, poi inserisce separatamente l'evento `Pagamento SAL` in `condominium_work_events`.

Il precedente `catch` trattava ogni errore dell'insert evento come prova che l'evento non fosse stato registrato e avviava la compensazione del SAL e la cancellazione del movimento contabile. Un errore di trasporto può però arrivare dopo il commit PostgreSQL: l'evento può essere già persistito anche se il client non ha ricevuto la risposta. In quel caso il rollback lascia uno storico che dichiara il pagamento registrato mentre il SAL e la Contabilità vengono ripristinati.

## Correzione

- L'evento SAL include il riferimento stabile `salPaymentLedgerEntryId` nel JSON `data`.
- Dopo un errore dell'insert, il client cerca l'evento esatto per workspace, condominio, lavoro, tipo e ID del movimento.
- Se l'evento esiste, l'operazione è considerata persistita e non viene compensata.
- Se la scrittura è ambigua e la lettura di riconciliazione non può dimostrare l'esito, il pagamento e il movimento contabile vengono conservati; la UI chiude il form e mostra un messaggio esplicito di verifica, chiedendo di non ripetere il pagamento.
- La compensazione resta consentita solo quando il database restituisce un rifiuto definitivo e non esiste un evento corrispondente.
- I conflitti univoci e gli errori di connessione restano ambigui se la lettura non conferma l'evento.
- Anche PostgREST `PGRST116` (nessuna riga restituita da `.single()`) resta ambiguo: un `RETURNING` non visibile non dimostra che l'INSERT non sia stato committato.

## Regressione runtime

Esteso `scripts/test-sal-payment-ledger-compensation.mjs`, già registrato una sola volta in `npm test`.

Copertura:
- insert confermato;
- commit evento seguito da perdita della risposta HTTP, riconciliato come persistito;
- errore di trasporto senza riga visibile, classificato unknown;
- lettura di riconciliazione fallita, classificata unknown;
- rifiuto SQLSTATE 42501 con evento assente, classificato rejected;
- conflitto 23505 senza riga leggibile, mantenuto unknown;
- wiring UI: nessuna compensazione per esito unknown; compensazione solo per rifiuto definitivo.

## Safety

- Branch isolato da main.
- Nessuna modifica a QA o Production.
- Nessun accesso o write a Supabase reale, Storage o R2.
- Nessuna modifica a migrazioni canoniche o secrets.
- Nessun merge, deploy, reset o dispatch manuale di workflow.
