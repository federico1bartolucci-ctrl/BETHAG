# Audit — validazione numerica delle proposte AI di riparto

**Data:** 30 novembre 2026

## Difetto riprodotto

Il generatore delle proposte AI in `src/AccountingPage.tsx` convertiva i valori estratti senza rifiutare in modo esplicito numeri non finiti o millesimi negativi. Il calcolo del denominatore applicava `Math.max(0, ...)`, ma la riga negativa restava nella proposta e poteva produrre un importo negativo.

Inoltre, un `expense_amount` estratto come stringa vuota veniva convertito in zero tramite `Number("")`, invece di usare l'importo della spesa contabile selezionata.

Infine, `saveAllocationIntake()` applicava i controlli di quadratura delle righe soltanto alla fonte Manuale: una proposta AI non valida poteva essere salvata come bozza `Da verificare`.

La riproduzione è limitata alla persistenza della proposta AI non valida. Non si afferma che questa condizione superi anche la validazione della RPC finale di conferma.

## Correzione

- Aggiungere `validateAiAllocationProposalRows()` come validatore runtime condiviso dal generatore e dal salvataggio.
- Rifiutare spese non finite, nulle, negative o non espresse in centesimi.
- Rifiutare millesimi non finiti o negativi e importi di riga non finiti, negativi o con precisione sub-centesimale.
- Verificare che le righe abbiano unità e millesimi complessivi positivi e che la somma coincida con la spesa.
- Usare l'importo della spesa contabile selezionata quando i campi importo estratti sono assenti o vuoti; rifiutare invece un valore estratto non vuoto ma non numerico.
- Validare i valori estratti prima delle normalizzazioni che in precedenza potevano nascondere valori non validi.
- Ripetere la validazione immediatamente prima di persistere una proposta AI.
- Non modificare il percorso di validazione delle proposte Manuali né la RPC di conferma.

## Regressione

`scripts/test-ai-allocation-proposal-numeric-guard.mjs` esegue il validatore di produzione con casi validi e non validi e verifica il collegamento sia al generatore sia al salvataggio attivo. Il test è registrato una sola volta in `npm test`.

## Follow-up — righe AI con unità non mappate

La costruzione delle righe filtrava gli identificativi non risolti o fuori ambito. Il filtro poteva quindi scartare una riga estratta senza segnalare l'anomalia, lasciando che il riparto fosse ricalcolato sul sottoinsieme residuo. Ora la proposta viene rifiutata se il numero di righe mappate differisce da quello estratto; nessuna unità mancante o fuori ambito viene ignorata silenziosamente. La regressione statica verifica il gate nel generatore.

## Sicurezza

Nessuna migrazione o modifica schema. Nessun accesso o intervento su QA/Production. Nessun merge, deploy, reset o workflow dispatch manuale.

## Follow-up — valori numerici vuoti nelle righe

Il validatore rifiuta ora null, stringhe vuote e stringhe composte da spazi nei campi `millesimi` e `amount` prima della conversione numerica. Rifiuta inoltre tipi non numerici (ad esempio booleani e array). La regressione copre i casi vuoti, null e i tipi non ammessi.
