# Audit — work-expense insert idempotency

**Date:** 2 December 2026

## Difetto iniziale riprodotto

saveWorkExpense inseriva una riga in condominium_ledger_entries senza assegnare un identificativo stabile. Se PostgreSQL committava l'INSERT ma la risposta HTTP si perdeva, il client riceveva un errore e lasciava aperto il form. Un nuovo invio generava un secondo movimento contabile per la stessa spesa.

La PR #770 corregge il retry nella stessa sessione montata usando un UUID stabile come PK del movimento e riconciliazione per ID, workspace e condominio.

## Follow-up: difetto residuo riprodotto

La prima correzione conservava l'UUID soltanto in una React ref. Dopo un reload completo, la ref veniva ricreata vuota: un nuovo tentativo generava un UUID diverso e poteva inserire una seconda riga anche se la prima richiesta era stata committata prima della perdita della risposta.

## Correzione del follow-up

- Conserva il token pending in sessionStorage, così un reload nella stessa scheda recupera lo stesso UUID.
- Isola il token per utente autenticato, workspace, condominio e intervento.
- Conserva soltanto UUID, data locale e SHA-256 del fingerprint; non persiste descrizione, note o importo in Web Storage.
- Ripristina il token prima di calcolare la data predefinita, così un retry dopo mezzanotte riutilizza la data originale.
- Rifiuta token corrotti, fingerprint diversi o storage non disponibile prima di inviare l'INSERT.
- Rimuove il token solo dopo una conferma o un rifiuto definitivo; se la rimozione fallisce, mostra un avviso esplicito.
- Mantiene la riconciliazione esistente sullo stesso ID ledger e verifica l'intero payload prima di accettare il successo.

La chiave è separata per utente: un cambio account nella stessa scheda non riutilizza il token di un altro utente.

## Regressione runtime

`scripts/test-work-expense-save-idempotency.mjs` è registrato una sola volta in `npm test`.

La regressione simula:
- commit del movimento seguito da perdita della risposta;
- lettura di riconciliazione temporaneamente vuota;
- reload completo con perdita della React ref;
- recupero dello stesso UUID da sessionStorage;
- retry con conflitto PK e riconciliazione della riga originaria;
- assenza di una seconda riga contabile;
- rifiuto di payload modificato;
- isolamento tra utenti;
- storage indisponibile o corrotto, con comportamento fail-closed.

## Limiti residui

sessionStorage sopravvive al reload nella stessa scheda, ma viene eliminato alla chiusura della scheda e non fornisce un coordinamento atomico tra schede indipendenti. Non è idempotenza server-side durevole. Per coprire anche chiusura scheda, dispositivi diversi e invii concorrenti da browser distinti serve un token persistito dal server e una RPC/constraint transazionale.

## Sicurezza

Nessun accesso o write a QA/Production, Supabase live, Storage o R2. Nessuna modifica alle migrazioni canoniche, ai secrets, a main o ai dati. Nessun merge, deploy, reset o dispatch manuale di workflow.
